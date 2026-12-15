import {
    type Mock,
    describe,
    it,
    expect,
    vi,
    beforeEach,
    afterEach,
} from 'vitest'
import { initBubbleShooterGameFramework } from './initFramework'

vi.mock('@/lib/services/scoreService', () => ({
    saveGameScore: vi.fn().mockResolvedValue({ success: true }),
    submitScore: vi.fn().mockResolvedValue({
        success: true,
        newAchievements: [],
    }),
}))

vi.mock('@cetus/games/bubble-shooter/BubbleShooterGame', () => ({
    BubbleShooterGame: vi.fn().mockImplementation(function () {
        return {
            start: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            end: vi.fn().mockResolvedValue(undefined),
            reset: vi.fn(),
            destroy: vi.fn(),
            on: vi.fn(),
            off: vi.fn(),
            getState: vi.fn(() => ({
                score: 0,
                timeRemaining: 9999,
                isActive: false,
                isPaused: false,
                isGameOver: false,
                gameStarted: false,
                grid: [],
                shooter: { x: 300, y: 740 },
                currentBubble: null,
                nextBubble: null,
                aimAngle: -Math.PI / 2,
                projectile: null,
                bubblesRemaining: 0,
                shotsFired: 0,
                bubblesPopped: 0,
                largestCombo: 0,
                needsRedraw: false,
            })),
            setAimAngle: vi.fn(),
            shoot: vi.fn(),
            update: vi.fn(),
            markRendered: vi.fn(),
            getConfig: vi.fn(() => ({ gameWidth: 600, gameHeight: 800 })),
            getConstantsView: vi.fn(() => ({})),
        }
    }),
    DEFAULT_BUBBLE_SHOOTER_CONFIG: {
        duration: Number.MAX_SAFE_INTEGER,
        pausable: true,
        resettable: true,
        bubbleRadius: 20,
        gridWidth: 14,
        gridHeight: 20,
        colors: [0xff4444, 0x44ff44, 0x4444ff],
        gameWidth: 600,
        gameHeight: 800,
        shooterY: 740,
        projectileSpeed: 720,
        initialRows: 5,
        rowAddInterval: 5,
        bubbleFillChance: 0.8,
        newRowFillChance: 0.6,
        backgroundColor: 0,
    },
}))

interface MockCanvas {
    style: Record<string, string>
    setAttribute: Mock
    parentNode: null
    tabIndex: number
    addEventListener: Mock
    removeEventListener: Mock
    getBoundingClientRect: Mock
}

vi.mock('./BubbleShooterRenderer', () => ({
    BubbleShooterRenderer: vi.fn().mockImplementation(function () {
        const listeners: Record<string, Set<(...args: unknown[]) => void>> = {}
        let rect = { left: 0, top: 0, width: 300, height: 400 }
        const canvas: MockCanvas & { parentNode: unknown } = {
            style: {},
            setAttribute: vi.fn(),
            parentNode: null,
            tabIndex: -1,
            addEventListener: vi.fn(
                (event: string, handler: (...args: unknown[]) => void) => {
                    ;(listeners[event] ??= new Set()).add(handler)
                }
            ),
            removeEventListener: vi.fn(
                (event: string, handler: (...args: unknown[]) => void) => {
                    listeners[event]?.delete(handler)
                }
            ),
            getBoundingClientRect: vi.fn(() => rect),
        }
        return {
            initialize: vi.fn().mockResolvedValue(undefined),
            render: vi.fn(),
            cleanup: vi.fn(),
            getApp: vi.fn(() => ({
                canvas,
            })),
            _canvasListeners: listeners,
            _canvas: canvas,
            _setRect: (next: typeof rect) => {
                rect = next
            },
        }
    }),
    createBubbleShooterRendererConfig: vi.fn(() => ({
        type: 'canvas',
        container: '#game-container',
    })),
}))

vi.mock('@cetus/games/core/errors', () => ({
    DOMElementNotFoundError: class DOMElementNotFoundError extends Error {
        constructor(id: string) {
            super(`DOM element not found: ${id}`)
        }
    },
    handleGameError: vi.fn(),
}))

vi.mock('./drawing', () => ({
    drawBubbleOnCanvas: vi.fn(),
}))
vi.mock('@cetus/games/shared/colors', () => ({
    hexToPixiColor: vi.fn(),
    pixiColorToHex: vi.fn((c: number) => `#${c.toString(16)}`),
}))

function createElement<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs: Record<string, string> = {}
): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag)
    for (const [key, value] of Object.entries(attrs)) {
        el.setAttribute(key, value)
    }
    return el
}

type PreviewCtx = {
    fillRect: Mock
    clearRect: Mock
    fillStyle: string
}

function setupDOM(): {
    currentBubbleCtx: PreviewCtx
    nextBubbleCtx: PreviewCtx
    decoys: Record<string, HTMLElement>
} {
    const container = createElement('div', { id: 'game-container' })
    const currentBubble = createElement('canvas', {
        id: 'current-bubble',
        width: '64',
        height: '64',
    })
    const nextBubble = createElement('canvas', {
        id: 'next-bubble',
        width: '48',
        height: '48',
    })
    // Legacy shell decoys: the initializer must not bind or write any of
    // these (React owns the shell chrome now).
    const decoys: Record<string, HTMLElement> = {}
    const make = (
        tag: keyof HTMLElementTagNameMap,
        id: string,
        text: string,
        attrs: Record<string, string> = {}
    ) => {
        const el = createElement(tag, { id, ...attrs })
        el.textContent = text
        decoys[id] = el
        return el
    }
    const score = make('span', 'score', '7')
    const bubblesRemaining = make('span', 'bubbles-remaining', '77')
    const finalScore = make('span', 'final-score', 'decoy-score')
    const finalBubblesPopped = make('span', 'final-bubbles-popped', 'decoy')
    const finalShots = make('span', 'final-shots', 'decoy')
    const finalAccuracy = make('span', 'final-accuracy', 'decoy')
    const finalCombo = make('span', 'final-combo', 'decoy')
    const overlay = make('div', 'game-over-overlay', '', {
        class: 'hidden',
    })
    const pauseOverlay = make('div', 'pause-overlay', '', {
        class: 'hidden',
    })
    const startBtn = make('button', 'start-btn', 'decoy-start')
    startBtn.style.display = 'inline-flex'
    const endBtn = make('button', 'end-btn', 'decoy-end')
    endBtn.style.display = 'none'
    const pauseBtn = make('button', 'pause-btn', 'decoy-pause')
    const resetBtn = make('button', 'reset-btn', 'decoy-reset')
    const restartBtn = make('button', 'restart-btn', 'decoy-restart')
    const resumeBtn = make('button', 'resume-btn', 'decoy-resume')

    document.body.replaceChildren(
        container,
        currentBubble,
        nextBubble,
        score,
        bubblesRemaining,
        finalScore,
        finalBubblesPopped,
        finalShots,
        finalAccuracy,
        finalCombo,
        overlay,
        pauseOverlay,
        startBtn,
        endBtn,
        pauseBtn,
        resetBtn,
        restartBtn,
        resumeBtn
    )

    const currentBubbleCtx: PreviewCtx = {
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        fillStyle: '',
    }
    const nextBubbleCtx: PreviewCtx = {
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        fillStyle: '',
    }

    Object.defineProperty(currentBubble, 'getContext', {
        value: vi.fn(() => currentBubbleCtx),
        writable: true,
    })
    Object.defineProperty(nextBubble, 'getContext', {
        value: vi.fn(() => nextBubbleCtx),
        writable: true,
    })

    return { currentBubbleCtx, nextBubbleCtx, decoys }
}

function emitCanvas(renderer: unknown, event: string, payload: Event) {
    const listeners = (
        renderer as {
            _canvasListeners: Record<string, Set<(...a: unknown[]) => void>>
        }
    )._canvasListeners[event]
    for (const handler of [...(listeners ?? [])]) {
        handler(payload)
    }
}

function canvasListenerCount(renderer: unknown, event: string): number {
    return (
        (
            renderer as {
                _canvasListeners: Record<string, Set<(...a: unknown[]) => void>>
            }
        )._canvasListeners[event]?.size ?? 0
    )
}

describe('initBubbleShooterGameFramework', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    let result: Awaited<ReturnType<typeof initBubbleShooterGameFramework>>
    let currentBubbleCtx: PreviewCtx
    let nextBubbleCtx: PreviewCtx
    let decoys: Record<string, HTMLElement>

    beforeEach(() => {
        const ctxs = setupDOM()
        currentBubbleCtx = ctxs.currentBubbleCtx
        nextBubbleCtx = ctxs.nextBubbleCtx
        decoys = ctxs.decoys
        vi.clearAllMocks()
        vi.useFakeTimers()
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            rafCallbacks.push(cb)
            return rafCallbacks.length
        })
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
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
        vi.useRealTimers()
        vi.unstubAllGlobals()
        document.body.replaceChildren()
        rafCallbacks.length = 0
    })

    describe('initialization', () => {
        it('returns undefined when game-container is missing', async () => {
            document.getElementById('game-container')!.remove()
            const res = await initBubbleShooterGameFramework()
            expect(res).toBeUndefined()
        })

        it('returns undefined when current-bubble canvas is missing', async () => {
            document.getElementById('current-bubble')!.remove()
            const res = await initBubbleShooterGameFramework()
            expect(res).toBeUndefined()
        })

        it('returns undefined when next-bubble canvas is missing', async () => {
            document.getElementById('next-bubble')!.remove()
            const res = await initBubbleShooterGameFramework()
            expect(res).toBeUndefined()
        })

        it('rejects and cleans up when renderer initialization fails', async () => {
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            const cleanupFn = vi.fn()
            vi.mocked(BubbleShooterRenderer).mockImplementationOnce(
                function () {
                    return {
                        initialize: vi
                            .fn()
                            .mockRejectedValue(new Error('PixiJS failed')),
                        render: vi.fn(),
                        cleanup: cleanupFn,
                        getApp: vi.fn(() => null),
                    } as any
                }
            )
            await expect(initBubbleShooterGameFramework()).rejects.toThrow(
                'PixiJS failed'
            )
            expect(cleanupFn).toHaveBeenCalledTimes(1)
        })

        it('returns an object with game, renderer, cleanup, restart, getState, endGame', async () => {
            result = await initBubbleShooterGameFramework()
            expect(result).toBeDefined()
            expect(result!.game).toBeDefined()
            expect(result!.renderer).toBeDefined()
            expect(typeof result!.cleanup).toBe('function')
            expect(typeof result!.restart).toBe('function')
            expect(typeof result!.getState).toBe('function')
            expect(typeof result!.endGame).toBe('function')
        })

        it('calls renderer.initialize, renders the initial state and starts the loop', async () => {
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const rendererInstance = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            expect(rendererInstance.initialize).toHaveBeenCalled()
            expect(rendererInstance.render).toHaveBeenCalled()
            expect(rafCallbacks.length).toBeGreaterThan(0)
        })
    })

    describe('game instance methods', () => {
        it('restart clears the previews and calls game.reset', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            result!.restart()
            expect(gameMock.reset).toHaveBeenCalled()
            expect(currentBubbleCtx.clearRect).toHaveBeenCalled()
            expect(nextBubbleCtx.clearRect).toHaveBeenCalled()
        })

        it('getState returns the game state', async () => {
            result = await initBubbleShooterGameFramework()
            expect(result!.getState()).toHaveProperty('score')
        })

        it('endGame calls game.end', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            await result!.endGame()
            expect(gameMock.end).toHaveBeenCalled()
        })

        it('cleanup is idempotent and destroys game/renderer once', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererMock = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value

            result!.cleanup()
            result!.cleanup()
            result = undefined

            expect(cancelAnimationFrame).toHaveBeenCalledTimes(1)
            expect(rendererMock.cleanup).toHaveBeenCalledTimes(1)
            expect(gameMock.destroy).toHaveBeenCalledTimes(1)
        })
    })

    describe('shell ownership (no legacy chrome)', () => {
        it('does not bind legacy shell buttons', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            decoys['start-btn'].click()
            decoys['end-btn'].click()
            decoys['pause-btn'].click()
            decoys['reset-btn'].click()
            decoys['restart-btn'].click()
            decoys['resume-btn'].click()
            expect(gameMock.start).not.toHaveBeenCalled()
            expect(gameMock.end).not.toHaveBeenCalled()
            expect(gameMock.pause).not.toHaveBeenCalled()
            expect(gameMock.resume).not.toHaveBeenCalled()
            expect(gameMock.reset).not.toHaveBeenCalled()
        })

        it('leaves shell chrome DOM untouched across callbacks', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const customCallbacks = {
                onStart: vi.fn(),
                onScoreUpdate: vi.fn(),
                onStateChange: vi.fn(),
                onEnd: vi.fn(),
            }
            result = await initBubbleShooterGameFramework(
                undefined,
                customCallbacks
            )
            const callbacksArg = vi.mocked(BubbleShooterGame).mock
                .calls[0][1] as any

            callbacksArg.onStart()
            callbacksArg.onScoreUpdate(150)
            callbacksArg.onStateChange({
                bubblesRemaining: 42,
                currentBubble: null,
                nextBubble: null,
            })
            callbacksArg.onEnd(250, {
                finalScore: 250,
                timeElapsed: 30,
                gameCompleted: true,
                bubblesPopped: 9,
                shotsFired: 12,
                accuracy: 75,
                largestCombo: 5,
            })

            expect(decoys['start-btn'].textContent).toBe('decoy-start')
            expect(decoys['start-btn'].style.display).toBe('inline-flex')
            expect(decoys['end-btn'].style.display).toBe('none')
            expect(decoys['score'].textContent).toBe('7')
            expect(decoys['bubbles-remaining'].textContent).toBe('77')
            expect(decoys['final-score'].textContent).toBe('decoy-score')
            expect(decoys['final-bubbles-popped'].textContent).toBe('decoy')
            expect(decoys['final-shots'].textContent).toBe('decoy')
            expect(decoys['final-accuracy'].textContent).toBe('decoy')
            expect(decoys['final-combo'].textContent).toBe('decoy')
            expect(decoys['game-over-overlay'].classList).toContain('hidden')
            expect(decoys['pause-overlay'].classList).toContain('hidden')
        })
    })

    describe('canvas aim/shoot handlers', () => {
        it('maps pointer coordinates on a scaled canvas to game coordinates', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererInstance = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                projectile: null,
                currentBubble: { x: 300, y: 700, color: 0xff0000 },
                shooter: { x: 300, y: 740 },
            } as any)

            emitCanvas(
                rendererInstance,
                'pointermove',
                new MouseEvent('pointermove', { clientX: 100, clientY: 100 })
            )
            expect(gameMock.setAimAngle).toHaveBeenCalledWith(
                Math.atan2(200 - 700, 200 - 300)
            )
        })

        it('pointerdown aims before shooting', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererInstance = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                projectile: null,
                currentBubble: { x: 300, y: 700, color: 0xff0000 },
                shooter: { x: 300, y: 740 },
            } as any)
            vi.mocked(gameMock.setAimAngle).mockClear()
            vi.mocked(gameMock.shoot).mockClear()

            emitCanvas(
                rendererInstance,
                'pointerdown',
                new MouseEvent('pointerdown', { clientX: 100, clientY: 100 })
            )
            expect(gameMock.setAimAngle).toHaveBeenCalledBefore(gameMock.shoot)
            expect(gameMock.shoot).toHaveBeenCalledTimes(1)
        })

        it('one shot after resizing maps to the resized canvas rect and launches once', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererInstance = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value as unknown as {
                _setRect: (r: {
                    left: number
                    top: number
                    width: number
                    height: number
                }) => void
            }
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                projectile: null,
                currentBubble: { x: 300, y: 700, color: 0xff0000 },
                shooter: { x: 300, y: 740 },
            } as any)
            vi.mocked(gameMock.setAimAngle).mockClear()
            vi.mocked(gameMock.shoot).mockClear()

            // The shell resized the canvas (portrait host) before the shot.
            rendererInstance._setRect({
                left: 10,
                top: 20,
                width: 150,
                height: 200,
            })
            emitCanvas(
                rendererInstance,
                'pointerdown',
                new MouseEvent('pointerdown', { clientX: 85, clientY: 120 })
            )
            // pointerX = (85 - 10) * (600 / 150) = 300
            // pointerY = (120 - 20) * (800 / 200) = 400
            expect(gameMock.setAimAngle).toHaveBeenCalledWith(
                Math.atan2(400 - 700, 300 - 300)
            )
            expect(gameMock.shoot).toHaveBeenCalledTimes(1)
            expect(gameMock.setAimAngle).toHaveBeenCalledBefore(gameMock.shoot)
        })

        it('ignores pointermove when the game is not active', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererInstance = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: false,
            } as any)
            vi.mocked(gameMock.setAimAngle).mockClear()
            emitCanvas(
                rendererInstance,
                'pointermove',
                new MouseEvent('pointermove', { clientX: 100, clientY: 100 })
            )
            expect(gameMock.setAimAngle).not.toHaveBeenCalled()
        })

        it('aims from the shooter when currentBubble is null', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererInstance = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                projectile: null,
                currentBubble: null,
                shooter: { x: 300, y: 740 },
            })
            vi.mocked(gameMock.setAimAngle).mockClear()
            emitCanvas(
                rendererInstance,
                'pointermove',
                new MouseEvent('pointermove', { clientX: 100, clientY: 100 })
            )
            expect(gameMock.setAimAngle).toHaveBeenCalled()
        })
    })

    describe('keyboard controls', () => {
        it('p key toggles pause when active (no dialog open)', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isGameOver: false,
                isPaused: false,
            } as any)
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'p', bubbles: true })
            )
            expect(gameMock.pause).toHaveBeenCalled()
        })

        it('p key resumes when paused', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isGameOver: false,
                isPaused: true,
            } as any)
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'p', bubbles: true })
            )
            expect(gameMock.resume).toHaveBeenCalled()
        })

        it('ignores pause key when not active and auto-repeat', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'p', bubbles: true })
            )
            expect(gameMock.pause).not.toHaveBeenCalled()

            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isGameOver: false,
                isPaused: false,
            } as any)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'p',
                    repeat: true,
                    bubbles: true,
                })
            )
            expect(gameMock.pause).not.toHaveBeenCalled()
        })

        it('arrows adjust aim and Space shoots while active', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                isGameOver: false,
                aimAngle: -1,
            } as any)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            expect(gameMock.setAimAngle).toHaveBeenCalledWith(-1.06)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowRight',
                    bubbles: true,
                })
            )
            expect(gameMock.setAimAngle).toHaveBeenCalledWith(-0.94)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    code: 'Space',
                    key: ' ',
                    bubbles: true,
                })
            )
            expect(gameMock.shoot).toHaveBeenCalledTimes(1)
        })

        it('blocks board keys while any dialog is open (sheet, pause, reward)', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                isGameOver: false,
                aimAngle: -1,
            } as any)
            const dialog = document.createElement('dialog')
            dialog.setAttribute('open', '')
            document.body.appendChild(dialog)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    code: 'Space',
                    key: ' ',
                    bubbles: true,
                })
            )
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'p', bubbles: true })
            )
            expect(gameMock.setAimAngle).not.toHaveBeenCalled()
            expect(gameMock.shoot).not.toHaveBeenCalled()
            expect(gameMock.pause).not.toHaveBeenCalled()
        })

        it('ignores keys targeting editable controls and buttons', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                isGameOver: false,
                aimAngle: -1,
            } as any)
            const input = document.createElement('input')
            const button = document.createElement('button')
            document.body.append(input, button)
            input.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            button.dispatchEvent(
                new KeyboardEvent('keydown', {
                    code: 'Space',
                    key: ' ',
                    bubbles: true,
                })
            )
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'p',
                    bubbles: true,
                })
            )
            expect(gameMock.setAimAngle).not.toHaveBeenCalled()
            expect(gameMock.shoot).not.toHaveBeenCalled()
            expect(gameMock.pause).toHaveBeenCalledTimes(1)
        })
    })

    describe('reward dispatch', () => {
        it('forwards structured-end achievements and challenges to window sinks', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const showAchievementAward = vi.fn()
            const showChallengeComplete = vi.fn()
            vi.stubGlobal('showAchievementAward', showAchievementAward)
            vi.stubGlobal('showChallengeComplete', showChallengeComplete)
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const onGameEndCall = vi
                .mocked(gameMock.on)
                .mock.calls.find((call: any[]) => call[0] === 'end')
            const onGameEnd = onGameEndCall?.[1] as
                ((event: unknown) => void) | undefined

            onGameEnd?.({
                data: {
                    score: 120,
                    stats: { bubblesPopped: 12 },
                    newAchievements: [{ id: 'bubble_master' }],
                    challengeUpdates: {
                        completedChallenges: [{ id: 'score_bubble_50' }],
                    },
                },
            })
            expect(showAchievementAward).toHaveBeenCalledWith([
                { id: 'bubble_master' },
            ])
            expect(showChallengeComplete).toHaveBeenCalledWith({
                completedChallenges: [{ id: 'score_bubble_50' }],
            })
            vi.unstubAllGlobals()
        })

        it('ignores bare timer ends and handles empty structured ends', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const showAchievementAward = vi.fn()
            vi.stubGlobal('showAchievementAward', showAchievementAward)
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const onGameEndCall = vi
                .mocked(gameMock.on)
                .mock.calls.find((call: any[]) => call[0] === 'end')
            const onGameEnd = onGameEndCall?.[1] as
                ((event: unknown) => void) | undefined

            onGameEnd?.({ data: { newAchievements: [{ id: 'bare-end' }] } })
            onGameEnd?.({
                data: {
                    score: 0,
                    stats: { bubblesPopped: 0 },
                },
            })
            expect(showAchievementAward).not.toHaveBeenCalled()
            vi.unstubAllGlobals()
        })
    })

    describe('beforeunload handler', () => {
        it('calls preventDefault when game is active', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isGameOver: false,
                isPaused: false,
            } as any)
            const event = new Event('beforeunload', { cancelable: true })
            const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
            window.dispatchEvent(event)
            expect(preventDefaultSpy).toHaveBeenCalled()
        })

        it('does not call preventDefault when game is not active', async () => {
            result = await initBubbleShooterGameFramework()
            const event = new Event('beforeunload', { cancelable: true })
            const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
            window.dispatchEvent(event)
            expect(preventDefaultSpy).not.toHaveBeenCalled()
        })
    })

    describe('render loop', () => {
        it('renders when needsRedraw is true', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererMock = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                needsRedraw: true,
            } as any)
            vi.mocked(rendererMock.render).mockClear()
            rafCallbacks[rafCallbacks.length - 1](0)
            expect(rendererMock.render).toHaveBeenCalled()
            expect(gameMock.markRendered).toHaveBeenCalled()
        })

        it('does not render when needsRedraw is false', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererMock = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                needsRedraw: false,
            } as any)
            vi.mocked(rendererMock.render).mockClear()
            rafCallbacks[rafCallbacks.length - 1](0)
            expect(rendererMock.render).not.toHaveBeenCalled()
        })

        it('passes the frame delta in seconds', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            vi.mocked(gameMock.update).mockClear()
            const base = 1_000
            vi.spyOn(performance, 'now')
                .mockReturnValueOnce(base)
                .mockReturnValueOnce(base + 16)
            rafCallbacks.shift()?.(base)
            rafCallbacks.shift()?.(base + 16)
            expect(gameMock.update).toHaveBeenLastCalledWith(0.016)
        })
    })

    describe('custom callbacks passthrough', () => {
        it('forwards onStateChange, onScoreUpdate, onStart and onEnd', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const onStateChange = vi.fn()
            const onScoreUpdate = vi.fn()
            const onStart = vi.fn()
            const onEnd = vi.fn()
            result = await initBubbleShooterGameFramework(undefined, {
                onStateChange,
                onScoreUpdate,
                onStart,
                onEnd,
            })
            const callbacksArg = vi.mocked(BubbleShooterGame).mock
                .calls[0][1] as any
            callbacksArg.onStateChange({
                bubblesRemaining: 0,
                currentBubble: null,
                nextBubble: null,
            })
            callbacksArg.onScoreUpdate(20)
            callbacksArg.onStart()
            callbacksArg.onEnd(100, {
                finalScore: 100,
                timeElapsed: 10,
                gameCompleted: false,
                bubblesPopped: 1,
                shotsFired: 2,
                accuracy: 50,
                largestCombo: 1,
            })
            expect(onStateChange).toHaveBeenCalled()
            expect(onScoreUpdate).toHaveBeenCalledWith(20)
            expect(onStart).toHaveBeenCalled()
            expect(onEnd).toHaveBeenCalledWith(100, expect.any(Object))
        })
    })

    describe('renderer error cleanup paths', () => {
        it('removes the canvas and cleans up the renderer when initialize fails with a mounted canvas', async () => {
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            const parent = document.createElement('div')
            const canvas = document.createElement('canvas')
            parent.appendChild(canvas)
            const cleanupFn = vi.fn()
            vi.mocked(BubbleShooterRenderer).mockImplementationOnce(
                function () {
                    return {
                        initialize: vi
                            .fn()
                            .mockRejectedValue(new Error('PixiJS failed')),
                        render: vi.fn(),
                        cleanup: cleanupFn,
                        getApp: vi.fn(() => ({ canvas })),
                    } as any
                }
            )
            await expect(initBubbleShooterGameFramework()).rejects.toThrow(
                'PixiJS failed'
            )
            expect(cleanupFn).toHaveBeenCalledTimes(1)
            expect(canvas.parentNode).toBeNull()
        })

        it('logs cleanup errors but rejects with the original init failure', async () => {
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            const parent = document.createElement('div')
            const canvas = document.createElement('canvas')
            parent.appendChild(canvas)
            vi.mocked(BubbleShooterRenderer).mockImplementationOnce(
                function () {
                    return {
                        initialize: vi
                            .fn()
                            .mockRejectedValue(new Error('PixiJS failed')),
                        render: vi.fn(),
                        cleanup: vi.fn().mockImplementation(() => {
                            throw new Error('cleanup boom')
                        }),
                        getApp: vi.fn(() => ({ canvas })),
                    } as any
                }
            )
            const consoleSpy = vi
                .spyOn(console, 'error')
                .mockImplementation(() => {})
            await expect(initBubbleShooterGameFramework()).rejects.toThrow(
                'PixiJS failed'
            )
            expect(consoleSpy).toHaveBeenCalled()
            consoleSpy.mockRestore()
        })

        it('cleans partial initialization and rethrows when the initial render fails', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            const canvas = document.createElement('canvas')
            const cleanupFn = vi.fn(() => canvas.remove())
            vi.mocked(BubbleShooterRenderer).mockImplementationOnce(
                function () {
                    return {
                        initialize: vi.fn(async () => {
                            document
                                .getElementById('game-container')!
                                .appendChild(canvas)
                        }),
                        render: vi.fn(() => {
                            throw new Error('render failed')
                        }),
                        cleanup: cleanupFn,
                        getApp: vi.fn(() => ({ canvas })),
                    } as any
                }
            )

            await expect(initBubbleShooterGameFramework()).rejects.toThrow(
                'render failed'
            )

            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            expect(cleanupFn).toHaveBeenCalledTimes(1)
            expect(canvas.isConnected).toBe(false)
            expect(gameMock.destroy).toHaveBeenCalledTimes(1)
            const endHandler = vi
                .mocked(gameMock.on)
                .mock.calls.find((call: unknown[]) => call[0] === 'end')?.[1]
            expect(endHandler).toBeDefined()
            expect(gameMock.off).toHaveBeenCalledWith('end', endHandler)

            // Keyboard, canvas and unload listeners were detached too.
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                isGameOver: false,
            } as any)
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'p', bubbles: true })
            )
            expect(gameMock.pause).not.toHaveBeenCalled()
            canvas.dispatchEvent(
                new MouseEvent('pointerdown', { clientX: 10, clientY: 10 })
            )
            expect(gameMock.shoot).not.toHaveBeenCalled()
        })
    })

    describe('bubble preview drawing', () => {
        it('draws current and next previews when colors are set', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { drawBubbleOnCanvas } = await import('./drawing')
            result = await initBubbleShooterGameFramework()
            const callbacksArg = vi.mocked(BubbleShooterGame).mock
                .calls[0][1] as any
            vi.mocked(drawBubbleOnCanvas).mockClear()
            callbacksArg.onStateChange({
                bubblesRemaining: 5,
                currentBubble: { x: 300, y: 700, color: 0xff0000 },
                nextBubble: { color: 0x00ff00 },
            })
            expect(drawBubbleOnCanvas).toHaveBeenCalledTimes(2)
        })

        it('does not redraw previews when colors are unchanged', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { drawBubbleOnCanvas } = await import('./drawing')
            result = await initBubbleShooterGameFramework()
            const callbacksArg = vi.mocked(BubbleShooterGame).mock
                .calls[0][1] as any
            callbacksArg.onStateChange({
                bubblesRemaining: 5,
                currentBubble: { x: 300, y: 700, color: 0xff0000 },
                nextBubble: { color: 0x00ff00 },
            })
            vi.mocked(drawBubbleOnCanvas).mockClear()
            callbacksArg.onStateChange({
                bubblesRemaining: 4,
                currentBubble: { x: 300, y: 700, color: 0xff0000 },
                nextBubble: { color: 0x00ff00 },
            })
            expect(drawBubbleOnCanvas).not.toHaveBeenCalled()
        })

        it('skips previews when colors are undefined', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { drawBubbleOnCanvas } = await import('./drawing')
            result = await initBubbleShooterGameFramework()
            const callbacksArg = vi.mocked(BubbleShooterGame).mock
                .calls[0][1] as any
            vi.mocked(drawBubbleOnCanvas).mockClear()
            callbacksArg.onStateChange({
                bubblesRemaining: 0,
                currentBubble: null,
                nextBubble: null,
            })
            expect(drawBubbleOnCanvas).not.toHaveBeenCalled()
        })

        it('skips previews when the canvas context is unavailable', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { drawBubbleOnCanvas } = await import('./drawing')
            const currentCanvas = document.getElementById(
                'current-bubble'
            ) as HTMLCanvasElement
            const nextCanvas = document.getElementById(
                'next-bubble'
            ) as HTMLCanvasElement
            Object.defineProperty(currentCanvas, 'getContext', {
                value: vi.fn(() => null),
                writable: true,
            })
            Object.defineProperty(nextCanvas, 'getContext', {
                value: vi.fn(() => null),
                writable: true,
            })
            result = await initBubbleShooterGameFramework()
            const callbacksArg = vi.mocked(BubbleShooterGame).mock
                .calls[0][1] as any
            vi.mocked(drawBubbleOnCanvas).mockClear()
            callbacksArg.onStateChange({
                bubblesRemaining: 5,
                currentBubble: { x: 300, y: 700, color: 0xff0000 },
                nextBubble: { color: 0x00ff00 },
            })
            expect(drawBubbleOnCanvas).not.toHaveBeenCalled()
        })

        it('clears previews when colors transition from a color to null', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { drawBubbleOnCanvas } = await import('./drawing')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const callbacksArg = vi.mocked(BubbleShooterGame).mock
                .calls[0][1] as any
            const baseState = gameMock.getState()
            callbacksArg.onStateChange({
                ...baseState,
                currentBubble: { x: 300, y: 700, color: 0xff0000 },
                nextBubble: { color: 0x00ff00 },
            })
            vi.mocked(drawBubbleOnCanvas).mockClear()
            currentBubbleCtx.fillRect.mockClear()
            currentBubbleCtx.clearRect.mockClear()
            nextBubbleCtx.fillRect.mockClear()
            nextBubbleCtx.clearRect.mockClear()
            callbacksArg.onStateChange({
                ...baseState,
                currentBubble: null,
                nextBubble: null,
            })
            expect(currentBubbleCtx.clearRect).toHaveBeenCalledTimes(1)
            expect(nextBubbleCtx.clearRect).toHaveBeenCalledTimes(1)
            expect(currentBubbleCtx.fillRect).not.toHaveBeenCalled()
            expect(nextBubbleCtx.fillRect).not.toHaveBeenCalled()
            expect(drawBubbleOnCanvas).not.toHaveBeenCalled()
        })
    })

    describe('cleanup', () => {
        it('removes canvas, keyboard and unload listeners', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererInstance = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            expect(canvasListenerCount(rendererInstance, 'pointerdown')).toBe(1)
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isGameOver: false,
                isPaused: false,
            } as any)

            result!.cleanup()
            result = undefined
            expect(canvasListenerCount(rendererInstance, 'pointerdown')).toBe(0)
            expect(canvasListenerCount(rendererInstance, 'pointermove')).toBe(0)
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'p', bubbles: true })
            )
            expect(gameMock.pause).not.toHaveBeenCalled()
            const event = new Event('beforeunload', { cancelable: true })
            const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
            window.dispatchEvent(event)
            expect(preventDefaultSpy).not.toHaveBeenCalled()
        })

        it('runs every cleanup step even when renderer cleanup throws', async () => {
            const { BubbleShooterGame } =
                await import('@cetus/games/bubble-shooter/BubbleShooterGame')
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            result = await initBubbleShooterGameFramework()
            const handle = result!
            const gameMock = vi.mocked(BubbleShooterGame).mock.results[0].value
            const rendererInstance = vi.mocked(BubbleShooterRenderer).mock
                .results[0].value
            rendererInstance.cleanup.mockImplementationOnce(() => {
                throw new Error('renderer cleanup failed')
            })
            const endHandler = vi
                .mocked(gameMock.on)
                .mock.calls.find((call: unknown[]) => call[0] === 'end')?.[1]
            vi.mocked(gameMock.getState).mockReturnValue({
                ...gameMock.getState(),
                isActive: true,
                isPaused: false,
                isGameOver: false,
            } as any)

            expect(() => handle.cleanup()).toThrow('renderer cleanup failed')
            result = undefined
            expect(rendererInstance.cleanup).toHaveBeenCalledTimes(1)
            expect(gameMock.destroy).toHaveBeenCalledTimes(1)
            expect(gameMock.off).toHaveBeenCalledWith('end', endHandler)
            expect(canvasListenerCount(rendererInstance, 'pointerdown')).toBe(0)
            expect(canvasListenerCount(rendererInstance, 'pointermove')).toBe(0)
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'p', bubbles: true })
            )
            expect(gameMock.pause).not.toHaveBeenCalled()

            // A second cleanup is an idempotent no-op.
            expect(() => handle.cleanup()).not.toThrow()
            expect(rendererInstance.cleanup).toHaveBeenCalledTimes(1)
            expect(gameMock.destroy).toHaveBeenCalledTimes(1)
        })

        it('handles a renderer with no canvas', async () => {
            const { BubbleShooterRenderer } =
                await import('./BubbleShooterRenderer')
            vi.mocked(BubbleShooterRenderer).mockImplementationOnce(
                function () {
                    return {
                        initialize: vi.fn().mockResolvedValue(undefined),
                        render: vi.fn(),
                        cleanup: vi.fn(),
                        getApp: vi.fn(() => null),
                    } as any
                }
            )
            const res = await initBubbleShooterGameFramework()
            expect(res).toBeDefined()
            expect(() => res!.cleanup()).not.toThrow()
            res!.cleanup()
        })
    })
})
