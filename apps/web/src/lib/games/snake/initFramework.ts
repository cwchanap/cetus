// Snake game initialization using BaseGame framework
import { SnakeGame, DEFAULT_SNAKE_CONFIG } from '@cetus/games/snake/SnakeGame'
import { SnakeRenderer, createSnakeRendererConfig } from './SnakeRenderer'
import type { SnakeConfig, Direction } from '@cetus/games/snake/types'
import type { GameSessionResult } from '@cetus/app-core'
import type { BaseGameCallbacks } from '@cetus/games/core/types'
import { handleGameError } from '@cetus/games/core/errors'

import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { submitScore } from '@/lib/services/scoreService'
import { notifyScoreSettled } from '@/lib/services/scoreSettled'

export interface SnakeInitResult {
    game: SnakeGame
    renderer: SnakeRenderer
    cleanup: () => void
    restart: () => void
    getState: () => ReturnType<SnakeGame['getState']>
    endGame: () => Promise<void>
    /**
     * Read-only accessor over the React session's finished result — null
     * before a run finishes, a SHALLOW COPY per call so a debug caller
     * cannot mutate what the app reads. OPTIONAL by design: initFramework
     * cannot know the session (the SnakeScreen island creates it), so the
     * island wires this from the session adapter it builds. E2E polls it
     * to await a settled save (`saveStatus !== 'pending'`) before
     * replaying.
     */
    getResult?: () => GameSessionResult | null
}

export async function initSnakeGameFramework(
    container: HTMLElement,
    customConfig?: Partial<SnakeConfig>,
    customCallbacks?: BaseGameCallbacks
): Promise<SnakeInitResult | undefined> {
    const config: SnakeConfig = {
        ...DEFAULT_SNAKE_CONFIG,
        ...customConfig,
        // R40: report every submit settlement (success OR failure) to the
        // shell's useRunRecords — even a superseded run's late save.
        submitScore: notifyScoreSettled(
            customConfig?.submitScore ?? submitScore
        ),
    }
    // The renderer mounts via a selector; derive it from the ref'd host
    // element (which keeps the frozen `#snake-container` e2e id).
    const rendererConfig = createSnakeRendererConfig(
        config,
        `#${CSS.escape(container.id)}`
    )

    // Initialize renderer with error handling
    const renderer = new SnakeRenderer(rendererConfig)
    try {
        await renderer.initialize()
    } catch (error) {
        handleGameError(
            error instanceof Error ? error : new Error(String(error)),
            'SnakeGame'
        )
        // Cleanup partial resources
        try {
            const app = renderer.getApp()
            if (app?.canvas?.parentNode) {
                app.canvas.parentNode.removeChild(app.canvas)
            }
            renderer.cleanup()
        } catch (cleanupError) {
            console.error('Error during renderer cleanup:', cleanupError)
        }
        return undefined
    }

    // Style the canvas only after successful initialization: the logical
    // 500×500 canvas is scaled by CSS to fill the shell's square board host
    // (HPA-1293) — Pixi is never resized and the host owns the frame.
    const app = renderer.getApp()
    if (app) {
        app.canvas.style.width = '100%'
        app.canvas.style.height = '100%'
        app.canvas.style.display = 'block'
    }

    // React owns the HUD/buttons/overlay (HPA-393): callbacks stay as the
    // caller supplied them — no imperative DOM writers here.
    const game = new SnakeGame(config, customCallbacks)

    // One shared 'end' listener forwarding structured results to the global
    // toasts (HPA-393); replaces the former per-game toast bridge.
    const removeForwarder = forwardBaseGameResults(game)

    // Set up keyboard controls
    const cleanupKeyboardControls = setupKeyboardControls(game)

    // Set up page unload warning
    const cleanupUnloadWarning = setupUnloadWarning(game)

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
            const dt = now - lastFrame
            lastFrame = now
            // Drive game logic from the single rAF loop (no dual-RAF).
            game.update(dt)
            const state = game.getState()
            if (state.needsRedraw) {
                renderer.render(state)
                game.markRendered()
            }
            renderLoopId = requestAnimationFrame(renderLoop)
        }
        renderLoopId = requestAnimationFrame(renderLoop)
    }
    startRenderLoop()

    const cleanupRenderLoop = () => {
        if (renderLoopId !== null) {
            cancelAnimationFrame(renderLoopId)
            renderLoopId = null
        }
    }

    // Initial render
    renderer.render(game.getState())

    return {
        game,
        renderer,
        cleanup: () => {
            cleanupRenderLoop()
            cleanupKeyboardControls()
            cleanupUnloadWarning()
            removeForwarder()
            renderer.cleanup()
            game.destroy()
        },
        restart: () => game.reset(),
        getState: () => game.getState(),
        endGame: () => game.end(),
    }
}

function setupKeyboardControls(game: SnakeGame): () => void {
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
        // Sheets (any open dialog), editable targets and control
        // descendants own the keyboard; handled events must never be
        // reinterpreted as game input (HPA-1293). While the Pause sheet is
        // open, its own resumeOnKeyP handler resumes — never this one.
        if (isGameKeyBlocked(e)) {
            return
        }
        const state = game.getState()
        if (!state.gameStarted || state.isGameOver) {
            return
        }

        const direction = directionMap[e.key]
        if (direction) {
            e.preventDefault()
            game.changeDirection(direction)
            return
        }

        // Pause toggle (the controlled pause button label is React-owned)
        if (e.key === 'p' || e.key === 'P') {
            e.preventDefault()
            if (state.isPaused) {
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

function setupUnloadWarning(game: SnakeGame): () => void {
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
