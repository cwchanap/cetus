import type { BaseGameCallbacks, BaseGameState } from '@cetus/games/core/types'
import { handleGameError } from '@cetus/games/core/errors'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { ChromaticTideGame } from '@cetus/games/chromatic-tide/ChromaticTideGame'
import {
    ChromaticTideRenderer,
    createChromaticTideRendererConfig,
} from './ChromaticTideRenderer'
import {
    CHROMATIC_TIDE_RULES,
    type ChromaticTideColor,
    type ChromaticTideOutcome,
    type ChromaticTideState,
} from '@cetus/games/chromatic-tide/types'
import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'

export interface ChromaticTideInitResult {
    game: ChromaticTideGame
    renderer: ChromaticTideRenderer
    getGame: () => ChromaticTideGame
    getState: () => ReturnType<ChromaticTideGame['getState']>
    restart: () => void
    cleanup: () => void
}

const KEYBOARD_COLORS: Record<string, ChromaticTideColor> = {
    '1': 'teal',
    '2': 'amber',
    '3': 'magenta',
    '4': 'ice',
    '5': 'green',
}

export async function initChromaticTideGameFramework(
    // The island-owned board host (the shell's .std-board-host, HPA-1292);
    // the renderer mounts into the frozen inner #chromatic-tide-board grid
    // and the color dock is React-owned, so the host itself is only passed
    // for parity with the island mount contract.
    _container: HTMLElement
): Promise<ChromaticTideInitResult | undefined> {
    const renderer = new ChromaticTideRenderer(
        createChromaticTideRendererConfig()
    )
    try {
        await renderer.initialize()
    } catch (error) {
        handleGameError(
            error instanceof Error ? error : new Error(String(error)),
            'ChromaticTide'
        )
        renderer.destroy()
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

    // Color choices moved into the React island dock (HPA-1292): the
    // initializer keeps only the keyboard shortcuts (1–5), the board
    // rendering and the polite live announcer.

    const stateSummary = (state: ChromaticTideState): string => {
        const moveLabel = state.movesUsed === 1 ? 'move' : 'moves'
        const totalCells = CHROMATIC_TIDE_RULES.rows * CHROMATIC_TIDE_RULES.cols
        return `Territory ${state.territoryColor}, ${state.capturedCells} of ${totalCells} captured, ${state.movesUsed} ${moveLabel}.`
    }

    const announceState = (state: ChromaticTideState): void => {
        const status = document.getElementById('chromatic-tide-status')
        if (status) {
            status.textContent = stateSummary(state)
        }
    }

    // React owns the HUD/dock/sheets (HPA-1292): the callbacks only keep
    // the board rendering and the polite live announcer.
    const enhancedCallbacks: BaseGameCallbacks = {
        onStateChange: (state: BaseGameState) => {
            const tideState = state as ChromaticTideState
            renderer.render(tideState)
            announceState(tideState)
        },
        onStart: () => {
            const state = game.getState()
            announceState(state)
        },
        onEnd: () => {
            const state = game.getState()
            const outcomeAnnouncement = getOutcomeAnnouncement(state.outcome)
            const status = document.getElementById('chromatic-tide-status')
            if (status) {
                status.textContent = [outcomeAnnouncement, stateSummary(state)]
                    .filter(Boolean)
                    .join(' ')
            }
        },
    }

    const game = new ChromaticTideGame({ submitScore }, enhancedCallbacks)

    // One shared 'end' listener forwarding structured results to the global
    // toasts (HPA-393); replaces the former per-game toast bridge.
    const removeForwarder = forwardBaseGameResults(game)

    const chooseColor = (color: ChromaticTideColor): boolean =>
        game.chooseColor(color)

    const keyboardHandler: EventListener = event => {
        const keyboardEvent = event as KeyboardEvent
        if (
            keyboardEvent.repeat ||
            keyboardEvent.ctrlKey ||
            keyboardEvent.metaKey ||
            keyboardEvent.altKey ||
            // Open sheets/reward dialogs and button targets own their keys;
            // already-handled events are never reinterpreted as game input.
            isGameKeyBlocked(keyboardEvent)
        ) {
            return
        }

        const color = KEYBOARD_COLORS[keyboardEvent.key]
        if (!color) {
            return
        }

        const state = game.getState()
        if (!state.isActive || state.outcome !== 'playing') {
            return
        }

        keyboardEvent.preventDefault()
        chooseColor(color)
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

    const initialState = game.getState()
    renderer.render(initialState)
    announceState(initialState)

    let cleanedUp = false
    const cleanup = (): void => {
        if (cleanedUp) {
            return
        }
        cleanedUp = true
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
        // Frozen debug-handle contract (window.chromaticTideGame): reset()
        // re-renders and re-derives the controls through the onGameReset
        // state-change — no separate presentation sync needed.
        restart: () => game.reset(),
        cleanup,
    }
}

function getOutcomeAnnouncement(outcome: ChromaticTideOutcome): string {
    switch (outcome) {
        case 'cleared':
            return 'Board cleared.'
        case 'timeout':
            return 'Time expired.'
        case 'playing':
            return ''
    }
}
