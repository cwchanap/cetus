// Bubble Shooter game initialization using BaseGame framework
import {
    BubbleShooterGame,
    DEFAULT_BUBBLE_SHOOTER_CONFIG,
} from '@cetus/games/bubble-shooter/BubbleShooterGame'
import {
    BubbleShooterRenderer,
    createBubbleShooterRendererConfig,
} from './BubbleShooterRenderer'
import { drawBubbleOnCanvas } from './drawing'
import { pixiColorToHex } from '@cetus/games/shared/colors'
import type { BubbleShooterConfig } from '@cetus/games/bubble-shooter/types'
import type { BaseGameCallbacks, BaseGameState } from '@cetus/games/core/types'
import {
    DOMElementNotFoundError,
    handleGameError,
} from '@cetus/games/core/errors'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'

export interface BubbleShooterInitResult {
    game: BubbleShooterGame
    renderer: BubbleShooterRenderer
    cleanup: () => void
    restart: () => void
    getState: () => ReturnType<BubbleShooterGame['getState']>
    endGame: () => Promise<void>
}

export async function initBubbleShooterGameFramework(
    customConfig?: Partial<BubbleShooterConfig>,
    customCallbacks?: BaseGameCallbacks
): Promise<BubbleShooterInitResult | undefined> {
    const container = document.getElementById('game-container')
    const currentBubbleCanvas = document.getElementById(
        'current-bubble'
    ) as HTMLCanvasElement | null
    const nextBubbleCanvas = document.getElementById(
        'next-bubble'
    ) as HTMLCanvasElement | null

    if (!container || !currentBubbleCanvas || !nextBubbleCanvas) {
        handleGameError(
            new DOMElementNotFoundError('game-container'),
            'BubbleShooterGame'
        )
        return undefined
    }

    const currentBubbleCtx = currentBubbleCanvas.getContext('2d')
    const nextBubbleCtx = nextBubbleCanvas.getContext('2d')

    const config: BubbleShooterConfig = {
        ...DEFAULT_BUBBLE_SHOOTER_CONFIG,
        ...customConfig,
        submitScore: customConfig?.submitScore ?? submitScore,
    }
    const rendererConfig = createBubbleShooterRendererConfig(
        config,
        '#game-container'
    )

    const renderer = new BubbleShooterRenderer(rendererConfig)

    let game: BubbleShooterGame | undefined
    let removeForwarder: (() => void) | undefined
    let cleanupCanvasControls: (() => void) | undefined
    let cleanupKeyboardControls: (() => void) | undefined
    let cleanupUnloadWarning: (() => void) | undefined
    let cleanupRenderLoop: (() => void) | undefined
    let cleaned = false

    const cleanup = (): void => {
        if (cleaned) {
            return
        }
        cleaned = true
        // Every step runs even if an earlier one throws, so one failed
        // disposal cannot leak the remaining listeners, game or renderer.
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
        runStep(cleanupCanvasControls)
        runStep(cleanupKeyboardControls)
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
        if (firstError !== undefined) {
            throw firstError
        }
    }

    try {
        await renderer.initialize()

        // Style the canvas only after successful initialization: the portrait
        // shell host owns the frame, the canvas scales uniformly inside it.
        const app = renderer.getApp()
        if (app) {
            app.canvas.style.display = 'block'
            app.canvas.style.width = '100%'
            app.canvas.style.height = 'auto'
            app.canvas.tabIndex = 0
            app.canvas.setAttribute(
                'aria-label',
                'Aim and fire bubbles at matching clusters'
            )
        }

        // Unified helper for the current/next bubble preview canvases.
        // A null/undefined color CLEARS the canvas via clearRect (a translucent
        // fillRect would only composite over the previous bubble, leaving a
        // ghost). A defined color paints the translucent background then draws
        // the bubble on top.
        const drawBubblePreview = (
            canvas: HTMLCanvasElement,
            context: CanvasRenderingContext2D | null,
            color: number | undefined
        ): void => {
            if (!context) {
                return
            }

            if (color === undefined) {
                context.clearRect(0, 0, canvas.width, canvas.height)
                return
            }

            context.fillStyle = 'rgba(0, 0, 0, 0.1)'
            context.fillRect(0, 0, canvas.width, canvas.height)

            const centerX = canvas.width / 2
            const centerY = canvas.height / 2
            const radius = Math.min(centerX, centerY) - 4
            drawBubbleOnCanvas(
                context,
                centerX,
                centerY,
                radius,
                pixiColorToHex(color)
            )
        }

        // Track last-drawn preview colors as `number | undefined` so a transition
        // from a color to undefined (null bubble) is detected as a change and
        // triggers a clear via drawBubblePreview(... undefined).
        let lastCurrentColor: number | undefined
        let lastNextColor: number | undefined

        const clearPreviews = () => {
            lastCurrentColor = undefined
            lastNextColor = undefined
            drawBubblePreview(currentBubbleCanvas, currentBubbleCtx, undefined)
            drawBubblePreview(nextBubbleCanvas, nextBubbleCtx, undefined)
        }

        // Preview drawing is board wiring; all HUD/sheet rendering is React's.
        const enhancedCallbacks: BaseGameCallbacks = {
            ...customCallbacks,
            onStateChange: (state: BaseGameState) => {
                const bsState = state as ReturnType<
                    BubbleShooterGame['getState']
                >

                const currentColor = bsState.currentBubble?.color
                if (currentColor !== lastCurrentColor) {
                    lastCurrentColor = currentColor
                    drawBubblePreview(
                        currentBubbleCanvas,
                        currentBubbleCtx,
                        currentColor
                    )
                }
                const nextColor = bsState.nextBubble?.color
                if (nextColor !== lastNextColor) {
                    lastNextColor = nextColor
                    drawBubblePreview(
                        nextBubbleCanvas,
                        nextBubbleCtx,
                        nextColor
                    )
                }

                customCallbacks?.onStateChange?.(state)
            },
        }

        // Create game instance
        const createdGame = new BubbleShooterGame(config, enhancedCallbacks)
        game = createdGame

        // One shared 'end' listener forwards structured results to the global
        // toasts (the AppNotifications bridge).
        removeForwarder = forwardBaseGameResults(createdGame)

        // Set up canvas aim/shoot handlers
        cleanupCanvasControls = setupCanvasControls(createdGame, renderer)

        // Set up keyboard controls (aim, fire, pause)
        cleanupKeyboardControls = setupKeyboardControls(createdGame)

        // Set up page unload warning
        cleanupUnloadWarning = setupUnloadWarning(createdGame)

        // Set up framework-level render loop (single rAF path)
        let renderLoopId: number | null = null
        let lastFrame = 0
        const startRenderLoop = () => {
            if (renderLoopId !== null) {
                return
            }
            const renderLoop = () => {
                const now = performance.now()
                if (lastFrame === 0) {
                    lastFrame = now
                }
                // Convert the RAF millisecond delta to seconds — BaseGame.update
                // advances by elapsed seconds. The game owns the per-frame clamp.
                const deltaTimeSeconds = (now - lastFrame) / 1_000
                lastFrame = now
                // Drive game logic from the single rAF loop (no dual-RAF).
                createdGame.update(deltaTimeSeconds)
                const state = createdGame.getState()
                if (state.needsRedraw) {
                    renderer.render(state)
                    createdGame.markRendered()
                }
                renderLoopId = requestAnimationFrame(renderLoop)
            }
            renderLoopId = requestAnimationFrame(renderLoop)
        }
        startRenderLoop()

        cleanupRenderLoop = () => {
            if (renderLoopId !== null) {
                cancelAnimationFrame(renderLoopId)
                renderLoopId = null
            }
        }

        // Initial render
        renderer.render(createdGame.getState())

        return {
            game: createdGame,
            renderer,
            cleanup,
            restart: () => {
                clearPreviews()
                createdGame.reset()
            },
            getState: () => createdGame.getState(),
            endGame: () => createdGame.end(),
        }
    } catch (error) {
        try {
            cleanup()
        } catch (cleanupError) {
            console.error('Error during renderer cleanup:', cleanupError)
        }
        throw error
    }
}

function setupCanvasControls(
    game: BubbleShooterGame,
    renderer: BubbleShooterRenderer
): () => void {
    const app = renderer.getApp()
    const canvas = app?.canvas ?? null
    if (!canvas) {
        return () => {}
    }

    // Prevent the browser from intercepting touch gestures (scroll, zoom)
    // so pointer events reach our aim/shoot handlers on touch devices.
    canvas.style.touchAction = 'none'

    const pointerMoveHandler = (e: PointerEvent) => {
        const state = game.getState()
        if (!state.isActive || state.isPaused || state.projectile) {
            return
        }

        // Re-read the rect on every event: the shell may resize the canvas
        // between shots, and the playfield scales uniformly inside it.
        const rect = canvas.getBoundingClientRect()
        const config = game.getConfig()
        const pointerX =
            (e.clientX - rect.left) * (config.gameWidth / rect.width)
        const pointerY =
            (e.clientY - rect.top) * (config.gameHeight / rect.height)

        const aimFromY = state.currentBubble
            ? state.currentBubble.y
            : state.shooter.y
        const aimFromX = state.currentBubble
            ? state.currentBubble.x
            : state.shooter.x

        const angle = Math.atan2(pointerY - aimFromY, pointerX - aimFromX)
        game.setAimAngle(angle)
    }

    const pointerDownHandler = (e: PointerEvent) => {
        // Ignore non-primary presses (right/middle click) so only the main
        // button / touch / pen tip can aim and shoot.
        if (e.button !== 0) {
            return
        }
        // Update aim on press so a tap shoots toward the touch point, not the
        // last pointermove position (which may not have fired on touch).
        pointerMoveHandler(e)
        game.shoot()
    }

    canvas.addEventListener('pointermove', pointerMoveHandler)
    canvas.addEventListener('pointerdown', pointerDownHandler)

    return () => {
        canvas.removeEventListener('pointermove', pointerMoveHandler)
        canvas.removeEventListener('pointerdown', pointerDownHandler)
    }
}

function setupKeyboardControls(game: BubbleShooterGame): () => void {
    const keydownHandler = (e: KeyboardEvent) => {
        // Any open dialog (sheet or reward), editable targets, control
        // descendants and already-handled keys own the keyboard.
        if (isGameKeyBlocked(e)) {
            return
        }
        const state = game.getState()
        if (state.isActive && !state.isPaused && !state.isGameOver) {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault()
                game.setAimAngle(
                    state.aimAngle + (e.key === 'ArrowLeft' ? -0.06 : 0.06)
                )
            } else if (e.code === 'Space') {
                e.preventDefault()
                game.shoot()
            }
        }
        if ((e.key === 'p' || e.key === 'P') && !e.repeat) {
            const latest = game.getState()
            if (!latest.isActive || latest.isGameOver) {
                return
            }
            e.preventDefault()
            if (latest.isPaused) {
                game.resume()
            } else {
                game.pause()
            }
        }
    }

    document.addEventListener('keydown', keydownHandler)

    return () => {
        document.removeEventListener('keydown', keydownHandler)
    }
}

function setupUnloadWarning(game: BubbleShooterGame): () => void {
    const beforeUnloadHandler = (e: BeforeUnloadEvent) => {
        const state = game.getState()
        if (state.isActive && !state.isGameOver && !state.isPaused) {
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
