import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/dom'
import { initMineGridGameFramework } from './initFramework'
import type { MineGridStats } from '@cetus/games/mine-grid/types'

function setupDOM(): void {
    // React owns the HUD/shared buttons/overlay and the difficulty/mode
    // controls (HPA-1293); the initializer only mounts the board the
    // island ref-passes.
    document.body.innerHTML = `
        <div id="mine-grid-container">
            <div id="mine-grid-board"></div>
        </div>
    `
}

function getContainer(): HTMLElement {
    return document.getElementById('mine-grid-container') as HTMLElement
}

async function settleEnd(): Promise<void> {
    await Promise.resolve()
    await Promise.resolve()
}

describe('initMineGridGameFramework', () => {
    let handle: Awaited<ReturnType<typeof initMineGridGameFramework>>

    beforeEach(() => {
        setupDOM()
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
        document.getElementById('mine-grid-board')?.remove()

        expect(await initMineGridGameFramework(getContainer())).toBeUndefined()
        expect(consoleError).toHaveBeenCalled()
    })

    it('never queries the moved control ids from the document', async () => {
        // The renderer resolves its board through querySelector; the only
        // former getElementById callers were the removed control listeners.
        const container = getContainer()
        const getElementById = vi.spyOn(document, 'getElementById')
        const h = await initMineGridGameFramework(container)
        if (!h) {
            throw new Error('initMineGridGameFramework failed')
        }
        handle = h

        h.setActionMode('flag')
        h.selectDifficulty('easy')
        h.restart()

        for (const id of [
            'reveal-mode-btn',
            'flag-mode-btn',
            'easy-btn',
            'medium-btn',
            'hard-btn',
        ]) {
            expect(getElementById).not.toHaveBeenCalledWith(id)
        }
    })

    it('initializes Medium without starting a run', async () => {
        handle = await initMineGridGameFramework(getContainer())

        expect(handle).toBeDefined()
        expect(handle!.game.getState()).toMatchObject({
            difficulty: 'medium',
            isActive: false,
            gameStarted: false,
        })
        expect(
            document.querySelectorAll('#mine-grid-board .mine-grid-cell')
        ).toHaveLength(100)
    })

    it('changes idle difficulty on the same game instance', async () => {
        handle = await initMineGridGameFramework(getContainer())
        const game = handle!.game

        expect(handle!.selectDifficulty('easy')).toBe(true)

        expect(handle!.game).toBe(game)
        expect(game.getState().difficulty).toBe('easy')
        expect(
            document.querySelectorAll('#mine-grid-board .mine-grid-cell')
        ).toHaveLength(64)
    })

    it('announces a difficulty swap through state-change for the React session', async () => {
        handle = await initMineGridGameFramework(getContainer())
        const stateChangeListener = vi.fn()
        handle!.game.on('state-change', stateChangeListener)

        expect(handle!.selectDifficulty('hard')).toBe(true)

        expect(stateChangeListener).toHaveBeenCalled()
        expect(handle!.game.getState().difficulty).toBe('hard')
    })

    it('rejects selectDifficulty while a run is live and leaves the state untouched', async () => {
        const h = await initMineGridGameFramework(getContainer())
        if (!h) {
            throw new Error('initMineGridGameFramework failed')
        }
        handle = h
        h.game.start()

        expect(h.selectDifficulty('easy')).toBe(false)

        const state = handle!.game.getState()
        expect(state.difficulty).toBe('medium')
        expect(state.isActive).toBe(true)
        expect(state.timeRemaining).toBe(300)
    })

    it('routes primary actions to revealCell in Reveal mode', async () => {
        handle = await initMineGridGameFramework(getContainer())
        const revealCell = vi
            .spyOn(handle!.game, 'revealCell')
            .mockReturnValue(true)
        handle!.game.start()

        const cell = document.querySelector<HTMLButtonElement>(
            '#mine-grid-board .mine-grid-cell'
        )!
        fireEvent.click(cell)

        expect(revealCell).toHaveBeenCalledWith(0, 0)
    })

    it('routes primary actions to toggleFlag after setActionMode("flag")', async () => {
        handle = await initMineGridGameFramework(getContainer())
        const toggleFlag = vi
            .spyOn(handle!.game, 'toggleFlag')
            .mockReturnValue(true)
        handle!.setActionMode('flag')
        handle!.game.start()

        fireEvent.click(
            document.querySelector<HTMLButtonElement>(
                '#mine-grid-board .mine-grid-cell'
            )!
        )

        expect(toggleFlag).toHaveBeenCalledWith(0, 0)
    })

    it('routes primary actions back to revealCell after setActionMode("reveal")', async () => {
        handle = await initMineGridGameFramework(getContainer())
        const revealCell = vi
            .spyOn(handle!.game, 'revealCell')
            .mockReturnValue(true)
        handle!.setActionMode('flag')
        handle!.setActionMode('reveal')
        handle!.game.start()

        fireEvent.click(
            document.querySelector<HTMLButtonElement>(
                '#mine-grid-board .mine-grid-cell'
            )!
        )

        expect(revealCell).toHaveBeenCalledWith(0, 0)
    })

    it('routes delegated contextmenu flag independent of mode', async () => {
        handle = await initMineGridGameFramework(getContainer())
        const toggleFlag = vi
            .spyOn(handle!.game, 'toggleFlag')
            .mockReturnValue(true)
        handle!.game.start()

        const cell = document.querySelector<HTMLButtonElement>(
            '#mine-grid-board .mine-grid-cell'
        )!
        const event = new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
        })
        cell.dispatchEvent(event)

        expect(event.defaultPrevented).toBe(true)
        expect(toggleFlag).toHaveBeenCalledWith(0, 0)

        handle!.setActionMode('flag')
        const flagModeEvent = new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
        })
        cell.dispatchEvent(flagModeEvent)

        expect(flagModeEvent.defaultPrevented).toBe(true)
        expect(toggleFlag).toHaveBeenCalledTimes(2)
    })

    it('restart restores Reveal mode and the idle state', async () => {
        handle = await initMineGridGameFramework(getContainer())
        handle!.setActionMode('flag')
        handle!.restart()

        expect(handle!.game.getState().isActive).toBe(false)

        // Behavioral proof of the mode reset: a cell click now reveals.
        const revealCell = vi
            .spyOn(handle!.game, 'revealCell')
            .mockReturnValue(true)
        handle!.game.start()
        fireEvent.click(
            document.querySelector<HTMLButtonElement>(
                '#mine-grid-board .mine-grid-cell'
            )!
        )

        expect(revealCell).toHaveBeenCalledWith(0, 0)
    })

    it('selectDifficulty on a new game resets the mode to Reveal', async () => {
        handle = await initMineGridGameFramework(getContainer())
        handle!.setActionMode('flag')
        expect(handle!.selectDifficulty('easy')).toBe(true)

        // Behavioral proof of the mode reset: a cell click now reveals.
        const revealCell = vi
            .spyOn(handle!.game, 'revealCell')
            .mockReturnValue(true)
        handle!.game.start()
        fireEvent.click(
            document.querySelector<HTMLButtonElement>(
                '#mine-grid-board .mine-grid-cell'
            )!
        )

        expect(revealCell).toHaveBeenCalledWith(0, 0)
    })

    it('finishes runs with the game state reporting the result', async () => {
        const cases: Array<{
            result: 'cleared' | 'mine' | 'timeout'
            score: number
            difficulty: 'easy' | 'medium' | 'hard'
            timeElapsed: number
            incorrectFlagActions: number
        }> = [
            {
                result: 'cleared',
                score: 123,
                difficulty: 'medium',
                timeElapsed: 12,
                incorrectFlagActions: 0,
            },
            {
                result: 'mine',
                score: 0,
                difficulty: 'medium',
                timeElapsed: 8,
                incorrectFlagActions: 1,
            },
            {
                result: 'timeout',
                score: 0,
                difficulty: 'hard',
                timeElapsed: 600,
                incorrectFlagActions: 2,
            },
        ]

        for (const testCase of cases) {
            handle?.cleanup()
            handle = await initMineGridGameFramework(getContainer())
            handle!.game.newGame(testCase.difficulty)
            handle!.game.start()
            if (testCase.score > 0) {
                handle!.game.addScore(testCase.score)
            }
            ;(
                handle!.game as unknown as {
                    state: { result: typeof testCase.result }
                }
            ).state.result = testCase.result
            vi.spyOn(handle!.game, 'getGameStats').mockReturnValue({
                finalScore: testCase.score,
                timeElapsed: testCase.timeElapsed,
                gameCompleted: testCase.result === 'cleared',
                difficulty: testCase.difficulty,
                cleared: testCase.result === 'cleared',
                result: testCase.result,
                revealedSafeCells: 1,
                totalSafeCells: 85,
                flagsPlaced: 0,
                incorrectFlagActions: testCase.incorrectFlagActions,
            } satisfies MineGridStats)

            await handle!.game.end()
            await settleEnd()

            expect(handle!.game.getState().isGameOver).toBe(true)
        }
    })

    it('forwards achievement and challenge notifications from end events', async () => {
        const showAchievementAward = vi.fn()
        const showChallengeComplete = vi.fn()
        vi.stubGlobal('showAchievementAward', showAchievementAward)
        vi.stubGlobal('showChallengeComplete', showChallengeComplete)
        vi.mocked(fetch).mockResolvedValue({
            ok: true,
            json: async () => ({
                newAchievements: ['mine_grid_welcome'],
                challengeUpdates: {
                    completedChallenges: [{ id: 'scan' }],
                },
            }),
        } as Response)

        handle = await initMineGridGameFramework(getContainer())
        handle!.game.start()
        await handle!.game.end()

        expect(showAchievementAward).toHaveBeenCalledWith(['mine_grid_welcome'])
        expect(showChallengeComplete).toHaveBeenCalledWith({
            completedChallenges: [{ id: 'scan' }],
        })
    })

    it('cleans up listeners, renderer, and game once', async () => {
        handle = await initMineGridGameFramework(getContainer())
        const rendererDestroy = vi.spyOn(handle!.renderer, 'destroy')
        const gameDestroy = vi.spyOn(handle!.game, 'destroy')

        handle!.game.start()
        handle!.cleanup()
        handle!.cleanup()
        // The tracked beforeunload listener is gone: an active run no
        // longer guards unload after cleanup.
        const unload = new Event('beforeunload', { cancelable: true })
        window.dispatchEvent(unload)

        expect(rendererDestroy).toHaveBeenCalledTimes(1)
        expect(gameDestroy).toHaveBeenCalledTimes(1)
        expect(unload.defaultPrevented).toBe(false)
    })
})
