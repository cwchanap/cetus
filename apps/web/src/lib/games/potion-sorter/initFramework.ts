import {
    PotionSorterGame,
    createPotionSorterConfig,
} from '@cetus/games/potion-sorter/PotionSorterGame'
import {
    createPotionSorterRendererConfig,
    PotionSorterRenderer,
} from './PotionSorterRenderer'
import { hasLegalMove } from '@cetus/games/potion-sorter/puzzle'
import type { PotionSorterState } from '@cetus/games/potion-sorter/types'
import type { BaseGameCallbacks, BaseGameState } from '@cetus/games/core/types'
import { handleGameError } from '@cetus/games/core/errors'

import { forwardBaseGameResults } from '@/lib/games/core/notificationForwarder'
import { submitScore } from '@/lib/services/scoreService'

export interface PotionSorterInitResult {
    game: PotionSorterGame
    renderer: PotionSorterRenderer
    getGame: () => PotionSorterGame
    getState: () => ReturnType<PotionSorterGame['getState']>
    restart: () => void
    cleanup: () => void
}

export async function initPotionSorterGameFramework(
    // The island-owned board host (#potion-sorter-container). The renderer
    // mounts into the frozen inner #potion-sorter-board, so the host itself
    // is only passed for parity with the island mount contract (HPA-393).
    _container: HTMLElement
): Promise<PotionSorterInitResult | undefined> {
    const renderer = new PotionSorterRenderer(
        createPotionSorterRendererConfig()
    )
    try {
        await renderer.initialize()
    } catch (error) {
        handleGameError(
            error instanceof Error ? error : new Error(String(error)),
            'PotionSorter'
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

    const setStatus = (text: string): void => {
        const status = document.getElementById('potion-sorter-status')
        if (status) {
            status.textContent = text
        }
    }

    // React owns the HUD/sheets/dock (HPA-1292): the callbacks keep the
    // renderer and the idle announcer derived from live state — tube
    // rendering and the 'Ready.' restore follow every state-change (start,
    // game over, a mid-run reset emitted via onGameReset rather than onEnd).
    const syncControls = (state: PotionSorterState): void => {
        if (!state.isActive && !state.isGameOver) {
            setStatus('Ready.')
        }
    }

    const enhancedCallbacks: BaseGameCallbacks = {
        onStateChange: (state: BaseGameState) => {
            const potionSorterState = state as PotionSorterState
            renderer.render(potionSorterState)
            syncControls(potionSorterState)
        },
    }

    const game = new PotionSorterGame(
        { ...createPotionSorterConfig('medium'), submitScore },
        enhancedCallbacks
    )

    // One shared 'end' listener forwarding structured results to the global
    // toasts (HPA-393); replaces the former per-game toast bridge.
    const removeForwarder = forwardBaseGameResults(game)

    // Difficulty selection and Undo live on the React island now (the
    // Start sheet's segmented option and the dock's Undo button call
    // game.newGame / game.undo directly).

    renderer.setTubeActionCallback(index => {
        const result = game.activateTube(index)
        switch (result) {
            case 'selected':
                setStatus(`Selected tube ${index + 1}.`)
                break
            case 'deselected':
                setStatus('Selection cleared.')
                break
            case 'poured': {
                const state = game.getState()
                setStatus(
                    state.result === 'playing' && !hasLegalMove(state.tubes)
                        ? 'No pours left — undo or reset.'
                        : 'Potion poured.'
                )
                break
            }
            case 'invalid':
                setStatus('That pour is not allowed.')
                break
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
    setStatus('Ready.')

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
        // Frozen debug-handle contract (window.potionSorterGame): reset()
        // re-renders and re-derives the controls through the onGameReset
        // state-change — no separate presentation sync needed.
        restart: () => game.reset(),
        cleanup,
    }
}
