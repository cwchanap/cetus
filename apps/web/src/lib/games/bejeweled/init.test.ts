import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initBejeweledGame } from './init'

const { findLegalSwapMock } = vi.hoisted(() => ({
    findLegalSwapMock: vi.fn(),
}))

// Mock score service
vi.mock('@/lib/services/scoreService', () => ({
    submitScore: vi
        .fn()
        .mockResolvedValue({ success: true, newAchievements: [] }),
    saveGameScore: vi.fn().mockResolvedValue({ success: true }),
}))

vi.mock('@cetus/games/bejeweled/utils', async importOriginal => {
    const actual =
        await importOriginal<typeof import('@cetus/games/bejeweled/utils')>()
    return { ...actual, findLegalSwap: findLegalSwapMock }
})

let mockState: Record<string, unknown>

function resetMockState() {
    mockState = {
        score: 0,
        timeRemaining: 60,
        isActive: true,
        isPaused: false,
        isGameOver: false,
        gameStarted: true,
        grid: [],
        selected: null,
        combo: 0,
        movesMade: 0,
        isAnimating: false,
    }
}

// Mock BejeweledGame
vi.mock('@cetus/games/bejeweled/game', () => ({
    BejeweledGame: vi.fn().mockImplementation(function () {
        return {
            start: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            end: vi.fn().mockResolvedValue(undefined),
            reset: vi.fn(),
            getState: vi.fn(() => ({ ...mockState })),
            getGameStats: vi.fn(() => ({ maxCombo: 0 })),
            destroy: vi.fn(),
            on: vi.fn(),
            off: vi.fn(),
            setAnimator: vi.fn(),
            clickCell: vi.fn(),
        }
    }),
}))

// Mock BejeweledRenderer
vi.mock('./renderer', () => ({
    BejeweledRenderer: vi.fn().mockImplementation(function () {
        return {
            initialize: vi.fn().mockResolvedValue(undefined),
            render: vi.fn(),
            cleanup: vi.fn(),
            cancelAnimations: vi.fn(),
            setPaused: vi.fn(),
            setCellClickCallback: vi.fn(),
            setPreferences: vi.fn(),
            showHint: vi.fn(),
            moveCursor: vi.fn(),
            selectCursor: vi.fn(),
        }
    }),
}))

function setupDOM() {
    document.body.innerHTML = `
        <div id="bejeweled-container"></div>
        <p id="board-notice" role="status">Drag a gem onto its neighbour</p>
        <span id="score">decoy-score</span>
        <span id="time-remaining">decoy-time</span>
        <span id="moves">decoy-moves</span>
        <span id="max-combo">decoy-combo</span>
        <div id="game-over-overlay" class="hidden"></div>
        <span id="final-score">decoy-final</span>
        <button id="start-btn" style="display:inline-flex">decoy-start</button>
        <button id="end-btn" style="display:none">decoy-end</button>
        <button id="play-again-btn">decoy-play-again</button>
        <button id="hint-btn" disabled>decoy-hint</button>
        <button id="pause-btn" disabled>decoy-pause</button>
        <button id="reset-btn">decoy-reset</button>
    `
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

describe('initBejeweledGame', () => {
    let cleanup: (() => void) | undefined

    beforeEach(() => {
        setupDOM()
        resetMockState()
        vi.clearAllMocks()
        findLegalSwapMock.mockReturnValue(null)
        cleanup = undefined
    })

    afterEach(() => {
        if (cleanup) {
            try {
                cleanup()
            } catch {
                // ignore
            }
        }
        document.body.innerHTML = ''
        vi.unstubAllGlobals()
    })

    describe('initialization', () => {
        it('returns a handle with game, renderer, cleanup, hint, preferences, sound and endGame', async () => {
            const result = await initBejeweledGame()
            cleanup = result.cleanup

            expect(result.game).toBeDefined()
            expect(result.renderer).toBeDefined()
            expect(typeof result.cleanup).toBe('function')
            expect(typeof result.hint).toBe('function')
            expect(typeof result.setPreferences).toBe('function')
            expect(typeof result.setSound).toBe('function')
            expect(typeof result.endGame).toBe('function')
        })

        it('initializes the renderer, wires the animator and click callback', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const result = await initBejeweledGame()
            cleanup = result.cleanup

            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            expect(rendererInstance.initialize).toHaveBeenCalled()
            expect(gameInstance.setAnimator).toHaveBeenCalledWith(
                rendererInstance
            )
            expect(rendererInstance.setCellClickCallback).toHaveBeenCalled()
            const capturedCallback = vi.mocked(
                rendererInstance.setCellClickCallback
            ).mock.calls[0]?.[0]
            capturedCallback!(1, 2)
            expect(gameInstance.clickCell).toHaveBeenCalledWith(1, 2)
            expect(rendererInstance.render).toHaveBeenCalled()
        })

        it('accepts custom config overrides', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const result = await initBejeweledGame({ duration: 30 })
            cleanup = result.cleanup

            expect(vi.mocked(BejeweledGame)).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({ duration: 30 }),
                expect.any(Object)
            )
        })

        it('endGame ends the game through the handle', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            await result.endGame()
            expect(gameInstance.end).toHaveBeenCalledTimes(1)
        })
    })

    describe('partial initialization cleanup', () => {
        it('disposes renderer, game, forwarder and keyboard listener when the initial render fails; retry leaves one renderer and one listener', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')

            const createRenderer = (
                canvas: HTMLCanvasElement,
                failRender: boolean
            ) => {
                const moveCursor = vi.fn()
                const cleanupFn = vi.fn(() => {
                    canvas.remove()
                })
                vi.mocked(BejeweledRenderer).mockImplementationOnce(
                    function () {
                        return {
                            initialize: vi.fn(async () => {
                                document
                                    .getElementById('bejeweled-container')!
                                    .appendChild(canvas)
                            }),
                            render: vi.fn(() => {
                                if (failRender) {
                                    throw new Error('render failed')
                                }
                            }),
                            cleanup: cleanupFn,
                            cancelAnimations: vi.fn(),
                            setPaused: vi.fn(),
                            setCellClickCallback: vi.fn(),
                            setPreferences: vi.fn(),
                            showHint: vi.fn(),
                            moveCursor,
                            selectCursor: vi.fn(),
                        }
                    }
                )
                return { moveCursor, cleanup: cleanupFn }
            }

            const firstCanvas = document.createElement('canvas')
            const first = createRenderer(firstCanvas, true)
            await expect(initBejeweledGame()).rejects.toThrow('render failed')

            const firstGame = vi.mocked(BejeweledGame).mock.results[0].value
            expect(first.cleanup).toHaveBeenCalledTimes(1)
            expect(firstCanvas.isConnected).toBe(false)
            expect(firstGame.destroy).toHaveBeenCalledTimes(1)
            const endHandler = vi
                .mocked(firstGame.on)
                .mock.calls.find((call: unknown[]) => call[0] === 'end')?.[1]
            expect(endHandler).toBeDefined()
            expect(firstGame.off).toHaveBeenCalledWith('end', endHandler)
            keydown({ key: 'ArrowUp' })
            expect(first.moveCursor).not.toHaveBeenCalled()

            const secondCanvas = document.createElement('canvas')
            const second = createRenderer(secondCanvas, false)
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            expect(vi.mocked(BejeweledRenderer)).toHaveBeenCalledTimes(2)
            expect(
                document.querySelectorAll('#bejeweled-container canvas')
            ).toHaveLength(1)
            keydown({ key: 'ArrowUp' })
            expect(first.moveCursor).not.toHaveBeenCalled()
            expect(second.moveCursor).toHaveBeenCalledTimes(1)
        })

        it('cleans up a renderer whose initialize fails before any canvas attaches', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const cleanupFn = vi.fn()
            vi.mocked(BejeweledRenderer).mockImplementationOnce(function () {
                return {
                    initialize: vi
                        .fn()
                        .mockRejectedValue(new Error('init failed')),
                    cleanup: cleanupFn,
                }
            })
            await expect(initBejeweledGame()).rejects.toThrow('init failed')
            expect(cleanupFn).toHaveBeenCalledTimes(1)
            keydown({ key: 'ArrowUp' })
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
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const { BejeweledRenderer } = await import('./renderer')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            rendererInstance.cleanup.mockImplementationOnce(() => {
                throw new Error('renderer cleanup failed')
            })
            const callbacksArg = vi.mocked(BejeweledGame).mock
                .calls[0][2] as any
            callbacksArg.onScoreUpdate(10)

            expect(() => result.cleanup()).toThrow('renderer cleanup failed')
            cleanup = undefined
            expect(rendererInstance.cleanup).toHaveBeenCalledTimes(1)
            expect(gameInstance.destroy).toHaveBeenCalledTimes(1)
            const endHandler = vi
                .mocked(gameInstance.on)
                .mock.calls.find((call: unknown[]) => call[0] === 'end')?.[1]
            expect(endHandler).toBeDefined()
            expect(gameInstance.off).toHaveBeenCalledWith('end', endHandler)
            expect(audioClose).toHaveBeenCalledTimes(1)
            const upCursor = rendererInstance.moveCursor
            vi.mocked(upCursor).mockClear()
            keydown({ key: 'ArrowUp' })
            expect(upCursor).not.toHaveBeenCalled()

            // A second cleanup is an idempotent no-op.
            expect(() => result.cleanup()).not.toThrow()
            expect(rendererInstance.cleanup).toHaveBeenCalledTimes(1)
            expect(gameInstance.destroy).toHaveBeenCalledTimes(1)
        })
    })

    describe('board announcements and callbacks (no shell chrome writes)', () => {
        it('forwards callbacks without touching legacy chrome ids', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const onScoreUpdate = vi.fn()
            const onTimeUpdate = vi.fn()
            const onStart = vi.fn()
            const onEnd = vi.fn()
            const onStateChange = vi.fn()
            const result = await initBejeweledGame(undefined, {
                onScoreUpdate,
                onTimeUpdate,
                onStart,
                onEnd,
                onStateChange,
            })
            cleanup = result.cleanup
            const callbacksArg = vi.mocked(BejeweledGame).mock
                .calls[0][2] as any

            callbacksArg.onScoreUpdate(150)
            callbacksArg.onTimeUpdate(45)
            callbacksArg.onStart()
            callbacksArg.onEnd(250, { movesMade: 4 })
            callbacksArg.onStateChange({ isAnimating: true })

            expect(onScoreUpdate).toHaveBeenCalledWith(150)
            expect(onTimeUpdate).toHaveBeenCalledWith(45)
            expect(onStart).toHaveBeenCalled()
            expect(onEnd).toHaveBeenCalledWith(250, { movesMade: 4 })
            expect(onStateChange).toHaveBeenCalledWith({ isAnimating: true })
            expect(document.getElementById('score')!.textContent).toBe(
                'decoy-score'
            )
            expect(document.getElementById('time-remaining')!.textContent).toBe(
                'decoy-time'
            )
            expect(
                (document.getElementById('start-btn') as HTMLButtonElement)
                    .style.display
            ).toBe('inline-flex')
            expect(
                (document.getElementById('end-btn') as HTMLButtonElement).style
                    .display
            ).toBe('none')
            expect(
                document.getElementById('game-over-overlay')!.classList
            ).toContain('hidden')
            expect(document.getElementById('final-score')!.textContent).toBe(
                'decoy-final'
            )
            expect(document.getElementById('board-notice')!.textContent).toBe(
                'Chain in motion'
            )
        })

        it('onStateChange renders and restores the idle board notice', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const { BejeweledRenderer } = await import('./renderer')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            const callbacksArg = vi.mocked(BejeweledGame).mock
                .calls[0][2] as any
            vi.mocked(rendererInstance.render).mockClear()

            callbacksArg.onStateChange({ isAnimating: false })
            expect(rendererInstance.render).toHaveBeenCalled()
            expect(document.getElementById('board-notice')!.textContent).toBe(
                'Drag a gem onto its neighbour'
            )
        })

        it('callbacks never throw with missing optional DOM elements', async () => {
            document.body.innerHTML = '<div id="bejeweled-container"></div>'
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const result = await initBejeweledGame(undefined, {})
            cleanup = result.cleanup
            const callbacksArg = vi.mocked(BejeweledGame).mock
                .calls[0][2] as any
            expect(() => callbacksArg.onScoreUpdate(10)).not.toThrow()
            expect(() => callbacksArg.onTimeUpdate(30)).not.toThrow()
            expect(() => callbacksArg.onStart()).not.toThrow()
            expect(() => callbacksArg.onEnd(0, {})).not.toThrow()
            expect(() => callbacksArg.onStateChange({})).not.toThrow()
            expect(() => result.hint()).not.toThrow()
        })
    })

    describe('legacy ID-bound listeners are gone', () => {
        it('decoy shell buttons are inert', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            ;(document.getElementById('start-btn') as HTMLButtonElement).click()
            ;(document.getElementById('end-btn') as HTMLButtonElement).click()
            ;(
                document.getElementById('play-again-btn') as HTMLButtonElement
            ).click()
            expect(gameInstance.start).not.toHaveBeenCalled()
            expect(gameInstance.end).not.toHaveBeenCalled()
            expect(gameInstance.reset).not.toHaveBeenCalled()
        })
    })

    describe('hint handle', () => {
        it('clears a pending selection and shows the legal swap', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const { BejeweledRenderer } = await import('./renderer')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            mockState = {
                ...mockState,
                selected: { row: 2, col: 3 },
            }
            findLegalSwapMock.mockReturnValue([
                { row: 0, col: 1 },
                { row: 0, col: 2 },
            ])
            result.hint()
            expect(gameInstance.clickCell).toHaveBeenCalledWith(2, 3)
            expect(rendererInstance.showHint).toHaveBeenCalledWith([
                { row: 0, col: 1 },
                { row: 0, col: 2 },
            ])
            expect(
                document.getElementById('board-notice')!.textContent
            ).toContain('Swap row 1, column 2 with row 1, column 3')
        })

        it('uses the configured minimum match length for the hint search', async () => {
            const result = await initBejeweledGame({ minMatch: 4 })
            cleanup = result.cleanup
            result.hint()
            expect(findLegalSwapMock).toHaveBeenCalledWith(mockState.grid, 4)
        })

        it('warns when no legal swap exists', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            mockState = { ...mockState, selected: null }
            findLegalSwapMock.mockReturnValue(null)
            result.hint()
            expect(rendererInstance.showHint).toHaveBeenCalledWith([])
            expect(
                document.getElementById('board-notice')!.textContent
            ).toContain('No legal swaps')
        })

        it('does nothing while paused, animating or inactive', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            for (const state of [
                { ...mockState, isPaused: true },
                { ...mockState, isAnimating: true },
                { ...mockState, isActive: false },
            ]) {
                mockState = state
                result.hint()
            }
            expect(rendererInstance.showHint).not.toHaveBeenCalled()
        })
    })

    describe('preferences and sound', () => {
        it('setPreferences delegates to the renderer', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            result.setPreferences('measured', true, true)
            expect(rendererInstance.setPreferences).toHaveBeenCalledWith(
                'measured',
                true,
                true
            )
        })

        it('sound gates score blips and closes audio on cleanup', async () => {
            const audioInstances: Array<{
                close: ReturnType<typeof vi.fn>
            }> = []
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
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const callbacksArg = vi.mocked(BejeweledGame).mock
                .calls[0][2] as any

            callbacksArg.onScoreUpdate(0)
            expect(AudioContextMock).not.toHaveBeenCalled()
            callbacksArg.onScoreUpdate(10)
            expect(AudioContextMock).toHaveBeenCalledTimes(1)

            result.setSound(false)
            callbacksArg.onScoreUpdate(20)
            result.setSound(true)
            callbacksArg.onScoreUpdate(30)
            // The context is created once and reused.
            expect(AudioContextMock).toHaveBeenCalledTimes(1)

            result.cleanup()
            cleanup = undefined
            expect(audioInstances[0].close).toHaveBeenCalled()
        })
    })

    describe('keyboard controls', () => {
        let result: Awaited<ReturnType<typeof initBejeweledGame>>

        beforeEach(async () => {
            result = await initBejeweledGame()
            cleanup = result.cleanup
        })

        it('P toggles pause and resume, ignoring auto-repeat and inactive runs', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            mockState = { ...mockState, isActive: true, isPaused: false }
            keydown({ key: 'p' })
            expect(gameInstance.pause).toHaveBeenCalledTimes(1)
            mockState = { ...mockState, isPaused: true }
            keydown({ key: 'P' })
            expect(gameInstance.resume).toHaveBeenCalledTimes(1)
            mockState = { ...mockState, isPaused: false }
            keydown({ key: 'p', repeat: true })
            expect(gameInstance.pause).toHaveBeenCalledTimes(1)
            mockState = { ...mockState, isActive: false }
            keydown({ key: 'p' })
            expect(gameInstance.pause).toHaveBeenCalledTimes(1)
        })

        it('H calls hint only while active and dormant behind dialogs', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            mockState = { ...mockState, isActive: true }
            findLegalSwapMock.mockReturnValue([
                { row: 0, col: 0 },
                { row: 0, col: 1 },
            ])
            keydown({ key: 'h' })
            expect(rendererInstance.showHint).toHaveBeenCalledTimes(1)

            const dialog = document.createElement('dialog')
            dialog.setAttribute('open', '')
            document.body.appendChild(dialog)
            keydown({ key: 'h' })
            keydown({ key: 'p' })
            expect(rendererInstance.showHint).toHaveBeenCalledTimes(1)
            dialog.remove()
        })

        it('arrow keys move the cursor and Enter / Space select it', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            keydown({ key: 'ArrowUp' })
            expect(rendererInstance.moveCursor).toHaveBeenCalledWith(-1, 0)
            keydown({ key: 'ArrowDown' })
            expect(rendererInstance.moveCursor).toHaveBeenCalledWith(1, 0)
            keydown({ key: 'ArrowLeft' })
            expect(rendererInstance.moveCursor).toHaveBeenCalledWith(0, -1)
            keydown({ key: 'ArrowRight' })
            expect(rendererInstance.moveCursor).toHaveBeenCalledWith(0, 1)
            keydown({ key: 'Enter' })
            keydown({ key: ' ', code: 'Space' })
            expect(rendererInstance.selectCursor).toHaveBeenCalledTimes(2)
        })

        it('publishes the cursor description to the polite board notice after an arrow key', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            const announcement =
                'Bejeweled board. Row 1, column 2, blue gem. Enter to select or swap.'
            vi.mocked(rendererInstance.moveCursor).mockReturnValueOnce(
                announcement
            )

            keydown({ key: 'ArrowRight' })

            expect(document.getElementById('board-notice')!.textContent).toBe(
                announcement
            )
        })

        it('ignores editable targets, buttons, anchors and handled keys', async () => {
            const { BejeweledRenderer } = await import('./renderer')
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value
            const input = document.createElement('input')
            document.body.appendChild(input)
            const anchor = document.createElement('a')
            anchor.href = '/x'
            document.body.appendChild(anchor)
            const button = document.getElementById(
                'hint-btn'
            ) as HTMLButtonElement
            keydown({ key: 'ArrowUp' }, input)
            keydown({ key: 'Enter' }, button)
            keydown({ key: 'h' }, anchor)
            const handled = new KeyboardEvent('keydown', {
                key: 'ArrowDown',
                bubbles: true,
                cancelable: true,
            })
            handled.preventDefault()
            document.dispatchEvent(handled)
            expect(rendererInstance.moveCursor).not.toHaveBeenCalled()
            expect(rendererInstance.selectCursor).not.toHaveBeenCalled()
            expect(rendererInstance.showHint).not.toHaveBeenCalled()
        })
    })

    describe('reward dispatch', () => {
        it('forwards structured-end achievements and challenges to window sinks', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const showAchievementAward = vi.fn()
            const showChallengeComplete = vi.fn()
            vi.stubGlobal('showAchievementAward', showAchievementAward)
            vi.stubGlobal('showChallengeComplete', showChallengeComplete)
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            const onCall = vi
                .mocked(gameInstance.on)
                .mock.calls.find((call: unknown[]) => call[0] === 'end')
            const handler = onCall![1] as (event: unknown) => void
            handler({
                data: {
                    score: 120,
                    stats: { movesMade: 6 },
                    newAchievements: [{ id: 'bejeweled_pro' }],
                    challengeUpdates: {
                        completedChallenges: [{ id: 'score_bejeweled_200' }],
                    },
                },
            })
            expect(showAchievementAward).toHaveBeenCalledWith([
                { id: 'bejeweled_pro' },
            ])
            expect(showChallengeComplete).toHaveBeenCalledWith({
                completedChallenges: [{ id: 'score_bejeweled_200' }],
            })
        })

        it('ignores bare timer ends and empty structured ends', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const showAchievementAward = vi.fn()
            vi.stubGlobal('showAchievementAward', showAchievementAward)
            const result = await initBejeweledGame()
            cleanup = result.cleanup
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            const onCall = vi
                .mocked(gameInstance.on)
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
                    stats: { movesMade: 0 },
                },
            })
            expect(showAchievementAward).not.toHaveBeenCalled()
        })
    })

    describe('cleanup', () => {
        it('cleans up renderer, game, keyboard listener and forwarder exactly once', async () => {
            const { BejeweledGame } =
                await import('@cetus/games/bejeweled/game')
            const { BejeweledRenderer } = await import('./renderer')
            const result = await initBejeweledGame()
            const gameInstance = vi.mocked(BejeweledGame).mock.results[0].value
            const rendererInstance =
                vi.mocked(BejeweledRenderer).mock.results[0].value

            result.cleanup()
            result.cleanup()
            expect(rendererInstance.cleanup).toHaveBeenCalledTimes(1)
            expect(gameInstance.destroy).toHaveBeenCalledTimes(1)
            expect(gameInstance.off).toHaveBeenCalled()
            rendererInstance.moveCursor.mockClear()
            keydown({ key: 'ArrowUp' })
            expect(rendererInstance.moveCursor).not.toHaveBeenCalled()
        })
    })
})
