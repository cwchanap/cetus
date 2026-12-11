import {
    MineGridGame,
    createMineGridConfig,
} from '@cetus/games/mine-grid/MineGridGame'
import {
    createMineGridRendererConfig,
    MineGridRenderer,
} from './MineGridRenderer'
import type {
    MineGridDifficulty,
    MineGridState,
} from '@cetus/games/mine-grid/types'
import type { BaseGameCallbacks, BaseGameState } from '@cetus/games/core/types'
import type { GameSessionResult } from '@cetus/app-core'
import { handleGameError } from '@cetus/games/core/errors'

import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'
import { notifyScoreSettled } from '@/lib/services/scoreSettled'

export interface MineGridInitResult {
    game: MineGridGame
    renderer: MineGridRenderer
    getGame: () => MineGridGame
    getState: () => ReturnType<MineGridGame['getState']>
    /** Explicit mode handle (HPA-1293): no DOM attribute writes. */
    setActionMode: (mode: 'reveal' | 'flag') => void
    /** Applies the idle preset via game.newGame; rejects live runs. */
    selectDifficulty: (difficulty: MineGridDifficulty) => boolean
    restart: () => void
    cleanup: () => void
    /**
     * Read-only accessor over the React session's finished result — null
     * before a run finishes, a SHALLOW COPY per call so a debug caller
     * cannot mutate what the app reads. OPTIONAL by design: initFramework
     * cannot know the session (the MineGridScreen island creates it), so
     * the island wires this from the session adapter it builds. E2E polls
     * it to await a settled save (`saveStatus !== 'pending'`) before
     * replaying.
     */
    getResult?: () => GameSessionResult | null
}

export async function initMineGridGameFramework(
    // The island passes the shell's square board host (boardHostRef →
    // .std-board-host). The renderer resolves its own frozen
    // #mine-grid-board grid by selector, so the host itself is unused —
    // kept only for parity with the island mount contract (HPA-393).
    _container: HTMLElement
): Promise<MineGridInitResult | undefined> {
    const renderer = new MineGridRenderer(createMineGridRendererConfig())
    try {
        await renderer.initialize()
    } catch (error) {
        handleGameError(
            error instanceof Error ? error : new Error(String(error)),
            'MineGrid'
        )
        renderer.destroy()
        return undefined
    }

    let actionMode: 'reveal' | 'flag' = 'reveal'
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

    const setActionMode = (mode: 'reveal' | 'flag'): void => {
        actionMode = mode
    }

    // React owns the difficulty/mode buttons' aria-pressed/disabled state
    // (HPA-1293): the initializer only derives the internal action mode —
    // a fresh idle state restores Reveal.
    const syncControls = (state: MineGridState): void => {
        if (!state.isActive && !state.isGameOver) {
            setActionMode('reveal')
        }
    }

    const enhancedCallbacks: BaseGameCallbacks = {
        onStateChange: (state: BaseGameState) => {
            const mineGridState = state as MineGridState
            renderer.render(mineGridState)
            syncControls(mineGridState)
        },
    }

    const game = new MineGridGame(
        {
            ...createMineGridConfig('medium'),
            // R40: report every submit settlement (success OR failure) to
            // the shell's useRunRecords — even a superseded run's late save.
            submitScore: notifyScoreSettled(submitScore),
        },
        enhancedCallbacks
    )

    // One shared 'end' listener forwarding structured results to the global
    // toasts (HPA-393); replaces the former per-game toast bridge.
    const removeForwarder = forwardBaseGameResults(game)

    // A live run must never be reset by a preset change: newGame() is the
    // existing idle-preset reset and rejects active runs itself.
    const selectDifficulty = (difficulty: MineGridDifficulty): boolean =>
        game.newGame(difficulty)

    renderer.setCellActionCallback((row, col, action) => {
        if (action === 'flag' || actionMode === 'flag') {
            game.toggleFlag(row, col)
        } else {
            game.revealCell(row, col)
        }
    })

    const beforeUnloadHandler: EventListener = event => {
        if (game.getState().isActive) {
            event.preventDefault()
            ;(event as BeforeUnloadEvent).returnValue =
                'You have a game in progress. Are you sure you want to leave?'
        }
    }
    listen(window, 'beforeunload', beforeUnloadHandler)

    renderer.render(game.getState())
    setActionMode('reveal')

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
        setActionMode,
        selectDifficulty,
        // Frozen debug-handle contract (window.mineGridGame): reset()
        // re-renders the fresh board and restores the Reveal action mode
        // through the onStateChange callback — no separate presentation
        // sync needed (React owns the control DOM, HPA-1293).
        restart: () => game.reset(),
        cleanup,
    }
}
