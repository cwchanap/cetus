import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/dom'
import { initPotionSorterGameFramework } from './initFramework'
import { PotionSorterGame } from '@cetus/games/potion-sorter/PotionSorterGame'
import { PotionSorterRenderer } from './PotionSorterRenderer'
import { POTION_SORTER_PRESETS } from '@cetus/games/potion-sorter/levels'

const EASY_SOLUTION: Array<[number, number]> = [
    [0, 3],
    [2, 0],
    [1, 2],
    [1, 3],
    [0, 1],
    [2, 0],
    [2, 3],
    [1, 2],
    [0, 1],
    [0, 3],
]

const MEDIUM_DEAD_END: Array<[number, number]> = [
    [3, 5],
    [1, 3],
    [4, 6],
    [4, 5],
]

const HARD_DEAD_END: Array<[number, number]> = [
    [1, 7],
    [4, 8],
]

function setupDOM(): void {
    // Mirrors the static board skeleton rendered by PotionSorterScreen.tsx
    // (HPA-1292 shell route): the tube grid and the live region only —
    // difficulty/undo controls live on the React island now.
    const skeleton = Array.from({ length: 9 }, (_, index) =>
        [
            `<button type="button" class="potion-tube" data-tube-index="${index}" hidden>`,
            '<span class="potion-layer" aria-hidden="true"></span>'.repeat(4),
            '</button>',
        ].join('')
    ).join('')
    document.body.innerHTML = `
        <div id="potion-sorter-container">
            <div id="potion-sorter-board" class="potion-sorter-board" aria-label="Potion tubes">${skeleton}</div>
            <p id="potion-sorter-status" aria-live="polite"></p>
        </div>
    `
}

async function settleEnd(): Promise<void> {
    for (let i = 0; i < 10; i++) {
        await Promise.resolve()
    }
}

function clickTube(index: number): void {
    const button = document.querySelector<HTMLButtonElement>(
        `#potion-sorter-board button[data-tube-index="${index}"]`
    )
    if (!button) {
        throw new Error(`Tube button ${index} not found`)
    }
    fireEvent.click(button)
}

function playMoves(moves: Array<[number, number]>): void {
    for (const [source, destination] of moves) {
        clickTube(source)
        clickTube(destination)
    }
}

function tubeLayers(index: number): string[] {
    return Array.from(
        document.querySelectorAll<HTMLElement>(
            `#potion-sorter-board button[data-tube-index="${index}"] .potion-layer:not([hidden])`
        )
    ).map(layer => layer.getAttribute('data-liquid') ?? '')
}

// Static skeleton holds nine tubes; the renderer hides surplus ones.
function visibleTubeCount(): number {
    return document.querySelectorAll(
        '#potion-sorter-board button[data-tube-index]:not([hidden])'
    ).length
}

// The island passes the board host (HPA-393); tests grab the same node.
function initFramework(): ReturnType<typeof initPotionSorterGameFramework> {
    return initPotionSorterGameFramework(
        document.getElementById('potion-sorter-container')!
    )
}

describe('initPotionSorterGameFramework', () => {
    let handle: Awaited<ReturnType<typeof initPotionSorterGameFramework>>

    beforeEach(() => {
        setupDOM()
        vi.useFakeTimers()
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ newAchievements: [] }),
            })
        )
    })

    afterEach(() => {
        handle?.cleanup()
        handle = undefined
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
        document.body.replaceChildren()
    })

    it('fails cleanly when the renderer board is missing', async () => {
        const consoleError = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {})
        document.getElementById('potion-sorter-board')?.remove()

        expect(await initFramework()).toBeUndefined()
        expect(consoleError).toHaveBeenCalled()
        consoleError.mockRestore()
    })

    it('creates exactly one game and renderer instance', async () => {
        handle = await initFramework()

        expect(handle).toBeDefined()
        expect(handle!.game).toBeInstanceOf(PotionSorterGame)
        expect(handle!.renderer).toBeInstanceOf(PotionSorterRenderer)
        expect(handle!.renderer.getContainer()).toBe(
            document.getElementById('potion-sorter-board')
        )
        expect(visibleTubeCount()).toBe(7)
    })

    it('renders the idle Medium board before Start', async () => {
        handle = await initFramework()

        expect(handle!.game.getState()).toMatchObject({
            difficulty: 'medium',
            isActive: false,
            gameStarted: false,
        })
        expect(visibleTubeCount()).toBe(7)
    })

    it('routes a native tube click to activateTube', async () => {
        handle = await initFramework()
        handle!.game.start()

        clickTube(0)

        expect(handle!.game.getState().selectedTubeIndex).toBe(0)
    })

    it('writes selection, invalid, and pour copy to the status region', async () => {
        handle = await initFramework()
        handle!.game.start()
        const status = document.getElementById('potion-sorter-status')!

        clickTube(0)
        expect(status).toHaveTextContent('Selected tube 1.')

        clickTube(0)
        expect(status).toHaveTextContent('Selection cleared.')

        clickTube(0)
        clickTube(1)
        expect(status).toHaveTextContent('That pour is not allowed.')

        clickTube(5)
        expect(status).toHaveTextContent('Potion poured.')
    })

    it('announces the Medium dead-end path', async () => {
        handle = await initFramework()
        handle!.game.start()

        playMoves(MEDIUM_DEAD_END)

        expect(
            document.getElementById('potion-sorter-status')
        ).toHaveTextContent('No pours left — undo or reset.')
        expect(handle!.game.getState().result).toBe('playing')
    })

    it('announces the Hard dead-end path with the same signal', async () => {
        handle = await initFramework()
        if (!handle) {
            throw new Error('init handle missing')
        }
        // React applies the difficulty through the portable handle (the
        // Start sheet's segmented option calls newGame directly).
        expect(handle.game.newGame('hard')).toBe(true)
        handle!.game.start()

        playMoves(HARD_DEAD_END)

        expect(
            document.getElementById('potion-sorter-status')
        ).toHaveTextContent('No pours left — undo or reset.')
    })

    it('never announces the dead-end path on the clean Easy solve', async () => {
        handle = await initFramework()
        if (!handle) {
            throw new Error('init handle missing')
        }
        expect(handle.game.newGame('easy')).toBe(true)
        handle!.game.start()
        const status = document.getElementById('potion-sorter-status')!

        playMoves(EASY_SOLUTION)

        expect(status).not.toHaveTextContent('No pours left — undo or reset.')
        expect(handle!.game.getState().result).toBe('solved')
    })

    it('Restart clears the run and returns to idle', async () => {
        handle = await initFramework()
        handle!.game.start()

        playMoves(MEDIUM_DEAD_END)
        handle!.restart()

        expect(handle!.game.getState()).toMatchObject({
            difficulty: 'medium',
            isActive: false,
            gameStarted: false,
            result: 'playing',
            movesMade: 0,
            undosUsed: 0,
        })
        expect(
            document.getElementById('potion-sorter-status')
        ).toHaveTextContent('Ready.')
    })

    it('Play Again restart keeps the chosen preset and restores the board', async () => {
        // Overlay/final-stat ownership moved to the PotionSorterScreen island
        // (HPA-393); the initializer contract left here is the restart itself.
        handle = await initFramework()
        if (!handle) {
            throw new Error('init handle missing')
        }
        expect(handle.game.newGame('easy')).toBe(true)
        handle!.game.start()

        playMoves(EASY_SOLUTION)
        await settleEnd()
        handle!.restart()

        expect(handle!.game.getState()).toMatchObject({
            difficulty: 'easy',
            isActive: false,
            isGameOver: false,
            gameStarted: false,
            movesMade: 0,
            undosUsed: 0,
        })
        expect(tubeLayers(0)).toEqual(
            POTION_SORTER_PRESETS.easy.initialTubes[0]
        )
    })

    it('warns before unload only while a run is active', async () => {
        handle = await initFramework()

        const idleEvent = new Event('beforeunload', { cancelable: true })
        const idlePreventDefault = vi.spyOn(idleEvent, 'preventDefault')
        window.dispatchEvent(idleEvent)
        expect(idlePreventDefault).not.toHaveBeenCalled()

        handle!.game.start()
        const activeEvent = new Event('beforeunload', { cancelable: true })
        const activePreventDefault = vi.spyOn(activeEvent, 'preventDefault')
        window.dispatchEvent(activeEvent)
        expect(activePreventDefault).toHaveBeenCalled()
    })

    it('cleans up DOM listeners, renderer, and game once', async () => {
        handle = await initFramework()
        if (!handle) {
            throw new Error('init handle missing')
        }
        const rendererDestroy = vi.spyOn(handle!.renderer, 'destroy')
        const gameDestroy = vi.spyOn(handle!.game, 'destroy')

        handle!.cleanup()
        handle!.cleanup()
        // The tube click listener is gone with the rest of the wiring: a
        // late click must not select a tube again.
        clickTube(0)

        expect(rendererDestroy).toHaveBeenCalledTimes(1)
        expect(gameDestroy).toHaveBeenCalledTimes(1)
        expect(handle!.game.getState().isActive).toBe(false)
        expect(handle!.game.getState().movesMade).toBe(0)
        expect(handle.game.getState().selectedTubeIndex).toBeNull()
        expect(
            document.querySelectorAll(
                '#potion-sorter-board button[data-tube-index]'
            )
        ).toHaveLength(9)
    })
})
