// init2048GameFramework integration tests (HPA-1291): the initializer keeps
// only board wiring, keyboard/pointer controls, accessibility announcements,
// score submission and the synchronous 2048 decision pause/undo flow.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock pixi.js so the real Game2048Renderer can initialize under jsdom
vi.mock('pixi.js', () => {
    const makePosition = () => ({ set: vi.fn(), x: 0, y: 0 })
    const makeScale = () => ({ set: vi.fn(), x: 1, y: 1 })

    const makeContainer = function () {
        return {
            addChild: vi.fn(),
            removeChild: vi.fn(),
            removeChildren: vi.fn(),
            destroy: vi.fn(),
            position: makePosition(),
            pivot: makePosition(),
            scale: makeScale(),
            alpha: 1,
            children: [] as unknown[],
        }
    }

    const makeGraphics = function () {
        const g: Record<string, unknown> = { alpha: 1 }
        for (const m of ['roundRect', 'fill', 'stroke', 'rect', 'clear']) {
            g[m] = vi.fn(() => g)
        }
        return g
    }

    const makeText = function () {
        return {
            anchor: { set: vi.fn() },
            position: makePosition(),
            destroy: vi.fn(),
        }
    }

    const makeStage = () => ({
        addChild: vi.fn(),
        removeChild: vi.fn(),
        removeChildren: vi.fn(),
    })

    const makeApp = function () {
        const canvas = document.createElement('canvas')
        Object.defineProperty(canvas, 'style', {
            value: { border: '', borderRadius: '', display: '' },
            writable: true,
        })
        canvas.focus = vi.fn()
        return {
            init: vi.fn().mockResolvedValue(undefined),
            canvas,
            stage: makeStage(),
            destroy: vi.fn(),
            renderer: { resize: vi.fn() },
        }
    }

    return {
        Application: vi.fn(makeApp),
        Container: vi.fn(makeContainer),
        Graphics: vi.fn(makeGraphics),
        Text: vi.fn(makeText),
        TextStyle: vi.fn(function () {
            return {}
        }),
        BlurFilter: vi.fn(function () {
            return { destroy: vi.fn() }
        }),
        Assets: { load: vi.fn() },
    }
})

import { init2048GameFramework } from './initFramework'
import { Game2048Renderer } from './Game2048Renderer'
import { Game2048 } from '@cetus/games/2048/Game2048'
import type { Game2048State } from '@cetus/games/2048/frameworkTypes'
import type { Direction, Tile } from '@cetus/games/2048/types'
import type { BaseGameCallbacks } from '@cetus/games/core/types'
import type { ScoreSubmitter } from '@cetus/shared/scores'
import { Application } from 'pixi.js'

const NO_MOVE_RESULT = {
    board: [],
    moved: false,
    scoreGained: 0,
    mergeCount: 0,
    animations: [],
}

const WIN_PAIR = [
    [1024, 1024, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
]
const STUCK_FINAL = [
    [2, 2, 8, 16],
    [8, 16, 32, 64],
    [16, 32, 64, 128],
    [32, 64, 128, 256],
]
const WIN_STUCK_FINAL = [
    [1024, 1024, 8, 16],
    [8, 16, 32, 64],
    [16, 32, 64, 128],
    [32, 64, 128, 256],
]

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function setupDOM(): void {
    document.body.innerHTML = `
        <div id="game-2048-container"></div>
        <div id="merge-feedback"></div>
        <p id="board-warning"></p>
        <p id="game-status" role="status"></p>
        <button id="start-btn">decoy-start</button>
        <button id="end-btn">decoy-end</button>
        <button id="pause-btn">decoy-pause</button>
        <button id="reset-btn">decoy-reset</button>
        <button id="restart-btn">decoy-restart</button>
        <span id="score-display">decoy-score</span>
        <div id="game-over-overlay" class="hidden"></div>
        <span id="custom-final-score">decoy-final</span>
        <span id="final-max-tile">decoy-tile</span>
        <span id="final-moves">decoy-moves</span>
        <div id="load-status">decoy-load</div>
        <div id="game-error" class="hidden"></div>
    `
}

function setBoard(game: Game2048, values: number[][]): void {
    const state = (game as unknown as { state: Game2048State }).state
    state.board = values.map((row, r) =>
        row.map((value, col) =>
            value
                ? {
                      id: `fixture-${r}-${col}`,
                      value,
                      position: { row: r, col },
                  }
                : null
        )
    )
    state.maxTile = Math.max(...values.flat())
}

function boardWith(free: number) {
    const cells = Array.from({ length: 16 }, (_, i) =>
        i < 16 - free
            ? {
                  id: `cell-${i}`,
                  value: 2,
                  position: { row: Math.floor(i / 4), col: i % 4 },
              }
            : null
    )
    return [
        cells.slice(0, 4),
        cells.slice(4, 8),
        cells.slice(8, 12),
        cells.slice(12, 16),
    ]
}

class FakeAudioContext {
    currentTime = 0
    destination = {}
    resume = vi.fn(async () => {})
    close = vi.fn(async () => {})
    createOscillator = vi.fn(() => ({
        type: '',
        frequency: { value: 0 },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
    }))
    createGain = vi.fn(() => ({
        gain: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
    }))
}

describe('init2048GameFramework', () => {
    let result: Awaited<ReturnType<typeof init2048GameFramework>>
    let submitScore: ReturnType<typeof vi.fn>

    beforeEach(() => {
        setupDOM()
        vi.clearAllMocks()
        submitScore = vi.fn(async () => ({
            success: true,
            newAchievements: [],
        }))
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 1)
        )
        if (typeof Element !== 'undefined') {
            Object.defineProperty(Element.prototype, 'animate', {
                value: vi.fn(() => ({
                    cancel: vi.fn(),
                    finished: Promise.resolve(),
                })),
                configurable: true,
                writable: true,
            })
            Object.defineProperty(Element.prototype, 'getAnimations', {
                value: vi.fn(() => []),
                configurable: true,
                writable: true,
            })
        }
    })

    afterEach(() => {
        if (result) {
            try {
                result.cleanup()
            } catch {
                // ignore cleanup errors in teardown
            }
        }
        result = undefined
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
        document.body.innerHTML = ''
    })

    async function mount(
        config: Record<string, unknown> = {},
        callbacks?: BaseGameCallbacks
    ) {
        result = await init2048GameFramework(
            {
                submitScore: submitScore as unknown as ScoreSubmitter,
                ...config,
            },
            callbacks
        )
        expect(result).toBeDefined()
        return result!
    }

    function startRun(handle: NonNullable<typeof result>, undos?: number) {
        if (undos !== undefined) {
            handle.game.setUndos(undos)
        }
        handle.game.reset()
        handle.game.start()
    }

    describe('initialization', () => {
        it('returns undefined when the container is missing', async () => {
            document.getElementById('game-2048-container')!.remove()
            expect(await init2048GameFramework()).toBeUndefined()
        })

        it('rejects a nonpausable configuration before initializing the renderer', async () => {
            await expect(
                init2048GameFramework({ pausable: false })
            ).rejects.toThrow('pausable')
            expect(Application).not.toHaveBeenCalled()
        })

        it('cleans up and rejects when the renderer fails to initialize', async () => {
            const parent = document.createElement('div')
            const canvas = document.createElement('canvas')
            parent.appendChild(canvas)
            vi.mocked(Application).mockImplementationOnce(function () {
                return {
                    init: vi.fn().mockRejectedValue(new Error('WebGL fail')),
                    canvas,
                    stage: { addChild: vi.fn() },
                    destroy: vi.fn(),
                } as unknown as InstanceType<typeof Application>
            })

            await expect(init2048GameFramework()).rejects.toThrow('WebGL fail')
            expect(canvas.parentNode).toBeNull()
        })

        it('returns a handle with the board and decision API', async () => {
            const handle = await mount()
            expect(handle.game).toBeInstanceOf(Game2048)
            expect(handle.renderer).toBeInstanceOf(Game2048Renderer)
            expect(typeof handle.cleanup).toBe('function')
            expect(typeof handle.reset).toBe('function')
            expect(typeof handle.restart).toBe('function')
            expect(typeof handle.getState).toBe('function')
            expect(typeof handle.endGame).toBe('function')
            expect(typeof handle.undo).toBe('function')
            expect(typeof handle.getDecision).toBe('function')
            expect(typeof handle.acknowledgeWin).toBe('function')
            expect(typeof handle.undoFromDecision).toBe('function')
            expect(typeof handle.setSound).toBe('function')
            expect(typeof handle.setReducedMotion).toBe('function')
        })

        it('leaves legacy shell chrome decoys untouched and has no button listeners', async () => {
            const handle = await mount()
            startRun(handle)
            const startBtn = document.getElementById('start-btn')!
            const resetBtn = document.getElementById('reset-btn')!
            const endBtn = document.getElementById('end-btn')!
            startBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            resetBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            endBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            expect(handle.game.getState().isActive).toBe(true)
            expect(startBtn.textContent).toBe('decoy-start')
            expect(document.getElementById('score-display')!.textContent).toBe(
                'decoy-score'
            )
            expect(
                document.getElementById('game-over-overlay')!.className
            ).toBe('hidden')
            expect(
                document.getElementById('custom-final-score')!.textContent
            ).toBe('decoy-final')
            expect(document.getElementById('final-max-tile')!.textContent).toBe(
                'decoy-tile'
            )
            expect(document.getElementById('final-moves')!.textContent).toBe(
                'decoy-moves'
            )
            expect(document.getElementById('load-status')!.textContent).toBe(
                'decoy-load'
            )
            expect(document.getElementById('game-error')!.className).toBe(
                'hidden'
            )
        })
    })

    describe('keyboard controls', () => {
        const keys: Array<[string, Direction]> = [
            ['ArrowUp', 'up'],
            ['ArrowDown', 'down'],
            ['ArrowLeft', 'left'],
            ['ArrowRight', 'right'],
            ['w', 'up'],
            ['a', 'left'],
            ['s', 'down'],
            ['d', 'right'],
            ['W', 'up'],
            ['A', 'left'],
        ]

        it.each(keys)('dispatches %s -> move(%s)', async (key, direction) => {
            const handle = await mount()
            startRun(handle)
            const moveSpy = vi
                .spyOn(handle.game, 'move')
                .mockReturnValue(NO_MOVE_RESULT)

            document.dispatchEvent(
                new KeyboardEvent('keydown', { key, bubbles: true })
            )

            expect(moveSpy).toHaveBeenCalledWith(direction)
        })

        it('ignores non-directional keys and blocks input while a dialog is open', async () => {
            const handle = await mount()
            startRun(handle)
            const moveSpy = vi
                .spyOn(handle.game, 'move')
                .mockReturnValue(NO_MOVE_RESULT)

            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
            )
            const dialog = document.createElement('dialog')
            dialog.setAttribute('open', '')
            document.body.appendChild(dialog)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            expect(moveSpy).not.toHaveBeenCalled()
        })

        it('leaves keys to focused buttons and links instead of driving the board', async () => {
            const handle = await mount()
            startRun(handle)
            const moveSpy = vi
                .spyOn(handle.game, 'move')
                .mockReturnValue(NO_MOVE_RESULT)

            const pauseBtn = document.getElementById('pause-btn')!
            pauseBtn.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                    cancelable: true,
                })
            )
            expect(moveSpy).not.toHaveBeenCalled()

            const anchor = document.createElement('a')
            anchor.href = '/profile'
            document.body.appendChild(anchor)
            anchor.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'a',
                    bubbles: true,
                    cancelable: true,
                })
            )
            expect(moveSpy).not.toHaveBeenCalled()
            anchor.remove()
        })

        it('pauses once on non-repeat P and never resumes from the keyboard', async () => {
            const handle = await mount()
            startRun(handle)
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'p', bubbles: true })
            )
            expect(handle.game.getState().isPaused).toBe(true)

            const pauseSpy = vi.spyOn(handle.game, 'pause')
            handle.game.resume()
            pauseSpy.mockClear()
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'p',
                    bubbles: true,
                    repeat: true,
                })
            )
            expect(pauseSpy).not.toHaveBeenCalled()
        })

        it('does not move before the game starts', async () => {
            const handle = await mount()
            const moveSpy = vi
                .spyOn(handle.game, 'move')
                .mockReturnValue(NO_MOVE_RESULT)

            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowUp',
                    bubbles: true,
                })
            )

            expect(moveSpy).not.toHaveBeenCalled()
        })

        it('U steps back one move only while running and ignores dialogs', async () => {
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            handle.game.move('left')
            expect(handle.game.getState().moveCount).toBe(1)

            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'u', bubbles: true })
            )
            expect(handle.game.getState().moveCount).toBe(0)

            handle.game.pause()
            const undoSpy = vi.spyOn(handle.game, 'undo')
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'u', bubbles: true })
            )
            expect(undoSpy).not.toHaveBeenCalled()
        })
    })

    describe('pointer controls', () => {
        it('triggers moves on swipes and ignores sub-threshold gestures', async () => {
            const handle = await mount()
            startRun(handle)
            const moveSpy = vi
                .spyOn(handle.game, 'move')
                .mockReturnValue(NO_MOVE_RESULT)
            const container = document.getElementById('game-2048-container')!

            container.dispatchEvent(
                new MouseEvent('pointerdown', { clientX: 100, clientY: 100 })
            )
            container.dispatchEvent(
                new MouseEvent('pointerup', { clientX: 250, clientY: 105 })
            )
            expect(moveSpy).toHaveBeenCalledWith('right')

            moveSpy.mockClear()
            container.dispatchEvent(
                new MouseEvent('pointerdown', { clientX: 100, clientY: 100 })
            )
            container.dispatchEvent(
                new MouseEvent('pointerup', { clientX: 105, clientY: 103 })
            )
            expect(moveSpy).not.toHaveBeenCalled()
        })

        it.each([
            ['left', 250, 100, 100, 105],
            ['up', 100, 250, 105, 100],
            ['down', 100, 100, 105, 250],
        ] as const)('triggers %s swipes', async (direction, x1, y1, x2, y2) => {
            const handle = await mount()
            startRun(handle)
            const moveSpy = vi
                .spyOn(handle.game, 'move')
                .mockReturnValue(NO_MOVE_RESULT)
            const container = document.getElementById('game-2048-container')!

            container.dispatchEvent(
                new MouseEvent('pointerdown', { clientX: x1, clientY: y1 })
            )
            container.dispatchEvent(
                new MouseEvent('pointerup', { clientX: x2, clientY: y2 })
            )
            expect(moveSpy).toHaveBeenCalledWith(direction)
        })

        it('focuses the canvas and prevents default on pointerdown', async () => {
            const handle = await mount()
            startRun(handle)
            const container = document.getElementById('game-2048-container')!
            const canvas = container.querySelector(
                'canvas'
            ) as HTMLCanvasElement
            const event = new MouseEvent('pointerdown', {
                clientX: 100,
                clientY: 100,
                cancelable: true,
            })
            const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
            container.dispatchEvent(event)
            expect(preventDefaultSpy).toHaveBeenCalled()
            expect(canvas.focus).toHaveBeenCalled()
        })

        it('clears a cancelled gesture without moving', async () => {
            const handle = await mount()
            startRun(handle)
            const moveSpy = vi
                .spyOn(handle.game, 'move')
                .mockReturnValue(NO_MOVE_RESULT)
            const container = document.getElementById('game-2048-container')!
            container.dispatchEvent(
                new MouseEvent('pointerdown', { clientX: 100, clientY: 100 })
            )
            container.dispatchEvent(new Event('pointercancel'))
            container.dispatchEvent(
                new MouseEvent('pointerup', { clientX: 250, clientY: 100 })
            )
            expect(moveSpy).not.toHaveBeenCalled()
        })
    })

    describe('move animation orchestration', () => {
        it('plays animations when a move produces them', async () => {
            const handle = await mount()
            startRun(handle)
            const rendererSpy = vi.spyOn(handle.renderer, 'playAnimations')
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            await flush()
            expect(rendererSpy).toHaveBeenCalled()
        })

        it('renders directly when a move produces no animations', async () => {
            const handle = await mount()
            startRun(handle)
            const renderSpy = vi.spyOn(handle.renderer, 'render')
            vi.spyOn(handle.game, 'move').mockReturnValue({
                ...NO_MOVE_RESULT,
                moved: true,
                animations: [],
            })
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            await flush()
            expect(renderSpy).toHaveBeenCalled()
        })

        it('catches errors thrown by game.move and queues a pending direction', async () => {
            const handle = await mount()
            startRun(handle)
            const consoleSpy = vi
                .spyOn(console, 'error')
                .mockImplementation(() => {})
            const moveSpy = vi
                .spyOn(handle.game, 'move')
                .mockImplementationOnce(() => {
                    throw new Error('move boom')
                })
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            await flush()
            expect(consoleSpy).toHaveBeenCalledWith(
                'handleMove error',
                expect.any(Error)
            )

            let resolveAnimation: () => void = () => {}
            const animationPromise = new Promise<void>(r => {
                resolveAnimation = r
            })
            vi.spyOn(handle.renderer, 'playAnimations').mockReturnValue(
                animationPromise as Promise<void>
            )
            moveSpy.mockReturnValueOnce({
                ...NO_MOVE_RESULT,
                moved: true,
                animations: [
                    {
                        type: 'move',
                        tileId: 'x',
                        from: { row: 0, col: 0 },
                        to: { row: 0, col: 0 },
                    },
                ],
            })
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            await flush()
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowRight',
                    bubbles: true,
                })
            )
            expect(moveSpy).toHaveBeenCalledTimes(2)
            resolveAnimation()
            await animationPromise
            await flush()
            expect(moveSpy).toHaveBeenLastCalledWith('right')
        })

        it('drops a queued direction and saves when cleanup aborts a pending animation', async () => {
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            const moveSpy = vi.spyOn(handle.game, 'move')
            const endSpy = vi.spyOn(handle.game, 'end')
            let resolveAnimation!: () => void
            const pending = new Promise<void>(resolve => {
                resolveAnimation = resolve
            })
            vi.spyOn(handle.renderer, 'playAnimations').mockReturnValue(pending)

            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            await flush()
            expect(moveSpy).toHaveBeenCalledTimes(1)

            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowRight',
                    bubbles: true,
                })
            )
            expect(moveSpy).toHaveBeenCalledTimes(1)
            submitScore.mockClear()

            handle.cleanup()
            result = undefined
            resolveAnimation()
            await flush()
            await flush()

            expect(moveSpy).toHaveBeenCalledTimes(1)
            expect(endSpy).not.toHaveBeenCalled()
            expect(submitScore).not.toHaveBeenCalled()
        })

        it('does not move when the game is over', async () => {
            const handle = await mount()
            startRun(handle)
            const moveSpy = vi.spyOn(handle.game, 'move')
            const internal = handle.game as unknown as {
                state: { isGameOver: boolean }
            }
            internal.state.isGameOver = true
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            await flush()
            expect(moveSpy).not.toHaveBeenCalled()
        })
    })

    describe('decision pause and acknowledgment', () => {
        it('pauses synchronously on a win with moves left before returning from move()', async () => {
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, WIN_PAIR)

            handle.game.move('left')

            // No await/React effect: the pause happened inside move().
            expect(handle.game.getState()).toMatchObject({
                won: true,
                stuck: false,
                isPaused: true,
                isActive: true,
                isGameOver: false,
            })
            expect(handle.getDecision()).toBe('win')
            expect(submitScore).not.toHaveBeenCalled()

            expect(handle.acknowledgeWin()).toBeNull()
            expect(handle.getDecision()).toBeNull()
            handle.game.resume()
            expect(handle.game.getState().isPaused).toBe(false)
            // Undoing past the acknowledged win never reopens the win decision.
            expect(handle.undo()).toBe(true)
            expect(handle.game.getState().won).toBe(true)
            expect(handle.getDecision()).toBeNull()
            expect(handle.game.getState().isPaused).toBe(false)
        })

        it('does not consume the win acknowledgment before a win is pending', async () => {
            const handle = await mount()
            startRun(handle)

            expect(handle.acknowledgeWin()).toBeNull()
            expect(handle.game.getState().isPaused).toBe(false)

            setBoard(handle.game, WIN_PAIR)
            handle.game.move('left')
            expect(handle.game.getState()).toMatchObject({
                won: true,
                isPaused: true,
                isGameOver: false,
            })
            expect(handle.getDecision()).toBe('win')
        })

        it('pre-empts the no-undo auto-end on a simultaneous win and lockout', async () => {
            const handle = await mount()
            startRun(handle, 0)
            setBoard(handle.game, WIN_STUCK_FINAL)

            handle.game.move('left')

            expect(handle.game.getState()).toMatchObject({
                won: true,
                stuck: true,
                isPaused: true,
                isActive: true,
                isGameOver: false,
            })
            expect(handle.getDecision()).toBe('win')
            expect(handle.acknowledgeWin()).toBeNull()
            expect(handle.game.getState().isPaused).toBe(true)
            expect(handle.game.getState().isGameOver).toBe(false)
            expect(submitScore).not.toHaveBeenCalled()

            await handle.endGame()
            expect(handle.game.getState().isGameOver).toBe(true)
            expect(submitScore).toHaveBeenCalledTimes(1)
        })

        it('auto-ends a stuck run without undo or win and reports no decision', async () => {
            const handle = await mount()
            startRun(handle, 0)
            setBoard(handle.game, STUCK_FINAL)

            handle.game.move('left')
            await flush()

            expect(handle.getDecision()).toBeNull()
            expect(handle.game.getState().isGameOver).toBe(true)
            expect(submitScore).toHaveBeenCalledTimes(1)
        })

        it('win -> continue -> stuck -> undo -> finish submits only at finish', async () => {
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, WIN_PAIR)
            handle.game.move('left')
            expect(handle.getDecision()).toBe('win')
            expect(submitScore).not.toHaveBeenCalled()

            expect(handle.acknowledgeWin()).toBeNull()
            handle.game.resume()
            expect(handle.game.getState().isPaused).toBe(false)

            // Continue to a stuck position with a legal undo.
            setBoard(handle.game, STUCK_FINAL)
            handle.game.move('left')
            expect(handle.getDecision()).toBe('stuck')
            expect(handle.game.getState().isPaused).toBe(true)
            expect(submitScore).not.toHaveBeenCalled()

            expect(handle.undoFromDecision()).toBeNull()
            expect(handle.game.getState()).toMatchObject({
                stuck: false,
                isPaused: false,
                isActive: true,
                won: true,
            })
            expect(handle.getDecision()).toBeNull()
            expect(submitScore).not.toHaveBeenCalled()

            await handle.endGame()
            expect(submitScore).toHaveBeenCalledTimes(1)
        })

        it('simultaneous win + stuck with undo: ack shows stuck, guarded resume+undo runs once', async () => {
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, WIN_STUCK_FINAL)

            handle.game.move('left')
            expect(handle.getDecision()).toBe('win')
            expect(handle.game.getState().stuck).toBe(true)
            expect(handle.game.canUndo()).toBe(true)

            expect(handle.acknowledgeWin()).toBe('stuck')
            expect(handle.getDecision()).toBe('stuck')
            expect(handle.game.getState().isPaused).toBe(true)
            expect(submitScore).not.toHaveBeenCalled()

            const pauseSpy = vi.spyOn(handle.game, 'pause')
            const resumeSpy = vi.spyOn(handle.game, 'resume')
            const undoSpy = vi.spyOn(handle.game, 'undo')
            let reentrant: unknown
            const onResume = () => {
                // An intermediate resume notification re-enters the action:
                // the single guard must not resume/undo a second time or
                // reopen the decision.
                reentrant = handle.undoFromDecision()
            }
            handle.game.on('resume', onResume)

            expect(handle.undoFromDecision()).toBeNull()
            handle.game.off('resume', onResume)
            expect(reentrant).toBe('stuck')
            expect(resumeSpy).toHaveBeenCalledTimes(1)
            expect(undoSpy).toHaveBeenCalledTimes(1)
            expect(pauseSpy).not.toHaveBeenCalled()
            expect(handle.game.getState()).toMatchObject({
                stuck: false,
                isPaused: false,
                isActive: true,
                won: true,
            })
            expect(handle.getDecision()).toBeNull()
            expect(submitScore).not.toHaveBeenCalled()

            // A second undo-from-decision call is a no-op once recovered.
            expect(handle.undoFromDecision()).toBeNull()
            expect(resumeSpy).toHaveBeenCalledTimes(1)
            expect(undoSpy).toHaveBeenCalledTimes(1)

            await handle.endGame()
            expect(submitScore).toHaveBeenCalledTimes(1)
        })

        it('re-pauses on a recoverable rejected undo and finishes an irrecoverable lockout', async () => {
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, STUCK_FINAL)
            handle.game.move('left')
            expect(handle.getDecision()).toBe('stuck')
            expect(handle.game.getState().isPaused).toBe(true)

            const pauseSpy = vi.spyOn(handle.game, 'pause')
            const undoSpy = vi
                .spyOn(handle.game, 'undo')
                .mockReturnValueOnce(false)

            expect(handle.undoFromDecision()).toBe('stuck')
            expect(undoSpy).toHaveBeenCalledTimes(1)
            expect(handle.game.getState().isPaused).toBe(true)
            expect(pauseSpy).toHaveBeenCalledTimes(1)
            expect(submitScore).not.toHaveBeenCalled()

            // Next attempt fails and leaves no legal undo: finish once.
            const internal = handle.game as unknown as {
                state: { undosLeft: number }
            }
            undoSpy.mockImplementationOnce(() => {
                internal.state.undosLeft = 0
                return false
            })
            expect(handle.undoFromDecision()).toBeNull()
            expect(undoSpy).toHaveBeenCalledTimes(2)
            await flush()
            expect(handle.game.getState().isGameOver).toBe(true)
            expect(submitScore).toHaveBeenCalledTimes(1)
        })

        it('reset starts a fresh decision scope and re-arms the win decision', async () => {
            const handle = await mount()
            startRun(handle)
            const firstRun = handle.game.getRunId()
            setBoard(handle.game, WIN_PAIR)
            handle.game.move('left')
            expect(handle.acknowledgeWin()).toBeNull()
            handle.game.resume()

            handle.restart()
            expect(handle.game.getRunId()).not.toBe(firstRun)
            setBoard(handle.game, WIN_PAIR)
            handle.game.move('left')

            expect(handle.getDecision()).toBe('win')
            expect(handle.game.getState().isPaused).toBe(true)
        })

        it('applies a selected undo budget on the next run only', async () => {
            const handle = await mount()
            startRun(handle)
            expect(handle.game.getState().undosLeft).toBe(1)
            handle.game.setUndos(3)
            expect(handle.game.getState().undosLeft).toBe(1)

            handle.restart()
            expect(handle.game.getState().undosLeft).toBe(3)

            handle.game.setUndos(0)
            handle.restart()
            expect(handle.game.getState().undosLeft).toBe(0)
        })
    })

    describe('end, rewards and replay', () => {
        it('fires onEnd once before saving and delivers a late save after replay', async () => {
            let resolveSave!: (value: {
                success: boolean
                newAchievements: unknown[]
            }) => void
            submitScore.mockImplementationOnce(
                () =>
                    new Promise(resolve => {
                        resolveSave = resolve
                    })
            )
            const onEnd = vi.fn()
            const showAchievementAward = vi.fn()
            vi.stubGlobal('showAchievementAward', showAchievementAward)
            const handle = await mount({}, { onEnd })
            startRun(handle)
            handle.game.addScore(32)

            const saving = handle.endGame()
            expect(onEnd).toHaveBeenCalledExactlyOnceWith(
                32,
                expect.objectContaining({ finalScore: 32, gameCompleted: true })
            )
            // Second finish call is a no-op for the same run.
            await handle.endGame()
            expect(onEnd).toHaveBeenCalledTimes(1)

            handle.restart()
            resolveSave({
                success: true,
                newAchievements: [{ id: 'late-award' }],
            })
            await saving
            expect(onEnd).toHaveBeenCalledTimes(1)
            expect(showAchievementAward).toHaveBeenCalledWith([
                { id: 'late-award' },
            ])
            expect(handle.getState()).toMatchObject({
                score: 0,
                isActive: true,
                isGameOver: false,
            })
        })

        it('submits through the injected score transport on finish', async () => {
            const handle = await mount()
            startRun(handle)
            await handle.endGame()
            await flush()
            expect(submitScore).toHaveBeenCalledTimes(1)
            expect(submitScore).toHaveBeenCalledWith(
                expect.objectContaining({ gameId: '2048' })
            )
        })

        it('announces dive start, new high tiles, undo and dive over in game-status', async () => {
            const handle = await mount()
            startRun(handle)
            const status = document.getElementById('game-status')!
            expect(status.textContent).toBe(
                'Dive started. Use arrow keys or swipe to slide.'
            )
            setBoard(handle.game, [
                [32, 32, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            handle.game.move('left')
            expect(document.getElementById('merge-feedback')!.textContent).toBe(
                '+64'
            )
            expect(status.textContent).toContain('New highest tile: 64')
            expect(handle.undo()).toBe(true)
            expect(status.textContent).toBe('Move undone. 0 undos left.')
            await handle.endGame()
            expect(status.textContent).toContain('Dive over. Score 0')
        })

        it('updates the board warning and clears it on inactive state', async () => {
            const handle = await mount()
            startRun(handle)
            const warning = document.getElementById('board-warning')!
            const legalDirections = vi.spyOn(handle.game, 'legalDirections')
            const emitState = () =>
                (
                    handle.game as unknown as { emitStateChange: () => void }
                ).emitStateChange()

            legalDirections.mockReturnValue(['left', 'right'])
            const internal = handle.game as unknown as {
                state: { board: unknown[][] }
            }
            internal.state.board = boardWith(1)
            emitState()
            expect(warning.textContent).toBe('1 cell free')
            expect(warning.classList).not.toContain('urgent')

            legalDirections.mockReturnValue(['left'])
            internal.state.board = boardWith(4)
            emitState()
            expect(warning.textContent).toBe('One way out ◂')
            expect(warning.classList).toContain('urgent')

            legalDirections.mockReturnValue(['left', 'right'])
            internal.state.board = boardWith(6)
            emitState()
            expect(warning.textContent).toBe('')
            expect(warning.classList).not.toContain('urgent')

            internal.state.board = boardWith(1)
            ;(internal.state as unknown as { isActive: boolean }).isActive =
                false
            emitState()
            expect(warning.textContent).toBe('')
        })

        it('calls showAchievementAward for structured end rewards', async () => {
            const showAchievementAward = vi.fn()
            vi.stubGlobal('showAchievementAward', showAchievementAward)
            submitScore.mockResolvedValueOnce({
                success: true,
                newAchievements: [
                    {
                        id: 'tile_master',
                        name: 'Tile Master',
                        description: 'Reach 2048',
                        icon: 'trophy',
                        rarity: 'epic',
                    },
                ],
            })
            const handle = await mount()
            startRun(handle)
            await handle.endGame()
            await flush()
            expect(showAchievementAward).toHaveBeenCalled()
        })
    })

    describe('preferences and cleanup', () => {
        it('gates score blips on sound and closes audio on cleanup', async () => {
            const audio = new FakeAudioContext()
            const AudioContextMock = vi.fn(function () {
                return audio
            })
            vi.stubGlobal('AudioContext', AudioContextMock)
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            handle.setSound(false)
            handle.game.move('left')
            expect(AudioContextMock).not.toHaveBeenCalled()

            handle.game.move('right')
            handle.setSound(true)
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            handle.game.move('left')
            expect(AudioContextMock).toHaveBeenCalledTimes(1)
            handle.cleanup()
            result = undefined
            expect(audio.close).toHaveBeenCalledTimes(1)
        })

        it('uses reduced-motion keyframes for merge feedback', async () => {
            const handle = await mount()
            startRun(handle)
            handle.setReducedMotion(true)
            const animate = vi.spyOn(
                document.getElementById('merge-feedback')!,
                'animate'
            )
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            handle.game.move('left')
            expect(animate).toHaveBeenCalledWith(
                [{ opacity: 1 }, { opacity: 1 }],
                { duration: 900 }
            )
        })

        it('cancels active merge feedback when reduced motion turns on', async () => {
            const handle = await mount()
            startRun(handle)
            const feedback = document.getElementById('merge-feedback')!
            const activeAnimation = { cancel: vi.fn() }
            vi.spyOn(feedback, 'animate').mockReturnValue(
                activeAnimation as unknown as Animation
            )
            const getAnimations = vi
                .spyOn(feedback, 'getAnimations')
                .mockReturnValue([])
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            handle.game.move('left')
            expect(activeAnimation.cancel).not.toHaveBeenCalled()

            getAnimations.mockReturnValue([
                activeAnimation as unknown as Animation,
            ])
            handle.setReducedMotion(true)
            expect(activeAnimation.cancel).toHaveBeenCalledTimes(1)
        })

        it('runs every cleanup step even when renderer cleanup throws', async () => {
            const audio = new FakeAudioContext()
            vi.stubGlobal(
                'AudioContext',
                vi.fn(function () {
                    return audio
                })
            )
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            handle.game.move('left')
            expect(audio.close).not.toHaveBeenCalled()

            vi.spyOn(handle.renderer, 'cleanup').mockImplementationOnce(() => {
                throw new Error('renderer cleanup failed')
            })
            const destroySpy = vi.spyOn(handle.game, 'destroy')
            const moveSpy = vi.spyOn(handle.game, 'move')

            expect(() => handle.cleanup()).toThrow('renderer cleanup failed')
            expect(destroySpy).toHaveBeenCalledTimes(1)
            expect(audio.close).toHaveBeenCalledTimes(1)
            expect(handle.game.listenerCount('end')).toBe(0)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            expect(moveSpy).not.toHaveBeenCalled()
            expect(() => handle.cleanup()).not.toThrow()
            expect(handle.game.destroy).toHaveBeenCalledTimes(1)
            result = undefined
        })

        it('cleans partial initialization and rethrows when the initial render fails', async () => {
            const renderSpy = vi
                .spyOn(Game2048Renderer.prototype, 'render')
                .mockImplementationOnce(() => {
                    throw new Error('initial render failed')
                })
            const moveSpy = vi.spyOn(Game2048.prototype, 'move')

            await expect(
                init2048GameFramework({
                    submitScore: submitScore as unknown as ScoreSubmitter,
                })
            ).rejects.toThrow('initial render failed')
            expect(
                document.querySelectorAll('#game-2048-container canvas')
            ).toHaveLength(0)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            expect(moveSpy).not.toHaveBeenCalled()

            renderSpy.mockRestore()
            moveSpy.mockRestore()
            const handle = await mount()
            expect(
                document.querySelectorAll('#game-2048-container canvas')
            ).toHaveLength(1)
            expect(handle.getState().isActive).toBe(false)
        })
    })

    describe('beforeunload warning', () => {
        it('calls preventDefault when a game is in progress and not otherwise', async () => {
            const handle = await mount()
            const idleEvent = new Event('beforeunload', { cancelable: true })
            const idleSpy = vi.spyOn(idleEvent, 'preventDefault')
            window.dispatchEvent(idleEvent)
            expect(idleSpy).not.toHaveBeenCalled()

            startRun(handle)
            const event = new Event('beforeunload', { cancelable: true })
            const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
            window.dispatchEvent(event)
            expect(preventDefaultSpy).toHaveBeenCalled()
        })
    })

    describe('reset motion', () => {
        it('cancels a pending move animation and renders the reset board', async () => {
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            let resolveAnimation!: () => void
            const pending = new Promise<void>(resolve => {
                resolveAnimation = resolve
            })
            const playSpy = vi
                .spyOn(handle.renderer, 'playAnimations')
                .mockReturnValue(pending)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            await flush()
            expect(playSpy).toHaveBeenCalled()

            const cancelSpy = vi.spyOn(handle.renderer, 'cancelAnimations')
            const renderSpy = vi.spyOn(handle.renderer, 'render')
            handle.reset()

            expect(cancelSpy).toHaveBeenCalled()
            expect(handle.game.getState()).toMatchObject({
                moveCount: 0,
                gameStarted: false,
                isActive: false,
            })
            const lastRendered = renderSpy.mock.calls.at(
                -1
            )?.[0] as Game2048State
            expect(lastRendered.board.flat().every(cell => cell === null)).toBe(
                true
            )
            const renderCalls = renderSpy.mock.calls.length
            resolveAnimation()
            await flush()
            expect(renderSpy.mock.calls.length).toBe(renderCalls)
            expect(
                (
                    handle.renderer as unknown as {
                        tileSprites: Map<string, unknown>
                    }
                ).tileSprites.size
            ).toBe(0)
        })
    })

    describe('restart', () => {
        it('resets and starts a fresh run with a new run id', async () => {
            const handle = await mount()
            startRun(handle)
            setBoard(handle.game, [
                [2, 2, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ])
            handle.game.move('left')
            const before = handle.game.getRunId()

            handle.restart()

            const state = handle.game.getState()
            expect(handle.game.getRunId()).not.toBe(before)
            expect(state.gameStarted).toBe(true)
            expect(state.score).toBe(0)
            expect(state.moveCount).toBe(0)
            const tiles = state.board
                .flat()
                .filter((t): t is Tile => t !== null)
            expect(tiles.length).toBe(2)
        })
    })
})
