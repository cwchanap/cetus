import { fireEvent } from '@testing-library/dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    initChromaticTideGameFramework,
    type ChromaticTideInitResult,
} from './initFramework'
import type { ChromaticTideColor } from '@cetus/games/chromatic-tide/types'

const PALETTE: ChromaticTideColor[] = [
    'teal',
    'amber',
    'magenta',
    'ice',
    'green',
]

function setupDOM(): void {
    document.body.innerHTML = `
        <div id="chromatic-tide-container">
            <div id="chromatic-tide-board" aria-hidden="true"></div>
            <p id="chromatic-tide-status" class="sr-only" aria-live="polite"></p>
        </div>
    `
}

async function settleEnd(): Promise<void> {
    for (let index = 0; index < 10; index += 1) {
        await Promise.resolve()
    }
}

function fixtureContainer(): HTMLElement {
    const container = document.getElementById('chromatic-tide-container')
    if (!container) {
        throw new Error('chromatic-tide fixture missing')
    }
    return container
}

// The island passes the board host (HPA-1292); tests grab the same node.
// A failed mount is a thrown test, never an asserted undefined.
async function initFramework(): Promise<ChromaticTideInitResult> {
    const result = await initChromaticTideGameFramework(fixtureContainer())
    if (!result) {
        throw new Error('initializer did not mount')
    }
    return result
}

describe('initChromaticTideGameFramework', () => {
    let handle: ChromaticTideInitResult | undefined

    beforeEach(() => {
        setupDOM()
        const samples = [
            ...Array<number>(143).fill(0),
            0.2,
            ...Array<number>(143).fill(0.4),
            0.6,
        ]
        let sampleIndex = 0
        vi.spyOn(Math, 'random').mockImplementation(
            () => samples[sampleIndex++] ?? 0.8
        )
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
        document.getElementById('chromatic-tide-board')?.remove()

        expect(
            await initChromaticTideGameFramework(fixtureContainer())
        ).toBeUndefined()
        expect(consoleError).toHaveBeenCalled()
    })

    it('renders an idle board and announces the starting territory', async () => {
        handle = await initFramework()

        expect(
            document.querySelectorAll(
                '#chromatic-tide-board .chromatic-tide-cell'
            )
        ).toHaveLength(144)
        expect(
            document.getElementById('chromatic-tide-status')
        ).toHaveTextContent('Territory teal, 143 of 144 captured, 0 moves.')
    })

    it('routes number keys through the choice path and ignores editable targets', async () => {
        handle = await initFramework()
        const chooseColor = vi.spyOn(handle.game, 'chooseColor')
        handle.game.start()

        const keyboardChoice = new KeyboardEvent('keydown', {
            key: '5',
            bubbles: true,
            cancelable: true,
        })
        document.dispatchEvent(keyboardChoice)

        const input = document.createElement('input')
        document.body.appendChild(input)
        fireEvent.keyDown(input, { key: '2' })

        expect(keyboardChoice.defaultPrevented).toBe(true)
        expect(chooseColor).toHaveBeenCalledTimes(1)
        expect(chooseColor).toHaveBeenCalledWith('green')
        expect(handle.game.getState().movesUsed).toBe(1)
    })

    it('ignores color keys while a dialog is open and acts again once it closes', async () => {
        handle = await initFramework()
        const chooseColor = vi.spyOn(handle.game, 'chooseColor')
        handle.game.start()

        // ANY open dialog (sheet or reward modal) owns the keyboard — the
        // guarded document handler must neither choose nor preventDefault.
        const blocker = document.createElement('dialog')
        blocker.setAttribute('open', '')
        document.body.appendChild(blocker)

        fireEvent.keyDown(document, { key: '5', cancelable: true })
        expect(chooseColor).not.toHaveBeenCalled()

        blocker.remove()

        fireEvent.keyDown(document, { key: '5', cancelable: true })
        expect(chooseColor).toHaveBeenCalledTimes(1)
        expect(chooseColor).toHaveBeenCalledWith('green')
    })

    it('announces the current territory and move count after a move', async () => {
        handle = await initFramework()
        handle.game.start()

        handle.game.chooseColor('green')

        expect(
            document.getElementById('chromatic-tide-status')
        ).toHaveTextContent('Territory green, 143 of 144 captured, 1 move.')
    })

    it('Restart renders a fresh board back in idle', async () => {
        handle = await initFramework()
        handle.game.start()
        handle.game.chooseColor('green')
        const firstBoard = handle.game.getState().board
        const firstCell = document.querySelector('.chromatic-tide-cell')

        handle.restart()

        expect(handle.game.getState()).toMatchObject({
            isActive: false,
            gameStarted: false,
            movesUsed: 0,
            territoryColor: 'magenta',
        })
        expect(handle.game.getState().board).not.toBe(firstBoard)
        expect(document.querySelector('.chromatic-tide-cell')).not.toBe(
            firstCell
        )

        const secondBoard = handle.game.getState().board
        handle.game.start()
        handle.restart()

        expect(handle.game.getState()).toMatchObject({
            isActive: false,
            gameStarted: false,
            movesUsed: 0,
        })
        expect(handle.game.getState().board).not.toBe(secondBoard)
    })

    it('announces the cleared board when it clears', async () => {
        handle = await initFramework()
        handle.game.start()

        handle.game.chooseColor('amber')

        await vi.waitFor(() =>
            expect(handle?.game.getState()).toMatchObject({
                outcome: 'cleared',
                isActive: false,
                isGameOver: true,
            })
        )
        expect(
            document.getElementById('chromatic-tide-status')
        ).toHaveTextContent(
            'Board cleared. Territory amber, 144 of 144 captured, 1 move.'
        )
    })

    it('shows timeout copy and retains partial score when time expires', async () => {
        vi.useFakeTimers()
        const samples = Array.from({ length: 144 }, (_, index) =>
            index === 0 ? 0 : index === 1 || index === 12 ? 0.2 : 0.4
        )
        let sampleIndex = 0
        vi.mocked(Math.random).mockImplementation(
            () => samples[sampleIndex++] ?? 0.4
        )
        handle = await initFramework()
        handle.game.start()
        handle.game.chooseColor('amber')
        const partialScore = handle.game.getState().score

        expect(partialScore).toBeGreaterThan(0)
        expect(handle.game.getState().outcome).toBe('playing')

        await vi.advanceTimersByTimeAsync(90_000)
        await settleEnd()

        expect(handle?.game.getState()).toMatchObject({
            outcome: 'timeout',
            score: partialScore,
            isActive: false,
            isGameOver: true,
        })
        expect(
            document.getElementById('chromatic-tide-status')
        ).toHaveTextContent('Time expired.')
    })

    it('keeps non-timeout placeholders when a playing run ends', async () => {
        handle = await initFramework()
        handle.game.start()

        await handle.game.end()

        expect(handle.game.getState().outcome).toBe('playing')
        expect(
            document.getElementById('chromatic-tide-status')
        ).not.toHaveTextContent('Time expired.')
    })

    it('forwards achievement and challenge notifications from end events', async () => {
        const showAchievementAward = vi.fn()
        const showChallengeComplete = vi.fn()
        vi.stubGlobal('showAchievementAward', showAchievementAward)
        vi.stubGlobal('showChallengeComplete', showChallengeComplete)
        vi.mocked(fetch).mockResolvedValue({
            ok: true,
            json: async () => ({
                newAchievements: ['chromatic_tide_welcome'],
                challengeUpdates: {
                    completedChallenges: [{ id: 'chromatic-tide-clear' }],
                },
            }),
        } as Response)
        handle = await initFramework()
        handle.game.start()

        handle.game.chooseColor('amber')

        await vi.waitFor(() =>
            expect(showAchievementAward).toHaveBeenCalledWith([
                'chromatic_tide_welcome',
            ])
        )
        expect(showChallengeComplete).toHaveBeenCalledWith({
            completedChallenges: [{ id: 'chromatic-tide-clear' }],
        })
    })

    it('guards active runs before unload', async () => {
        handle = await initFramework()
        handle.game.start()
        const event = new Event('beforeunload', { cancelable: true })

        window.dispatchEvent(event)

        expect(event.defaultPrevented).toBe(true)
    })

    it('cleans up once and later DOM events cannot mutate the destroyed game', async () => {
        handle = await initFramework()
        handle.game.start()
        const rendererDestroy = vi.spyOn(handle.renderer, 'destroy')
        const gameDestroy = vi.spyOn(handle.game, 'destroy')
        const chooseColor = vi.spyOn(handle.game, 'chooseColor')
        const stateBeforeCleanup = handle.game.getState()

        handle.cleanup()
        handle.cleanup()
        fireEvent.keyDown(document, { key: '5' })

        expect(rendererDestroy).toHaveBeenCalledTimes(1)
        expect(gameDestroy).toHaveBeenCalledTimes(1)
        expect(chooseColor).not.toHaveBeenCalled()
        expect(handle.game.getState()).toMatchObject({
            isActive: stateBeforeCleanup.isActive,
            movesUsed: stateBeforeCleanup.movesUsed,
            territoryColor: stateBeforeCleanup.territoryColor,
        })
    })

    it.each(PALETTE.map((color, index) => [String(index + 1), color] as const))(
        'maps key %s to %s',
        async (key, color) => {
            handle = await initFramework()
            const chooseColor = vi
                .spyOn(handle.game, 'chooseColor')
                .mockReturnValue(false)
            handle.game.start()

            fireEvent.keyDown(document, { key })

            expect(chooseColor).toHaveBeenCalledWith(color)
        }
    )
})
