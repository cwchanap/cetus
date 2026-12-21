import {
    RhythmReactorGame,
    createRhythmReactorConfig,
} from '@cetus/games/rhythm-reactor/RhythmReactorGame'
import {
    createRhythmReactorRendererConfig,
    RhythmReactorRenderer,
} from './RhythmReactorRenderer'
import type {
    RhythmReactorLane,
    RhythmReactorState,
} from '@cetus/games/rhythm-reactor/types'
import type {
    BaseGameCallbacks,
    BaseGameState,
    BaseGameStats,
} from '@cetus/games/core/types'
import { handleGameError } from '@cetus/games/core/errors'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'

export interface RhythmReactorInitResult {
    game: RhythmReactorGame
    renderer: RhythmReactorRenderer
    getGame: () => RhythmReactorGame
    getState: () => ReturnType<RhythmReactorGame['getState']>
    cleanup: () => void
}

const KEY_TO_LANE: Record<string, RhythmReactorLane> = {
    d: 0,
    f: 1,
    j: 2,
    k: 3,
}

export async function initRhythmReactorGameFramework(
    container: HTMLElement
): Promise<RhythmReactorInitResult | undefined> {
    const config = { ...createRhythmReactorConfig(), submitScore }
    // The renderer mounts via a selector; derive it from the ref'd host
    // element (which keeps the frozen `#rhythm-reactor-canvas` e2e id —
    // the canvas div lives inside the ref'd board container).
    const renderer = new RhythmReactorRenderer({
        ...createRhythmReactorRendererConfig(config),
        container: `#${CSS.escape(container.id)} #rhythm-reactor-canvas`,
    })
    try {
        await renderer.initialize()
    } catch (error) {
        handleGameError(
            error instanceof Error ? error : new Error(String(error)),
            'RhythmReactor'
        )
        try {
            renderer.destroy()
        } catch (cleanupError) {
            handleGameError(cleanupError, 'RhythmReactor')
        }
        return undefined
    }

    const trackedListeners: Array<{
        target: EventTarget
        type: string
        handler: EventListener
    }> = []

    const listen = (
        target: EventTarget | null,
        type: string,
        handler: EventListener
    ): void => {
        if (!target) {
            return
        }
        target.addEventListener(type, handler)
        trackedListeners.push({ target, type, handler })
    }

    // The shell HUD spans and judgment readout keep a synchronous DOM writer
    // (HPA-1292): the frozen e2e reads score/combo/stability/judgment in the
    // same JS tick as a debug-handle mutation (performPerfectRhythmInput), which React's
    // batched re-render can never satisfy. React renders the same values
    // from the session projection; both writers derive from the same state
    // with identical formulas. Sheets/buttons are React-only.
    const setText = (id: string, value: string): void => {
        const element = document.getElementById(id)
        if (element) {
            element.textContent = value
        }
    }

    const syncHud = (state: RhythmReactorState): void => {
        // Same formats as the React HUD (combo `×n`, Math.ceil + 's') so
        // the same-tick write never disagrees with the projection it
        // refreshes.
        setText('rhythm-reactor-combo', `×${state.combo}`)
        setText('rhythm-reactor-stability', String(state.stability))
        setText('rhythm-reactor-score', String(state.score))
        setText(
            'rhythm-reactor-judgment',
            state.lastJudgment?.toUpperCase() ?? 'READY'
        )
        setText('rhythm-reactor-time', `${Math.ceil(state.timeRemaining)}s`)
    }

    const announce = (message: string): void => {
        const element = document.getElementById('rhythm-reactor-status')
        if (element) {
            element.textContent = message
        }
    }

    let lastJudgmentAnnouncement = ''
    let lastAnnouncedStrayPresses = 0
    const trackAnnouncements = (state: RhythmReactorState): void => {
        if (!state.lastJudgment) {
            lastJudgmentAnnouncement = `${state.perfectHits}:${state.goodHits}:${state.misses}:${state.strayPresses}:`
            lastAnnouncedStrayPresses = state.strayPresses
            return
        }

        const announcementKey = `${state.perfectHits}:${state.goodHits}:${state.misses}:${state.strayPresses}:${state.lastJudgment}`
        if (announcementKey !== lastJudgmentAnnouncement) {
            announce(
                state.strayPresses > lastAnnouncedStrayPresses
                    ? 'Stray press.'
                    : state.lastJudgment === 'miss'
                      ? 'Miss.'
                      : `${state.lastJudgment.toUpperCase()} hit.`
            )
        }
        lastJudgmentAnnouncement = announcementKey
        lastAnnouncedStrayPresses = state.strayPresses
    }

    const enhancedCallbacks: BaseGameCallbacks = {
        onStateChange: (state: BaseGameState) => {
            const rhythmReactorState = state as RhythmReactorState
            // React owns the HUD, sheets and the lane dock (HPA-1292); the
            // callbacks keep the same-tick e2e writer and the polite live
            // announcer in sync.
            syncHud(rhythmReactorState)
            trackAnnouncements(rhythmReactorState)
            // A fresh idle state (reset, or the resetInternal inside
            // start()) restores the ready announcement — no separate
            // presentation sync is needed after session-driven resets.
            if (
                !rhythmReactorState.isActive &&
                !rhythmReactorState.isGameOver
            ) {
                announce('Ready.')
            }
        },
        onScoreUpdate: (score: number) =>
            setText('rhythm-reactor-score', String(score)),
        onTimeUpdate: (timeRemaining: number) =>
            setText('rhythm-reactor-time', `${Math.ceil(timeRemaining)}s`),
        onStart: () => {
            lastJudgmentAnnouncement = ''
            announce('Rhythm Reactor started.')
        },
        onEnd: (_finalScore: number, _stats: BaseGameStats) => {
            announce('Run complete.')
        },
    }

    const game = new RhythmReactorGame(config, enhancedCallbacks)

    // One shared 'end' listener forwarding structured results to the global
    // toasts (HPA-393); replaces the former per-game toast bridge.
    const removeForwarder = forwardBaseGameResults(game)

    // React owns the sheets and the lane dock (HPA-1292); the dock calls
    // game.hitLane directly.
    const canvas = renderer.getApp()?.canvas ?? null

    if (canvas) {
        canvas.style.width = '100%'
        canvas.style.height = 'auto'
        canvas.style.display = 'block'
        canvas.style.touchAction = 'manipulation'
    }

    const keyboardHandler: EventListener = event => {
        const keyboardEvent = event as KeyboardEvent
        if (
            keyboardEvent.repeat ||
            keyboardEvent.ctrlKey ||
            keyboardEvent.metaKey ||
            keyboardEvent.altKey ||
            isGameKeyBlocked(keyboardEvent)
        ) {
            return
        }
        const laneIndex = KEY_TO_LANE[keyboardEvent.key.toLowerCase()]
        if (laneIndex === undefined) {
            return
        }
        if (game.hitLane(laneIndex).accepted) {
            keyboardEvent.preventDefault()
        }
    }
    const beforeUnloadHandler: EventListener = event => {
        if (!game.getState().isActive) {
            return
        }
        event.preventDefault()
        ;(event as BeforeUnloadEvent).returnValue =
            'You have a game in progress. Are you sure you want to leave?'
    }

    listen(document, 'keydown', keyboardHandler)
    listen(window, 'beforeunload', beforeUnloadHandler)

    renderer.render(game.getState())
    syncHud(game.getState())

    let frameId: number | null = null
    let lastFrameTime: number | null = null

    const frame = (timestamp: number): void => {
        const delta =
            lastFrameTime === null
                ? 0
                : Math.min(
                      (timestamp - lastFrameTime) / 1000,
                      config.maxUpdateDelta
                  )
        lastFrameTime = timestamp
        const state = game.getState()
        if (state.isActive && !state.isPaused) {
            game.update(delta)
        }
        renderer.render(game.getState())
        frameId = requestAnimationFrame(frame)
    }
    frameId = requestAnimationFrame(frame)

    let cleanedUp = false
    const cleanup = (): void => {
        if (cleanedUp) {
            return
        }
        cleanedUp = true
        if (frameId !== null) {
            cancelAnimationFrame(frameId)
            frameId = null
        }
        for (const { target, type, handler } of trackedListeners) {
            target.removeEventListener(type, handler)
        }
        removeForwarder()
        renderer.destroy()
        game.destroy()
    }

    return {
        game,
        renderer,
        getGame: () => game,
        getState: () => game.getState(),
        cleanup,
    }
}
