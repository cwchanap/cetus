// Tetris game initialization using BaseGame framework
import {
    TetrisGame,
    DEFAULT_TETRIS_CONFIG,
    LINE_CLEAR_BASE_SCORE,
} from '@cetus/games/tetris/TetrisGame'
import { TetrisRenderer, createTetrisRendererConfig } from './TetrisRenderer'
import { drawNextPiece } from './drawing'
import type {
    TetrisConfig,
    TetrisState,
    Piece,
} from '@cetus/games/tetris/types'
import type { BaseGameCallbacks, BaseGameState } from '@cetus/games/core/types'
import {
    DOMElementNotFoundError,
    handleGameError,
} from '@cetus/games/core/errors'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'

export interface TetrisInitResult {
    game: TetrisGame
    renderer: TetrisRenderer
    cleanup: () => void
    restart: () => void
    getState: () => ReturnType<TetrisGame['getState']>
    endGame: () => Promise<void>
    setPreferences: (
        ghost: boolean,
        glyphs: boolean,
        reducedMotion?: boolean
    ) => void
    setSound: (enabled: boolean) => void
}

export async function initTetrisGameFramework(
    customConfig?: Partial<TetrisConfig>,
    customCallbacks?: BaseGameCallbacks
): Promise<TetrisInitResult | undefined> {
    const container = document.getElementById('tetris-container')
    if (!container) {
        handleGameError(
            new DOMElementNotFoundError('tetris-container'),
            'TetrisGame'
        )
        return undefined
    }

    const nextCanvas = document.getElementById(
        'next-canvas'
    ) as HTMLCanvasElement | null
    const nextCtx = nextCanvas?.getContext('2d') ?? null
    const holdCanvas = document.getElementById(
        'hold-canvas'
    ) as HTMLCanvasElement | null
    const holdCtx = holdCanvas?.getContext('2d') ?? null
    const lineFeedback = document.getElementById('line-feedback')
    const clearFlash = document.getElementById('clear-flash')

    const config: TetrisConfig = {
        ...DEFAULT_TETRIS_CONFIG,
        ...customConfig,
        submitScore: customConfig?.submitScore ?? submitScore,
    }
    const rendererConfig = createTetrisRendererConfig(
        config,
        '#tetris-container'
    )

    const renderer = new TetrisRenderer(rendererConfig)

    let game: TetrisGame | undefined
    let removeForwarder: (() => void) | undefined
    let cleanupKeyboardControls: (() => void) | undefined
    let cleanupPointerControls: (() => void) | undefined
    let cleanupUnloadWarning: (() => void) | undefined
    let cleanupRenderLoop: (() => void) | undefined
    let sound = true
    let glyphs = false
    let reducedMotion = false
    let audio: AudioContext | undefined
    let cleaned = false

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
        runStep(cleanupRenderLoop)
        runStep(cleanupPointerControls)
        runStep(cleanupKeyboardControls)
        runStep(cleanupUnloadWarning)
        runStep(removeForwarder)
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

        const canvas = renderer.getApp()?.canvas
        if (canvas) {
            canvas.tabIndex = 0
            canvas.setAttribute('role', 'application')
            canvas.setAttribute(
                'aria-label',
                `Tetris board, ${config.boardWidth} by ${config.boardHeight}. Arrow keys to move and rotate, Space to hard drop, C to hold.`
            )
        }

        let lastQueue: Piece[] | null = null
        let lastHeld: Piece | null | undefined
        const drawPreviews = (state: TetrisState) => {
            if (nextCtx && nextCanvas && state.queue !== lastQueue) {
                drawNextPiece(state.queue, nextCtx, nextCanvas, glyphs)
                lastQueue = state.queue
            }
            if (holdCtx && holdCanvas && state.heldPiece !== lastHeld) {
                drawNextPiece(state.heldPiece, holdCtx, holdCanvas, glyphs)
                lastHeld = state.heldPiece
            }
        }

        let lastLines = 0
        const clearLineFeedback = () => {
            if (lineFeedback) {
                lineFeedback.textContent = ''
                lineFeedback.classList.remove('amber')
            }
            clearFlash
                ?.querySelectorAll<HTMLElement>('span')
                .forEach(el => el.classList.remove('flash'))
        }

        const blip = () => {
            if (!sound) {
                return
            }
            try {
                audio ??= new AudioContext()
                void audio.resume().catch(() => {})
                const oscillator = audio.createOscillator(),
                    gain = audio.createGain()
                oscillator.type = 'triangle'
                oscillator.frequency.value = 540
                gain.gain.setValueAtTime(0.035, audio.currentTime)
                gain.gain.exponentialRampToValueAtTime(
                    0.0001,
                    audio.currentTime + 0.14
                )
                oscillator.connect(gain)
                gain.connect(audio.destination)
                oscillator.start()
                oscillator.stop(audio.currentTime + 0.14)
            } catch {
                /* Audio may be unavailable in the browser. */
            }
        }

        // Enhanced callbacks keep board wiring (previews, line feedback,
        // sound); React owns the HUD, sheets and controls (no chrome DOM
        // writes here).
        const enhancedCallbacks: BaseGameCallbacks = {
            ...customCallbacks,
            onStateChange: (state: BaseGameState) => {
                const tetrisState = state as TetrisState
                drawPreviews(tetrisState)
                const count = tetrisState.lines - lastLines
                if (count > 0 && lineFeedback) {
                    lineFeedback.textContent = `${['', 'Single', 'Double', 'Triple', 'Tetris'][count]} +${(LINE_CLEAR_BASE_SCORE[count] ?? 0) * tetrisState.level}`
                    lineFeedback.classList.toggle('amber', count === 4)
                    lineFeedback.getAnimations().forEach(a => a.cancel())
                    lineFeedback.animate(
                        reducedMotion
                            ? [{ opacity: 1 }, { opacity: 1 }]
                            : [
                                  {
                                      opacity: 1,
                                      transform: 'translate(-50%, 0)',
                                  },
                                  {
                                      opacity: 0,
                                      transform: 'translate(-50%, -60px)',
                                  },
                              ],
                        { duration: 900 }
                    )
                    clearFlash
                        ?.querySelectorAll<HTMLElement>('span')
                        .forEach((el, row) => {
                            el.classList.remove('flash')
                            void el.offsetWidth
                            if (
                                !reducedMotion &&
                                tetrisState.clearedRows.includes(row)
                            ) {
                                el.classList.add('flash')
                            }
                        })
                }
                lastLines = tetrisState.lines
                customCallbacks?.onStateChange?.(state)
            },
            onScoreUpdate: (score: number) => {
                if (score > 0) {
                    blip()
                }
                customCallbacks?.onScoreUpdate?.(score)
            },
            onStart: () => {
                lastLines = 0
                clearLineFeedback()
                customCallbacks?.onStart?.()
            },
            onEnd: (finalScore: number, stats) => {
                customCallbacks?.onEnd?.(finalScore, stats)
            },
        }

        const createdGame = new TetrisGame(config, enhancedCallbacks)
        game = createdGame

        // One shared 'end' listener forwards structured results to the global
        // toasts (the AppNotifications bridge).
        removeForwarder = forwardBaseGameResults(createdGame)

        // Board interaction: pointer/touch gestures, keyboard, unload guard.
        cleanupPointerControls = setupPointerControls(
            createdGame,
            renderer,
            config.boardWidth
        )
        cleanupKeyboardControls = setupKeyboardControls(createdGame)
        cleanupUnloadWarning = setupUnloadWarning(createdGame)

        // Framework-level render loop (single rAF path)
        let renderLoopId: number | null = null
        let lastFrame = 0
        cleanupRenderLoop = () => {
            if (renderLoopId !== null) {
                cancelAnimationFrame(renderLoopId)
                renderLoopId = null
            }
        }
        const renderLoop = () => {
            const now = performance.now()
            if (lastFrame === 0) {
                lastFrame = now
            }
            const dt = now - lastFrame
            lastFrame = now
            // Drive game logic from the single rAF loop (no dual-RAF).
            createdGame.update(dt)
            const state = createdGame.getState()
            if (state.needsRedraw) {
                renderer.render(state)
                createdGame.markRendered()
            }
            renderLoopId = requestAnimationFrame(renderLoop)
        }
        renderLoopId = requestAnimationFrame(renderLoop)

        // Initial render + next piece preview
        renderer.render(createdGame.getState())
        drawPreviews(createdGame.getState())

        return {
            game: createdGame,
            renderer,
            cleanup,
            restart: () => {
                lastQueue = null
                createdGame.reset()
            },
            getState: () => createdGame.getState(),
            endGame: () => createdGame.end(),
            setPreferences: (ghost, showGlyphs, motion = false) => {
                glyphs = showGlyphs
                reducedMotion = motion
                renderer.setPreferences(ghost, glyphs)
                renderer.render({
                    ...createdGame.getState(),
                    needsRedraw: true,
                })
                lastQueue = null
                lastHeld = undefined
                drawPreviews(createdGame.getState())
            },
            setSound: enabled => {
                sound = enabled
            },
        }
    } catch (error) {
        handleGameError(
            error instanceof Error ? error : new Error(String(error)),
            'TetrisGame'
        )
        try {
            cleanup()
        } catch {
            // Preserve the original initialization failure.
        }
        throw error
    }
}

function setupPointerControls(
    game: TetrisGame,
    renderer: TetrisRenderer,
    boardWidth: number
): () => void {
    const canvas = renderer.getApp()?.canvas
    if (!canvas) {
        return () => {}
    }

    let touch:
        | {
              x: number
              y: number
              id: number
              moved: boolean
              columns: number
          }
        | undefined

    const pointerDownHandler = (event: PointerEvent) => {
        const state = game.getState()
        if (!state.isActive || state.isPaused) {
            return
        }
        canvas.focus()
        canvas.setPointerCapture?.(event.pointerId)
        touch = {
            x: event.clientX,
            y: event.clientY,
            id: event.pointerId,
            moved: false,
            columns: 0,
        }
    }

    const pointerMoveHandler = (event: PointerEvent) => {
        if (!touch || event.pointerId !== touch.id) {
            return
        }
        const size = canvas.getBoundingClientRect().width / boardWidth
        const dx = event.clientX - touch.x
        const dy = event.clientY - touch.y
        touch.moved ||= Math.abs(dx) > 8 || Math.abs(dy) > 8
        if (Math.abs(dx) >= Math.abs(dy)) {
            const columns = Math.round(dx / size)
            const steps = columns - touch.columns
            for (let i = 0; i < Math.abs(steps); i++) {
                if (steps > 0) {
                    game.moveRight()
                } else {
                    game.moveLeft()
                }
            }
            touch.columns = columns
        }
    }

    const pointerUpHandler = (event: PointerEvent) => {
        if (!touch || event.pointerId !== touch.id) {
            return
        }
        const dx = event.clientX - touch.x
        const dy = event.clientY - touch.y
        if (dy > 36 && dy > Math.abs(dx)) {
            game.hardDrop()
        } else if (!touch.moved && Math.abs(dx) <= 8 && Math.abs(dy) <= 8) {
            game.rotate()
        }
        touch = undefined
    }

    const pointerCancelHandler = () => {
        touch = undefined
    }

    canvas.addEventListener('pointerdown', pointerDownHandler)
    canvas.addEventListener('pointermove', pointerMoveHandler)
    canvas.addEventListener('pointerup', pointerUpHandler)
    canvas.addEventListener('pointercancel', pointerCancelHandler)

    return () => {
        touch = undefined
        canvas.removeEventListener('pointerdown', pointerDownHandler)
        canvas.removeEventListener('pointermove', pointerMoveHandler)
        canvas.removeEventListener('pointerup', pointerUpHandler)
        canvas.removeEventListener('pointercancel', pointerCancelHandler)
    }
}

function setupKeyboardControls(game: TetrisGame): () => void {
    const keydownHandler = (e: KeyboardEvent) => {
        // Any open dialog (sheet or reward), editable targets, control
        // descendants and already-handled keys own the keyboard.
        if (isGameKeyBlocked(e)) {
            return
        }
        const state = game.getState()
        if (!state.gameStarted || !state.isActive || state.isGameOver) {
            return
        }
        if ((e.key === 'p' || e.key === 'P') && !e.repeat) {
            e.preventDefault()
            if (state.isPaused) {
                game.resume()
            } else {
                game.pause()
            }
            return
        }
        const actions: Record<string, () => void> = {
            ArrowLeft: () => game.moveLeft(),
            ArrowRight: () => game.moveRight(),
            ArrowDown: () => game.softDrop(),
            ArrowUp: () => game.rotate(),
            ' ': () => game.hardDrop(),
            c: () => game.holdPiece(),
            C: () => game.holdPiece(),
        }
        if (actions[e.key]) {
            e.preventDefault()
            actions[e.key]()
        }
    }

    document.addEventListener('keydown', keydownHandler)

    return () => {
        document.removeEventListener('keydown', keydownHandler)
    }
}

function setupUnloadWarning(game: TetrisGame): () => void {
    const beforeUnloadHandler = (e: BeforeUnloadEvent) => {
        const state = game.getState()
        if (state.gameStarted && !state.isGameOver && !state.isPaused) {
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
