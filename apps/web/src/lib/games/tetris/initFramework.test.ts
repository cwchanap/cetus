import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initTetrisGameFramework } from './initFramework'
import type { BaseGameCallbacks } from '@cetus/games/core/types'

// The real TetrisRenderer drives PixiJS; mock the module so the framework
// wiring (canvas setup, previews, handlers) can run in jsdom.
vi.mock('./TetrisRenderer', () => ({
    TetrisRenderer: vi.fn().mockImplementation(function () {
        const canvas = document.createElement('canvas')
        canvas.setPointerCapture = vi.fn()
        canvas.focus = vi.fn()
        return {
            initialize: vi.fn(async () => {
                document.getElementById('tetris-container')?.appendChild(canvas)
            }),
            render: vi.fn(),
            cleanup: vi.fn(() => {
                canvas.remove()
            }),
            setPreferences: vi.fn(),
            getApp: vi.fn(() => ({ canvas })),
        }
    }),
    createTetrisRendererConfig: vi.fn(
        (config: { gameWidth: number; gameHeight: number }) => ({
            type: 'canvas',
            container: '#tetris-container',
            width: config.gameWidth,
            height: config.gameHeight,
        })
    ),
}))

// Mock TetrisGame so tests can flip state and capture the framework's
// enhanced callbacks.
vi.mock('@cetus/games/tetris/TetrisGame', () => {
    const TetrisGame = vi
        .fn()
        .mockImplementation(function (_config, callbacks) {
            const instance = {
                state: makeState(),
                callbacksRef: { callbacks },
                start: vi.fn(),
                pause: vi.fn(),
                resume: vi.fn(),
                end: vi.fn().mockResolvedValue(undefined),
                reset: vi.fn(),
                destroy: vi.fn(),
                on: vi.fn(),
                off: vi.fn(),
                update: vi.fn(),
                markRendered: vi.fn(),
                moveLeft: vi.fn(),
                moveRight: vi.fn(),
                softDrop: vi.fn(),
                rotate: vi.fn(),
                hardDrop: vi.fn(),
                holdPiece: vi.fn(),
                getState: vi.fn(),
                setStartingLevel: vi.fn(),
            }
            instance.getState.mockImplementation(() => instance.state)
            return instance
        })
    return {
        TetrisGame,
        DEFAULT_TETRIS_CONFIG: {
            duration: Number.MAX_SAFE_INTEGER,
            pausable: true,
            resettable: true,
            boardWidth: 10,
            boardHeight: 20,
            blockSize: 30,
            gameWidth: 300,
            gameHeight: 600,
            nextCanvasSize: 120,
            startingLevel: 1,
            baseDropInterval: 1000,
            pieces: {},
            pieceTypes: [],
            colors: {},
            backgroundColor: 0x000000,
            gridColor: 0x333333,
        },
        LINE_CLEAR_BASE_SCORE: [0, 40, 100, 300, 1200],
    }
})

vi.mock('./drawing', () => ({
    drawNextPiece: vi.fn(),
}))

vi.mock('@cetus/games/core/errors', () => ({
    DOMElementNotFoundError: class DOMElementNotFoundError extends Error {
        constructor(id: string) {
            super(`DOM element not found: ${id}`)
        }
    },
    handleGameError: vi.fn(),
}))

import { TetrisGame } from '@cetus/games/tetris/TetrisGame'
import { TetrisRenderer } from './TetrisRenderer'
import { drawNextPiece } from './drawing'
import { handleGameError } from '@cetus/games/core/errors'

// The mock instance carries its own state and the framework callbacks.
function makeState(overrides: Record<string, unknown> = {}) {
    return {
        score: 0,
        level: 1,
        lines: 0,
        board: [],
        currentPiece: null,
        nextPiece: null,
        queue: [],
        heldPiece: null,
        holdUsed: false,
        clearedRows: [],
        startLevel: 1,
        dropTime: 0,
        dropInterval: 1000,
        stats: {
            pieces: 0,
            singles: 0,
            doubles: 0,
            triples: 0,
            tetrises: 0,
            consecutiveLineClears: 0,
            maxConsecutiveLineClears: 0,
        },
        needsRedraw: false,
        gameStarted: false,
        isPaused: false,
        isGameOver: false,
        isActive: false,
        ...overrides,
    }
}

type MockGame = {
    state: Record<string, unknown>
    callbacksRef: { callbacks: BaseGameCallbacks }
    start: ReturnType<typeof vi.fn>
    pause: ReturnType<typeof vi.fn>
    resume: ReturnType<typeof vi.fn>
    end: ReturnType<typeof vi.fn>
    reset: ReturnType<typeof vi.fn>
    destroy: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
    off: ReturnType<typeof vi.fn>
    moveLeft: ReturnType<typeof vi.fn>
    moveRight: ReturnType<typeof vi.fn>
    softDrop: ReturnType<typeof vi.fn>
    rotate: ReturnType<typeof vi.fn>
    hardDrop: ReturnType<typeof vi.fn>
    holdPiece: ReturnType<typeof vi.fn>
}

const lastInstance = () =>
    vi.mocked(TetrisGame).mock.results.at(-1)!.value as unknown as MockGame
const instanceAt = (index: number) =>
    vi.mocked(TetrisGame).mock.results[index]!.value as unknown as MockGame

function setupDOM(): HTMLCanvasElement {
    const container = document.createElement('div')
    container.id = 'tetris-container'

    const nextCanvas = document.createElement('canvas')
    nextCanvas.id = 'next-canvas'
    nextCanvas.width = 240
    nextCanvas.height = 300
    const holdCanvas = document.createElement('canvas')
    holdCanvas.id = 'hold-canvas'
    holdCanvas.width = 240
    holdCanvas.height = 140
    for (const preview of [nextCanvas, holdCanvas]) {
        Object.defineProperty(preview, 'getContext', {
            value: vi.fn(() => ({ clearRect: vi.fn(), fillRect: vi.fn() })),
            writable: true,
        })
    }

    const lineFeedback = document.createElement('div')
    lineFeedback.id = 'line-feedback'
    lineFeedback.setAttribute('role', 'status')
    const clearFlash = document.createElement('div')
    clearFlash.id = 'clear-flash'
    for (let row = 0; row < 20; row++) {
        clearFlash.appendChild(document.createElement('span'))
    }

    // Decoy legacy shell chrome: the initializer must not bind listeners to
    // or write text/styles into any of these nodes.
    const ids = [
        'score',
        'level',
        'lines',
        'clear-streak',
        'drop-rate',
        'rate-fill',
        'next-level',
        'final-score',
        'final-level',
        'final-lines',
        'final-pieces',
        'final-tetrises',
        'final-streak',
        'per-form',
        'results-title',
        'result-advice',
        'previous-best',
        'personal-best',
    ]
    const elements: HTMLElement[] = [
        container,
        nextCanvas,
        holdCanvas,
        lineFeedback,
        clearFlash,
    ]
    for (const id of ids) {
        const el = document.createElement('span')
        el.id = id
        el.textContent = `decoy-${id}`
        elements.push(el)
    }
    const overlay = document.createElement('div')
    overlay.id = 'game-over-overlay'
    overlay.className = 'hidden'
    elements.push(overlay)
    for (const id of [
        'start-btn',
        'end-btn',
        'pause-btn',
        'reset-btn',
        'restart-btn',
        'play-again-btn',
        'hold-btn',
    ]) {
        const btn = document.createElement('button')
        btn.id = id
        btn.textContent = `decoy-${id}`
        elements.push(btn)
    }
    const error = document.createElement('p')
    error.id = 'game-error'
    error.className = 'hidden'
    error.textContent = 'decoy-error'
    elements.push(error)
    document.body.replaceChildren(...elements)
    return nextCanvas
}

const keydown = (init: KeyboardEventInit, target: EventTarget = document) => {
    const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
    })
    target.dispatchEvent(event)
    return event
}

const pointer = (
    target: EventTarget,
    type: string,
    x: number,
    y: number,
    pointerId = 1
) => {
    const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
    })
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    target.dispatchEvent(event)
    return event
}

describe('initTetrisGameFramework', () => {
    let result: Awaited<ReturnType<typeof initTetrisGameFramework>>

    beforeEach(() => {
        setupDOM()
        vi.clearAllMocks()
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 1)
        )
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
        if (typeof Element !== 'undefined') {
            Object.defineProperty(Element.prototype, 'animate', {
                value: vi.fn(() => ({ cancel: vi.fn() })),
                configurable: true,
                writable: true,
            })
            Object.defineProperty(Element.prototype, 'getAnimations', {
                value: vi.fn(() => []),
                configurable: true,
                writable: true,
            })
        }
        result = undefined
    })

    afterEach(() => {
        if (result) {
            try {
                result.cleanup()
            } catch {
                // ignore
            }
        }
        vi.unstubAllGlobals()
        document.body.replaceChildren()
    })

    it('returns undefined when tetris-container is missing', async () => {
        document.body.replaceChildren()
        result = await initTetrisGameFramework()
        expect(result).toBeUndefined()
        expect(handleGameError).toHaveBeenCalled()
    })

    it('rejects and cleans up when renderer initialization fails', async () => {
        const cleanupFn = vi.fn()
        vi.mocked(TetrisRenderer).mockImplementationOnce(function () {
            return {
                initialize: vi.fn().mockRejectedValue(new Error('boom')),
                cleanup: cleanupFn,
                render: vi.fn(),
                setPreferences: vi.fn(),
                getApp: vi.fn(() => ({ canvas: null })),
            } as never
        })
        await expect(initTetrisGameFramework()).rejects.toThrow('boom')
        expect(cleanupFn).toHaveBeenCalledTimes(1)
        expect(handleGameError).toHaveBeenCalledWith(
            expect.any(Error),
            'TetrisGame'
        )
        // No game, preview or listener survives the failed initialize.
        expect(TetrisGame).not.toHaveBeenCalled()
        expect(drawNextPiece).not.toHaveBeenCalled()
    })

    it('labels the board canvas for screen readers and draws previews', async () => {
        result = await initTetrisGameFramework()
        expect(result).toBeDefined()
        const app = vi.mocked(TetrisRenderer).mock.results[0].value.getApp()
        const canvas = app.canvas as HTMLCanvasElement
        expect(canvas.tabIndex).toBe(0)
        expect(canvas.getAttribute('role')).toBe('application')
        expect(canvas.getAttribute('aria-label')).toContain('Tetris board')
        // Initial preview pass draws both next queue and empty hold slot.
        expect(drawNextPiece).toHaveBeenCalledTimes(2)
    })

    it('announces custom board dimensions on the canvas label', async () => {
        result = await initTetrisGameFramework({
            boardWidth: 8,
            boardHeight: 16,
        })
        const app = vi.mocked(TetrisRenderer).mock.results[0].value.getApp()
        const canvas = app.canvas as HTMLCanvasElement
        expect(canvas.getAttribute('aria-label')).toContain(
            'Tetris board, 8 by 16.'
        )
    })

    it('draws previews only when the queue or held piece actually changes', async () => {
        result = await initTetrisGameFramework()
        const game = lastInstance()
        const { callbacks } = game.callbacksRef
        expect(drawNextPiece).toHaveBeenCalledTimes(2)

        callbacks.onStateChange!(game.state as never)
        expect(drawNextPiece).toHaveBeenCalledTimes(2)

        game.state.queue = [{ type: 'T' }]
        callbacks.onStateChange!(game.state as never)
        expect(drawNextPiece).toHaveBeenCalledTimes(3)

        game.state.heldPiece = { type: 'I' }
        callbacks.onStateChange!(game.state as never)
        expect(drawNextPiece).toHaveBeenCalledTimes(4)
    })

    it('exposes the game, renderer, and run controls', async () => {
        result = await initTetrisGameFramework()
        const game = lastInstance()
        expect(result!.game).toBeDefined()
        expect(result!.renderer).toBeDefined()
        expect(result!.getState()).toBe(game.state)

        await result!.endGame()
        expect(game.end).toHaveBeenCalledTimes(1)

        result!.restart()
        expect(game.reset).toHaveBeenCalled()

        vi.mocked(drawNextPiece).mockClear()
        result!.setPreferences(false, true, true)
        expect(
            vi.mocked(TetrisRenderer).mock.results[0].value.setPreferences
        ).toHaveBeenCalledWith(false, true)
        expect(
            vi.mocked(TetrisRenderer).mock.results[0].value.render
        ).toHaveBeenCalledWith(expect.objectContaining({ needsRedraw: true }))
        expect(drawNextPiece).toHaveBeenCalledTimes(2)
        expect(drawNextPiece).toHaveBeenLastCalledWith(
            null,
            expect.anything(),
            expect.anything(),
            true
        )
        expect(drawNextPiece).toHaveBeenCalledWith(
            [],
            expect.anything(),
            expect.anything(),
            true
        )
        expect(typeof result!.setSound).toBe('function')
    })

    it('cleans up game, renderer, audio and listeners exactly once', async () => {
        const audioClose = vi.fn()
        vi.stubGlobal(
            'AudioContext',
            vi.fn().mockImplementation(function () {
                return {
                    currentTime: 0,
                    destination: {},
                    resume: vi.fn().mockResolvedValue(undefined),
                    close: audioClose,
                    createOscillator: vi.fn(() => ({
                        type: '',
                        frequency: { value: 0 },
                        connect: vi.fn(),
                        start: vi.fn(),
                        stop: vi.fn(),
                    })),
                    createGain: vi.fn(() => ({
                        gain: {
                            setValueAtTime: vi.fn(),
                            exponentialRampToValueAtTime: vi.fn(),
                        },
                        connect: vi.fn(),
                    })),
                }
            })
        )
        result = await initTetrisGameFramework()
        const game = lastInstance()
        const rendererInstance = vi.mocked(TetrisRenderer).mock.results[0].value
        const endCall = vi
            .mocked(game.on)
            .mock.calls.find((call: unknown[]) => call[0] === 'end')
        game.callbacksRef.callbacks.onScoreUpdate!(10)
        result!.cleanup()
        result!.cleanup()
        result = undefined
        expect(rendererInstance.cleanup).toHaveBeenCalledTimes(1)
        expect(game.destroy).toHaveBeenCalledTimes(1)
        expect(game.off).toHaveBeenCalledWith('end', endCall![1])
        expect(audioClose).toHaveBeenCalledTimes(1)

        game.state.gameStarted = true
        game.state.isActive = true
        keydown({ key: 'ArrowLeft' })
        expect(game.moveLeft).not.toHaveBeenCalled()
        const canvas = rendererInstance.getApp().canvas as HTMLCanvasElement
        vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
            width: 320,
            height: 640,
            left: 0,
            top: 0,
        } as DOMRect)
        pointer(canvas, 'pointerdown', 100, 100)
        pointer(canvas, 'pointerup', 100, 100)
        expect(game.rotate).not.toHaveBeenCalled()
        expect(game.hardDrop).not.toHaveBeenCalled()
    })

    it('runs every cleanup step even when renderer cleanup throws', async () => {
        const audioClose = vi.fn()
        vi.stubGlobal(
            'AudioContext',
            vi.fn().mockImplementation(function () {
                return {
                    currentTime: 0,
                    destination: {},
                    resume: vi.fn().mockResolvedValue(undefined),
                    close: audioClose,
                    createOscillator: vi.fn(() => ({
                        type: '',
                        frequency: { value: 0 },
                        connect: vi.fn(),
                        start: vi.fn(),
                        stop: vi.fn(),
                    })),
                    createGain: vi.fn(() => ({
                        gain: {
                            setValueAtTime: vi.fn(),
                            exponentialRampToValueAtTime: vi.fn(),
                        },
                        connect: vi.fn(),
                    })),
                }
            })
        )
        result = await initTetrisGameFramework()
        const handle = result!
        const game = lastInstance()
        const rendererInstance = vi.mocked(TetrisRenderer).mock.results[0].value
        rendererInstance.cleanup.mockImplementationOnce(() => {
            throw new Error('renderer cleanup failed')
        })
        const endCall = vi
            .mocked(game.on)
            .mock.calls.find((call: unknown[]) => call[0] === 'end')
        game.callbacksRef.callbacks.onScoreUpdate!(10)

        expect(() => handle.cleanup()).toThrow('renderer cleanup failed')
        result = undefined
        expect(rendererInstance.cleanup).toHaveBeenCalledTimes(1)
        expect(game.destroy).toHaveBeenCalledTimes(1)
        expect(game.off).toHaveBeenCalledWith('end', endCall![1])
        expect(audioClose).toHaveBeenCalledTimes(1)

        // Listeners were detached before the throwing step; a second
        // cleanup call is an idempotent no-op.
        game.state.gameStarted = true
        game.state.isActive = true
        keydown({ key: 'ArrowLeft' })
        expect(game.moveLeft).not.toHaveBeenCalled()
        const canvas = rendererInstance.getApp().canvas as HTMLCanvasElement
        vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
            width: 320,
            height: 640,
            left: 0,
            top: 0,
        } as DOMRect)
        pointer(canvas, 'pointerdown', 100, 100)
        pointer(canvas, 'pointerup', 100, 100)
        expect(game.rotate).not.toHaveBeenCalled()
        expect(game.hardDrop).not.toHaveBeenCalled()
        expect(() => handle.cleanup()).not.toThrow()
        expect(game.destroy).toHaveBeenCalledTimes(1)
        expect(audioClose).toHaveBeenCalledTimes(1)
    })

    it('forwards callbacks without touching legacy chrome ids or the game-over overlay', async () => {
        const onScoreUpdate = vi.fn()
        const onStart = vi.fn()
        const onEnd = vi.fn()
        const onStateChange = vi.fn()
        result = await initTetrisGameFramework(undefined, {
            onScoreUpdate,
            onStart,
            onEnd,
            onStateChange,
        })
        const callbacks = lastInstance().callbacksRef.callbacks
        callbacks.onScoreUpdate!(150)
        callbacks.onStart!()
        callbacks.onEnd!(4200, {
            level: 7,
            lines: 42,
            pieces: 100,
        } as never)
        callbacks.onStateChange!(lastInstance().state as never)

        expect(onScoreUpdate).toHaveBeenCalledWith(150)
        expect(onStart).toHaveBeenCalled()
        expect(onEnd).toHaveBeenCalledWith(4200, {
            level: 7,
            lines: 42,
            pieces: 100,
        })
        expect(onStateChange).toHaveBeenCalled()
        for (const id of [
            'score',
            'level',
            'lines',
            'final-score',
            'final-level',
            'final-lines',
            'final-pieces',
            'final-tetrises',
            'final-streak',
            'per-form',
            'results-title',
            'result-advice',
            'previous-best',
        ]) {
            expect(document.getElementById(id)!.textContent).toBe(`decoy-${id}`)
        }
        expect(
            document
                .getElementById('game-over-overlay')!
                .classList.contains('hidden')
        ).toBe(true)
        expect(
            (document.getElementById('start-btn') as HTMLButtonElement).style
                .display
        ).toBe('')
        expect(
            (document.getElementById('end-btn') as HTMLButtonElement).style
                .display
        ).toBe('')
    })

    it('callbacks never throw with missing optional board DOM elements', async () => {
        document.body.replaceChildren(document.createElement('div'))
        const container = document.body.firstElementChild as HTMLElement
        container.id = 'tetris-container'
        result = await initTetrisGameFramework(undefined, {})
        const callbacks = lastInstance().callbacksRef.callbacks
        expect(() => callbacks.onScoreUpdate!(10)).not.toThrow()
        expect(() => callbacks.onStart!()).not.toThrow()
        expect(() =>
            callbacks.onEnd!(0, { level: 1, lines: 0, pieces: 0 } as never)
        ).not.toThrow()
        expect(() => callbacks.onStateChange!({} as never)).not.toThrow()
    })

    it('decoy legacy shell buttons are inert', async () => {
        result = await initTetrisGameFramework()
        const game = lastInstance()
        for (const id of [
            'start-btn',
            'end-btn',
            'pause-btn',
            'reset-btn',
            'restart-btn',
            'play-again-btn',
        ]) {
            ;(document.getElementById(id) as HTMLButtonElement).click()
        }
        expect(game.start).not.toHaveBeenCalled()
        expect(game.end).not.toHaveBeenCalled()
        expect(game.pause).not.toHaveBeenCalled()
        expect(game.resume).not.toHaveBeenCalled()
        expect(game.reset).not.toHaveBeenCalled()
    })

    describe('line feedback', () => {
        it('announces line clears and flashes cleared rows', async () => {
            result = await initTetrisGameFramework()
            const game = lastInstance()
            const callbacks = game.callbacksRef.callbacks
            game.state.lines = 1
            game.state.level = 1
            game.state.clearedRows = [19]
            callbacks.onStateChange!(game.state as never)
            const feedback = document.getElementById('line-feedback')!
            expect(feedback.textContent).toBe('Single +40')
            expect(feedback.classList.contains('amber')).toBe(false)
            expect(
                document.querySelectorAll('#clear-flash .flash')
            ).toHaveLength(1)
            expect(feedback.animate).toHaveBeenCalled()

            game.state.lines = 5
            game.state.level = 1
            game.state.clearedRows = [16, 17, 18, 19]
            callbacks.onStateChange!(game.state as never)
            expect(feedback.textContent).toBe('Tetris +1200')
            expect(feedback.classList.contains('amber')).toBe(true)
            expect(
                document.querySelectorAll('#clear-flash .flash')
            ).toHaveLength(4)

            callbacks.onStart!()
            expect(feedback.textContent).toBe('')
            expect(
                document.querySelectorAll('#clear-flash .flash')
            ).toHaveLength(0)
        })

        it('suppresses row flashes and slide animation under reduced motion', async () => {
            result = await initTetrisGameFramework()
            result!.setPreferences(true, false, true)
            const game = lastInstance()
            const callbacks = game.callbacksRef.callbacks
            game.state.lines = 4
            game.state.level = 1
            game.state.clearedRows = [16, 17, 18, 19]
            callbacks.onStateChange!(game.state as never)
            const feedback = document.getElementById('line-feedback')!
            expect(feedback.textContent).toBe('Tetris +1200')
            expect(
                document.querySelectorAll('#clear-flash .flash')
            ).toHaveLength(0)
            expect(feedback.animate).toHaveBeenLastCalledWith(
                [{ opacity: 1 }, { opacity: 1 }],
                { duration: 900 }
            )
        })
    })

    describe('keyboard controls', () => {
        it('P toggles pause and resume, ignoring repeat and inactive runs', async () => {
            result = await initTetrisGameFramework()
            const game = lastInstance()
            game.state.gameStarted = true
            game.state.isActive = true
            const pauseEvent = keydown({ key: 'p' })
            expect(pauseEvent.defaultPrevented).toBe(true)
            expect(game.pause).toHaveBeenCalledTimes(1)

            game.state.isPaused = true
            keydown({ key: 'P' })
            expect(game.resume).toHaveBeenCalledTimes(1)
            game.state.isPaused = false

            keydown({ key: 'p', repeat: true })
            expect(game.pause).toHaveBeenCalledTimes(1)

            game.state.isActive = false
            keydown({ key: 'p' })
            expect(game.pause).toHaveBeenCalledTimes(1)

            game.state.isActive = true
            game.state.isGameOver = true
            keydown({ key: 'p' })
            expect(game.pause).toHaveBeenCalledTimes(1)
        })

        it('drives piece controls from board canvas keydown', async () => {
            result = await initTetrisGameFramework()
            const game = lastInstance()
            game.state.gameStarted = true
            game.state.isActive = true
            const canvas = document.querySelector('#tetris-container canvas')!
            for (const [key, spy] of [
                ['ArrowLeft', game.moveLeft],
                ['ArrowRight', game.moveRight],
                ['ArrowDown', game.softDrop],
                ['ArrowUp', game.rotate],
                [' ', game.hardDrop],
                ['c', game.holdPiece],
            ] as const) {
                canvas.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        key,
                        bubbles: true,
                        cancelable: true,
                    })
                )
                expect(spy).toHaveBeenCalledTimes(1)
            }
            canvas.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'C',
                    bubbles: true,
                    cancelable: true,
                })
            )
            expect(game.holdPiece).toHaveBeenCalledTimes(2)
        })

        it('works after a sheet is dismissed and ignores open dialogs, controls and handled keys', async () => {
            result = await initTetrisGameFramework()
            const game = lastInstance()
            game.state.gameStarted = true
            game.state.isActive = true

            const dialog = document.createElement('dialog')
            dialog.setAttribute('open', '')
            document.body.appendChild(dialog)
            keydown({ key: 'ArrowLeft' })
            keydown({ key: 'p' })
            expect(game.moveLeft).not.toHaveBeenCalled()
            expect(game.pause).not.toHaveBeenCalled()
            dialog.remove()

            keydown({ key: 'ArrowLeft' })
            expect(game.moveLeft).toHaveBeenCalledTimes(1)

            const button = document.getElementById('pause-btn')!
            keydown({ key: ' ' }, button)
            expect(game.hardDrop).not.toHaveBeenCalled()
            const input = document.createElement('input')
            document.body.appendChild(input)
            keydown({ key: 'ArrowRight' }, input)
            expect(game.moveRight).not.toHaveBeenCalled()
            const anchor = document.createElement('a')
            anchor.href = '/profile'
            document.body.appendChild(anchor)
            keydown({ key: 'ArrowRight' }, anchor)
            expect(game.moveRight).not.toHaveBeenCalled()

            const handled = new KeyboardEvent('keydown', {
                key: 'ArrowDown',
                bubbles: true,
                cancelable: true,
            })
            handled.preventDefault()
            document.dispatchEvent(handled)
            expect(game.softDrop).not.toHaveBeenCalled()
        })
    })

    describe('pointer controls', () => {
        async function setupPointer() {
            result = await initTetrisGameFramework()
            const game = lastInstance()
            game.state.gameStarted = true
            game.state.isActive = true
            const canvas = document.querySelector(
                '#tetris-container canvas'
            ) as HTMLCanvasElement
            vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
                width: 320,
                height: 640,
                left: 0,
                top: 0,
                right: 320,
                bottom: 640,
                x: 0,
                y: 0,
                toJSON: () => ({}),
            } as DOMRect)
            return { game, canvas }
        }

        it('moves by horizontal drag columns and rotates on a stationary tap', async () => {
            const { game, canvas } = await setupPointer()
            pointer(canvas, 'pointerdown', 100, 100)
            expect(canvas.focus).toHaveBeenCalled()
            expect(canvas.setPointerCapture).toHaveBeenCalledWith(1)
            pointer(canvas, 'pointermove', 164, 100)
            expect(game.moveRight).toHaveBeenCalledTimes(2)
            pointer(canvas, 'pointermove', 132, 100)
            expect(game.moveLeft).toHaveBeenCalledTimes(1)
            pointer(canvas, 'pointerup', 132, 100)
            expect(game.rotate).not.toHaveBeenCalled()
            expect(game.hardDrop).not.toHaveBeenCalled()

            pointer(canvas, 'pointerdown', 50, 50)
            pointer(canvas, 'pointerup', 50, 50)
            expect(game.rotate).toHaveBeenCalledTimes(1)
        })

        it('hard drops on a downward swipe and ignores diagonal drags', async () => {
            const { game, canvas } = await setupPointer()
            pointer(canvas, 'pointerdown', 100, 100)
            pointer(canvas, 'pointermove', 180, 140)
            pointer(canvas, 'pointerup', 180, 140)
            expect(game.hardDrop).not.toHaveBeenCalled()
            expect(game.rotate).not.toHaveBeenCalled()
            expect(game.moveRight).toHaveBeenCalled()

            pointer(canvas, 'pointerdown', 100, 100)
            pointer(canvas, 'pointermove', 100, 180)
            pointer(canvas, 'pointerup', 100, 180)
            expect(game.hardDrop).toHaveBeenCalledTimes(1)
            expect(game.rotate).toHaveBeenCalledTimes(0)
        })

        it('ignores touch while paused or inactive and cancels a gesture on pointercancel', async () => {
            const { game, canvas } = await setupPointer()
            game.state.isPaused = true
            pointer(canvas, 'pointerdown', 100, 100)
            pointer(canvas, 'pointerup', 100, 100)
            expect(game.rotate).not.toHaveBeenCalled()
            expect(canvas.focus).not.toHaveBeenCalled()

            game.state.isPaused = false
            game.state.isActive = false
            pointer(canvas, 'pointerdown', 100, 100)
            pointer(canvas, 'pointerup', 100, 100)
            expect(game.rotate).not.toHaveBeenCalled()

            game.state.isActive = true
            pointer(canvas, 'pointerdown', 100, 100)
            pointer(canvas, 'pointercancel', 100, 100)
            pointer(canvas, 'pointerup', 100, 100)
            expect(game.rotate).not.toHaveBeenCalled()
        })

        it('uses the configured column count for horizontal drag movement', async () => {
            result = await initTetrisGameFramework({ boardWidth: 8 })
            const game = lastInstance()
            game.state.gameStarted = true
            game.state.isActive = true
            const canvas = document.querySelector(
                '#tetris-container canvas'
            ) as HTMLCanvasElement
            vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
                width: 256,
                height: 640,
                left: 0,
                top: 0,
            } as DOMRect)
            pointer(canvas, 'pointerdown', 100, 100)
            pointer(canvas, 'pointermove', 140, 100)
            expect(game.moveRight).toHaveBeenCalledTimes(1)
        })

        it('re-reads the canvas width on each move so a resized board keeps its mapping', async () => {
            const { game, canvas } = await setupPointer()
            const rect = vi.mocked(canvas.getBoundingClientRect)
            pointer(canvas, 'pointerdown', 100, 100)
            rect.mockReturnValue({
                width: 160,
                height: 320,
                left: 0,
                top: 0,
            } as DOMRect)
            pointer(canvas, 'pointermove', 164, 100)
            expect(game.moveRight).toHaveBeenCalledTimes(4)
        })
    })

    describe('sound', () => {
        it('gates score blips and closes audio on cleanup', async () => {
            const audioInstances: Array<{ close: ReturnType<typeof vi.fn> }> =
                []
            const AudioContextMock = vi.fn().mockImplementation(function () {
                const instance = {
                    currentTime: 0,
                    destination: {},
                    resume: vi.fn().mockResolvedValue(undefined),
                    close: vi.fn().mockResolvedValue(undefined),
                    createOscillator: vi.fn(() => ({
                        type: '',
                        frequency: { value: 0 },
                        connect: vi.fn(),
                        start: vi.fn(),
                        stop: vi.fn(),
                    })),
                    createGain: vi.fn(() => ({
                        gain: {
                            setValueAtTime: vi.fn(),
                            exponentialRampToValueAtTime: vi.fn(),
                        },
                        connect: vi.fn(),
                    })),
                }
                audioInstances.push(instance)
                return instance
            })
            vi.stubGlobal('AudioContext', AudioContextMock)
            result = await initTetrisGameFramework()
            const callbacks = lastInstance().callbacksRef.callbacks

            callbacks.onScoreUpdate!(0)
            expect(AudioContextMock).not.toHaveBeenCalled()
            callbacks.onScoreUpdate!(10)
            expect(AudioContextMock).toHaveBeenCalledTimes(1)

            result!.setSound(false)
            callbacks.onScoreUpdate!(20)
            result!.setSound(true)
            callbacks.onScoreUpdate!(30)
            expect(AudioContextMock).toHaveBeenCalledTimes(1)

            result!.cleanup()
            result = undefined
            expect(audioInstances[0].close).toHaveBeenCalled()
        })
    })

    describe('reward dispatch', () => {
        it('forwards structured-end achievements and challenges to window sinks', async () => {
            const showAchievementAward = vi.fn()
            const showChallengeComplete = vi.fn()
            vi.stubGlobal('showAchievementAward', showAchievementAward)
            vi.stubGlobal('showChallengeComplete', showChallengeComplete)
            result = await initTetrisGameFramework()
            const game = lastInstance()
            const onCall = vi
                .mocked(game.on)
                .mock.calls.find((call: unknown[]) => call[0] === 'end')
            const handler = onCall![1] as (event: unknown) => void
            handler({
                data: {
                    score: 120,
                    stats: { lines: 4 },
                    newAchievements: [{ id: 'tetris_pro' }],
                    challengeUpdates: {
                        completedChallenges: [{ id: 'score_tetris_200' }],
                    },
                },
            })
            expect(showAchievementAward).toHaveBeenCalledWith([
                { id: 'tetris_pro' },
            ])
            expect(showChallengeComplete).toHaveBeenCalledWith({
                completedChallenges: [{ id: 'score_tetris_200' }],
            })
        })

        it('ignores bare timer ends and empty structured ends', async () => {
            const showAchievementAward = vi.fn()
            vi.stubGlobal('showAchievementAward', showAchievementAward)
            result = await initTetrisGameFramework()
            const game = lastInstance()
            const onCall = vi
                .mocked(game.on)
                .mock.calls.find((call: unknown[]) => call[0] === 'end')
            const handler = onCall![1] as (event: unknown) => void
            handler({
                data: {
                    newAchievements: [{ id: 'bare-end' }],
                },
            })
            handler({
                data: {
                    score: 0,
                    stats: { lines: 0 },
                },
            })
            expect(showAchievementAward).not.toHaveBeenCalled()
        })
    })

    describe('partial initialization cleanup', () => {
        it('disposes renderer, game, forwarder and listeners when the initial render fails; retry leaves one renderer and one listener', async () => {
            const createRenderer = (
                canvas: HTMLCanvasElement,
                failRender: boolean
            ) => {
                const cleanupFn = vi.fn(() => {
                    canvas.remove()
                })
                vi.mocked(TetrisRenderer).mockImplementationOnce(function () {
                    return {
                        initialize: vi.fn(async () => {
                            document
                                .getElementById('tetris-container')!
                                .appendChild(canvas)
                        }),
                        render: vi.fn(() => {
                            if (failRender) {
                                throw new Error('render failed')
                            }
                        }),
                        cleanup: cleanupFn,
                        setPreferences: vi.fn(),
                        getApp: vi.fn(() => ({ canvas })),
                    }
                })
                return { cleanupFn }
            }

            const firstCanvas = document.createElement('canvas')
            const first = createRenderer(firstCanvas, true)
            await expect(initTetrisGameFramework()).rejects.toThrow(
                'render failed'
            )

            const firstGame = instanceAt(0)
            expect(first.cleanupFn).toHaveBeenCalledTimes(1)
            expect(firstCanvas.isConnected).toBe(false)
            expect(firstGame.destroy).toHaveBeenCalledTimes(1)
            const endHandler = vi
                .mocked(firstGame.on)
                .mock.calls.find((call: unknown[]) => call[0] === 'end')?.[1]
            expect(endHandler).toBeDefined()
            expect(firstGame.off).toHaveBeenCalledWith('end', endHandler)
            firstGame.state.gameStarted = true
            firstGame.state.isActive = true
            keydown({ key: 'ArrowLeft' })
            expect(firstGame.moveLeft).not.toHaveBeenCalled()
            pointer(firstCanvas, 'pointerdown', 10, 10)
            pointer(firstCanvas, 'pointerup', 10, 10)
            expect(firstGame.rotate).not.toHaveBeenCalled()

            const secondCanvas = document.createElement('canvas')
            const second = createRenderer(secondCanvas, false)
            result = await initTetrisGameFramework()
            expect(TetrisRenderer).toHaveBeenCalledTimes(2)
            expect(
                document.querySelectorAll('#tetris-container canvas')
            ).toHaveLength(1)
            const secondGame = instanceAt(1)
            secondGame.state.gameStarted = true
            secondGame.state.isActive = true
            keydown({ key: 'ArrowLeft' })
            expect(firstGame.moveLeft).not.toHaveBeenCalled()
            expect(secondGame.moveLeft).toHaveBeenCalledTimes(1)
            const canvas = vi
                .mocked(TetrisRenderer)
                .mock.results[1].value.getApp().canvas as HTMLCanvasElement
            vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
                width: 320,
                height: 640,
                left: 0,
                top: 0,
            } as DOMRect)
            pointer(canvas, 'pointerdown', 100, 100)
            pointer(canvas, 'pointerup', 100, 100)
            expect(firstGame.rotate).not.toHaveBeenCalled()
            expect(secondGame.rotate).toHaveBeenCalledTimes(1)
            expect(second.cleanupFn).not.toHaveBeenCalled()
        })

        it('cleans up a renderer whose initialize fails before any canvas attaches', async () => {
            const cleanupFn = vi.fn()
            vi.mocked(TetrisRenderer).mockImplementationOnce(function () {
                return {
                    initialize: vi
                        .fn()
                        .mockRejectedValue(new Error('init failed')),
                    cleanup: cleanupFn,
                    render: vi.fn(),
                    setPreferences: vi.fn(),
                    getApp: vi.fn(() => ({ canvas: null })),
                } as never
            })
            await expect(initTetrisGameFramework()).rejects.toThrow(
                'init failed'
            )
            expect(cleanupFn).toHaveBeenCalledTimes(1)
            keydown({ key: 'ArrowUp' })
        })
    })
})
