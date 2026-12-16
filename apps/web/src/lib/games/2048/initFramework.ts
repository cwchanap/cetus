// 2048 game initialization using BaseGame framework (HPA-1291)
import { Game2048, DEFAULT_GAME2048_CONFIG } from '@cetus/games/2048/Game2048'
import {
    Game2048Renderer,
    createGame2048RendererConfig,
} from './Game2048Renderer'
import type {
    Game2048Config,
    Game2048Stats,
    Game2048State,
} from '@cetus/games/2048/frameworkTypes'
import { type Direction } from '@cetus/games/2048/types'
import type {
    BaseGameCallbacks,
    BaseGameState,
    BaseGameStats,
} from '@cetus/games/core/types'
import {
    DOMElementNotFoundError,
    InvalidConfigError,
    handleGameError,
} from '@cetus/games/core/errors'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'
import { select2048Decision, type Game2048Decision } from './decision'

export interface Game2048InitResult {
    game: Game2048
    renderer: Game2048Renderer
    cleanup: () => void
    /** Cancel in-flight motion and reset to an idle board (no autostart). */
    reset: () => void
    restart: () => void
    getState: () => ReturnType<Game2048['getState']>
    endGame: () => Promise<void>
    undo: () => boolean
    /** Live decision selector result (unacknowledged win, recoverable stuck, none). */
    getDecision: () => Game2048Decision
    /** Acknowledge this run's win; returns the recomputed live decision. */
    acknowledgeWin: () => Game2048Decision
    /** Guarded resume + undo once for a stuck decision; rechecks and finishes if irrecoverable. */
    undoFromDecision: () => Game2048Decision
    setSound: (enabled: boolean) => void
    setReducedMotion: (enabled: boolean) => void
}

export async function init2048GameFramework(
    customConfig?: Partial<Game2048Config>,
    customCallbacks?: BaseGameCallbacks
): Promise<Game2048InitResult | undefined> {
    const container = document.getElementById('game-2048-container')
    if (!container) {
        handleGameError(
            new DOMElementNotFoundError('game-2048-container'),
            'Game2048'
        )
        return undefined
    }

    const config: Game2048Config = {
        ...DEFAULT_GAME2048_CONFIG,
        ...customConfig,
        submitScore: customConfig?.submitScore ?? submitScore,
    }
    if (config.pausable === false) {
        throw new InvalidConfigError(
            'Game2048 requires pausable: true for the win/lockout decision flow'
        )
    }
    const rendererConfig = createGame2048RendererConfig(
        config,
        '#game-2048-container'
    )
    const renderer = new Game2048Renderer(rendererConfig)

    let game: Game2048 | undefined
    let removeForwarder: (() => void) | undefined
    let cleanupKeyboardControls: (() => void) | undefined
    let cleanupPointerControls: (() => void) | undefined
    let cleanupUnloadWarning: (() => void) | undefined
    let audio: AudioContext | undefined
    let cleaned = false
    // Animation queue state lives before cleanup so teardown can invalidate
    // the generation and clear a queued direction even mid-animation.
    let isAnimating = false
    let pendingDirection: Direction | null = null
    let generation = 0
    const resetMotion = () => {
        generation++
        renderer.cancelAnimations()
        isAnimating = false
        pendingDirection = null
    }

    const cleanup = (): void => {
        if (cleaned) {
            return
        }
        cleaned = true
        // Every step runs even if an earlier one throws, so one failed
        // disposal cannot leak the remaining listeners, game or audio.
        let firstError: unknown
        const runStep = (step?: () => void): void => {
            if (!step) {
                return
            }
            try {
                step()
            } catch (error) {
                firstError ??= error
            }
        }
        runStep(resetMotion)
        runStep(cleanupKeyboardControls)
        runStep(cleanupPointerControls)
        runStep(cleanupUnloadWarning)
        runStep(removeForwarder)
        runStep(() => {
            const app = renderer.getApp()
            if (app?.canvas?.parentNode) {
                app.canvas.parentNode.removeChild(app.canvas)
            }
        })
        runStep(() => renderer.cleanup())
        runStep(() => game?.destroy())
        runStep(() => {
            const current = audio
            audio = undefined
            void current?.close()
        })
        if (firstError !== undefined) {
            throw firstError
        }
    }

    try {
        await renderer.initialize()

        const app = renderer.getApp()
        if (app) {
            app.canvas.style.display = 'block'
            app.canvas.style.width = '100%'
            app.canvas.style.height = 'auto'
            app.canvas.tabIndex = 0
            app.canvas.setAttribute('role', 'application')
            app.canvas.setAttribute(
                'aria-label',
                '2048 board, 4 by 4. Arrow keys or swipe to slide all tiles.'
            )
        }

        const mergeFeedback = document.getElementById('merge-feedback')
        const boardWarning = document.getElementById('board-warning')
        const gameStatus = document.getElementById('game-status')
        const setStatus = (message: string): void => {
            if (gameStatus) {
                gameStatus.textContent = message
            }
        }

        let sound = true
        let reducedMotion = false
        const blip = (): void => {
            if (!sound) {
                return
            }
            try {
                audio ??= new AudioContext()
                void audio.resume().catch(() => {})
                const oscillator = audio.createOscillator(),
                    gain = audio.createGain()
                oscillator.type = 'triangle'
                oscillator.frequency.value = 420
                gain.gain.setValueAtTime(0.035, audio.currentTime)
                gain.gain.exponentialRampToValueAtTime(
                    0.0001,
                    audio.currentTime + 0.12
                )
                oscillator.connect(gain)
                gain.connect(audio.destination)
                oscillator.start()
                oscillator.stop(audio.currentTime + 0.12)
            } catch {
                /* Audio may be unavailable. */
            }
        }

        // Decision state lives only in this web host; the shared game state
        // is untouched. Acknowledgment is the run ID whose win was accepted.
        let acknowledgedRunId: number | null = null
        let decisionGuard = false
        let finishing = false
        let previousScore = 0
        let previousMax = 0
        let previousUndosUsed = 0

        const readDecision = (): Game2048Decision => {
            if (!game) {
                return null
            }
            return select2048Decision(
                game.getState(),
                game.canUndo(),
                acknowledgedRunId === game.getRunId()
            )
        }
        const ensureDecisionPaused = (): void => {
            if (!game || decisionGuard) {
                return
            }
            const state = game.getState()
            if (!state.isActive || state.isGameOver || state.isPaused) {
                return
            }
            if (!readDecision()) {
                return
            }
            // Synchronous pause inside the state-change callback: move()
            // checks its no-undo auto-end only after the callback returns.
            decisionGuard = true
            try {
                game.pause()
            } finally {
                decisionGuard = false
            }
        }

        const enhancedCallbacks: BaseGameCallbacks = {
            ...customCallbacks,
            onStateChange: (state: BaseGameState) => {
                const s = state as Game2048State
                if (!isAnimating && game) {
                    renderer.render(game.getState())
                }
                const gain = s.score - previousScore
                if (gain > 0) {
                    if (mergeFeedback) {
                        mergeFeedback.textContent = `+${gain}`
                        mergeFeedback
                            .getAnimations()
                            .forEach(animation => animation.cancel())
                        mergeFeedback.animate(
                            reducedMotion
                                ? [{ opacity: 1 }, { opacity: 1 }]
                                : [
                                      {
                                          opacity: 1,
                                          transform: 'translate(-50%,0)',
                                      },
                                      {
                                          opacity: 0,
                                          transform: 'translate(-50%,-50px)',
                                      },
                                  ],
                            { duration: 900 }
                        )
                    }
                    blip()
                }
                if (boardWarning) {
                    const free = s.board.flat().filter(value => !value).length
                    const directions = game?.legalDirections() ?? []
                    const arrow: Record<Direction, string> = {
                        left: '◂',
                        right: '▸',
                        up: '▴',
                        down: '▾',
                    }
                    const oneWay = s.isActive && directions.length === 1
                    boardWarning.textContent = !s.isActive
                        ? ''
                        : oneWay
                          ? `One way out ${arrow[directions[0]]}`
                          : free <= 2
                            ? `${free} cell${free === 1 ? '' : 's'} free`
                            : ''
                    boardWarning.classList.toggle('urgent', oneWay)
                }
                if (s.maxTile >= 64 && s.maxTile > previousMax) {
                    setStatus(
                        `New highest tile: ${s.maxTile}. Score ${s.score}.`
                    )
                }
                if (s.undosUsed > previousUndosUsed) {
                    setStatus(
                        `Move undone. ${s.undosLeft} undo${s.undosLeft === 1 ? '' : 's'} left.`
                    )
                }
                previousUndosUsed = s.undosUsed
                previousScore = s.score
                previousMax = s.maxTile
                ensureDecisionPaused()
                customCallbacks?.onStateChange?.(state)
            },
            onScoreUpdate: (score: number) => {
                customCallbacks?.onScoreUpdate?.(score)
            },
            onStart: () => {
                resetMotion()
                previousScore = 0
                previousMax = 0
                previousUndosUsed = 0
                finishing = false
                if (mergeFeedback) {
                    mergeFeedback.textContent = ''
                }
                setStatus('Dive started. Use arrow keys or swipe to slide.')
                customCallbacks?.onStart?.()
            },
            onPause: () => {
                customCallbacks?.onPause?.()
            },
            onResume: () => {
                customCallbacks?.onResume?.()
            },
            onEnd: (finalScore: number, stats: BaseGameStats) => {
                const s = stats as Game2048Stats
                setStatus(
                    `Dive over. Score ${finalScore}, highest tile ${s.maxTile}.`
                )
                customCallbacks?.onEnd?.(finalScore, stats)
            },
        }

        const createdGame = new Game2048(config, enhancedCallbacks)
        game = createdGame

        // Event-driven move handler with animation orchestration
        const handleMove = async (direction: Direction): Promise<void> => {
            if (cleaned) {
                return
            }
            const state = createdGame.getState()
            if (!state.isActive || state.isPaused || state.isGameOver) {
                return
            }
            if (isAnimating) {
                pendingDirection = direction
                return
            }
            isAnimating = true
            const moveGeneration = generation
            try {
                const result = createdGame.move(direction)
                if (result.moved) {
                    if (result.animations.length > 0) {
                        await renderer.playAnimations(
                            result.animations,
                            createdGame.getState(),
                            state
                        )
                    } else {
                        renderer.render(createdGame.getState())
                    }
                }
            } catch (err) {
                console.error('handleMove error', err)
            } finally {
                if (!cleaned && moveGeneration === generation) {
                    isAnimating = false
                    const nextDirection = pendingDirection
                    pendingDirection = null
                    const currentState = createdGame.getState()
                    if (
                        nextDirection &&
                        currentState.gameStarted &&
                        !currentState.isPaused &&
                        !currentState.isGameOver
                    ) {
                        void handleMove(nextDirection)
                    }
                }
            }
        }

        const undo = (): boolean => {
            if (!createdGame.canUndo() || createdGame.getState().isPaused) {
                return false
            }
            if (isAnimating) {
                resetMotion()
            }
            return createdGame.undo()
        }

        const endGame = (): Promise<void> => {
            if (finishing || !createdGame.getState().isActive) {
                return Promise.resolve()
            }
            finishing = true
            return createdGame.end().catch(error => {
                finishing = false
                throw error
            })
        }

        const getDecision = (): Game2048Decision => readDecision()

        const acknowledgeWin = (): Game2048Decision => {
            if (readDecision() !== 'win') {
                return readDecision()
            }
            acknowledgedRunId = createdGame.getRunId()
            ensureDecisionPaused()
            return readDecision()
        }

        const undoFromDecision = (): Game2048Decision => {
            const current = readDecision()
            if (current !== 'stuck') {
                return current
            }
            if (decisionGuard) {
                return current
            }
            decisionGuard = true
            try {
                // Undo rejects paused input: resume and undo once under a
                // single guard so the intermediate resume notification never
                // reopens the decision.
                createdGame.resume()
                undo()
            } finally {
                decisionGuard = false
            }
            const decision = readDecision()
            if (decision) {
                ensureDecisionPaused()
                return decision
            }
            const state = createdGame.getState()
            if (
                state.isActive &&
                !state.isGameOver &&
                state.stuck &&
                !createdGame.canUndo()
            ) {
                void endGame().catch(error => {
                    console.error('Game2048 end failed', error)
                })
                return null
            }
            return null
        }

        // One shared 'end' listener forwards structured results to the global
        // toasts (the AppNotifications bridge).
        removeForwarder = forwardBaseGameResults(createdGame)

        cleanupKeyboardControls = setupKeyboardControls(
            handleMove,
            createdGame,
            undo
        )
        cleanupPointerControls = setupPointerControls(
            container,
            handleMove,
            config.swipeThreshold
        )
        cleanupUnloadWarning = setupUnloadWarning(createdGame)

        // Initial render
        renderer.render(createdGame.getState())

        const reset = (): void => {
            resetMotion()
            if (mergeFeedback) {
                mergeFeedback.textContent = ''
            }
            createdGame.reset()
        }

        return {
            game: createdGame,
            renderer,
            cleanup,
            reset,
            restart: () => {
                reset()
                createdGame.start()
            },
            getState: () => createdGame.getState(),
            endGame,
            undo,
            getDecision,
            acknowledgeWin,
            undoFromDecision,
            setSound: (enabled: boolean) => {
                sound = enabled
            },
            setReducedMotion: (enabled: boolean) => {
                reducedMotion = enabled
                renderer.setReducedMotion(enabled)
                if (enabled) {
                    mergeFeedback
                        ?.getAnimations()
                        .forEach(animation => animation.cancel())
                    renderer.render(createdGame.getState())
                }
            },
        }
    } catch (error) {
        try {
            cleanup()
        } catch {
            // Preserve the original initialization failure.
        }
        throw error
    }
}

function setupKeyboardControls(
    handleMove: (direction: Direction) => void,
    game: Game2048,
    undo: () => boolean
): () => void {
    const directionMap: Record<string, Direction> = {
        ArrowLeft: 'left',
        a: 'left',
        A: 'left',
        ArrowRight: 'right',
        d: 'right',
        D: 'right',
        ArrowUp: 'up',
        w: 'up',
        W: 'up',
        ArrowDown: 'down',
        s: 'down',
        S: 'down',
    }

    const keydownHandler = (e: KeyboardEvent) => {
        if (isGameKeyBlocked(e)) {
            return
        }
        if ((e.key === 'p' || e.key === 'P') && !e.repeat) {
            const state = game.getState()
            if (!state.isActive || state.isPaused || state.isGameOver) {
                return
            }
            e.preventDefault()
            game.pause()
            return
        }
        if (e.key.toLowerCase() === 'u') {
            e.preventDefault()
            undo()
            return
        }
        const direction = directionMap[e.key]
        if (direction) {
            e.preventDefault()
            void handleMove(direction)
        }
    }

    document.addEventListener('keydown', keydownHandler)
    return () => {
        document.removeEventListener('keydown', keydownHandler)
    }
}

function setupPointerControls(
    container: HTMLElement,
    handleMove: (direction: Direction) => void,
    swipeThreshold: number
): () => void {
    let gesture: { id: number; x: number; y: number } | null = null
    const pointerDown = (event: PointerEvent) => {
        if (event.button !== 0 || event.isPrimary === false || gesture) {
            return
        }
        gesture = { id: event.pointerId, x: event.clientX, y: event.clientY }
        container.setPointerCapture?.(event.pointerId)
        container.querySelector('canvas')?.focus({ preventScroll: true })
        event.preventDefault()
    }
    const pointerUp = (event: PointerEvent) => {
        if (!gesture || gesture.id !== event.pointerId) {
            return
        }
        const deltaX = event.clientX - gesture.x
        const deltaY = event.clientY - gesture.y
        gesture = null
        if (container.hasPointerCapture?.(event.pointerId)) {
            container.releasePointerCapture(event.pointerId)
        }
        if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < swipeThreshold) {
            return
        }
        const direction: Direction =
            Math.abs(deltaX) > Math.abs(deltaY)
                ? deltaX > 0
                    ? 'right'
                    : 'left'
                : deltaY > 0
                  ? 'down'
                  : 'up'
        event.preventDefault()
        void handleMove(direction)
    }
    const pointerCancel = () => {
        gesture = null
    }
    container.addEventListener('pointerdown', pointerDown)
    container.addEventListener('pointerup', pointerUp)
    container.addEventListener('pointercancel', pointerCancel)
    container.addEventListener('lostpointercapture', pointerCancel)
    return () => {
        container.removeEventListener('pointerdown', pointerDown)
        container.removeEventListener('pointerup', pointerUp)
        container.removeEventListener('pointercancel', pointerCancel)
        container.removeEventListener('lostpointercapture', pointerCancel)
    }
}

function setupUnloadWarning(game: Game2048): () => void {
    const beforeUnloadHandler = (e: BeforeUnloadEvent) => {
        const state = game.getState()
        if (state.gameStarted && !state.isGameOver) {
            e.preventDefault()
            const message =
                'You have a game in progress. Are you sure you want to leave?'
            e.returnValue = message
            return message
        }
    }

    window.addEventListener('beforeunload', beforeUnloadHandler)
    return () => {
        window.removeEventListener('beforeunload', beforeUnloadHandler)
    }
}
