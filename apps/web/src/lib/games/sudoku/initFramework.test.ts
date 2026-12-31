// initSudokuGameFramework integration tests
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initSudokuGameFramework } from './initFramework'

function setupDOM(): void {
    // The shell board host is the only DOM the initializer touches now:
    // HUD, sheets and difficulty live in the React island (HPA-1292).
    document.body.innerHTML = `
        <div id="sudoku-container"></div>
    `
}

// The island passes the board host (HPA-393); tests grab the same node.
function initFramework(): ReturnType<typeof initSudokuGameFramework> {
    return initSudokuGameFramework(document.getElementById('sudoku-container')!)
}

describe('initSudokuGameFramework', () => {
    let result: Awaited<ReturnType<typeof initSudokuGameFramework>>

    beforeEach(() => {
        setupDOM()
        vi.clearAllMocks()
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ newAchievements: [] }),
            })
        )
    })

    afterEach(() => {
        if (result) {
            try {
                result.cleanup()
            } catch {
                // ignore
            }
        }
        result = undefined
        vi.unstubAllGlobals()
        document.body.innerHTML = ''
    })

    describe('initialization', () => {
        it('returns undefined when the renderer board is missing', async () => {
            const consoleError = vi
                .spyOn(console, 'error')
                .mockImplementation(() => {})
            document.getElementById('sudoku-container')!.remove()
            expect(
                await initSudokuGameFramework(document.createElement('div'))
            ).toBeUndefined()
            expect(consoleError).toHaveBeenCalled()
            consoleError.mockRestore()
        })

        it('returns a game instance with the expected API', async () => {
            result = await initFramework()
            expect(result).toBeDefined()
            expect(result!.game).toBeDefined()
            expect(result!.renderer).toBeDefined()
            expect(typeof result!.cleanup).toBe('function')
            expect(typeof result!.restart).toBe('function')
            expect(typeof result!.getState).toBe('function')
            expect(typeof result!.endGame).toBe('function')
        })

        it('initializes with default state', async () => {
            result = await initFramework()
            const state = result!.getState()
            expect(state.score).toBe(0)
            expect(state.gameStarted).toBe(false)
            expect(state.isGameOver).toBe(false)
        })

        it('renders the initial board into the sudoku-container element', async () => {
            result = await initFramework()
            const container = document.getElementById('sudoku-container')!
            expect(container.querySelectorAll('.sudoku-cell').length).toBe(81)
        })
    })

    describe('start wiring', () => {
        it('starts the game through the game API', async () => {
            // Shared-button wiring moved to the SudokuScreen island (HPA-393);
            // the game lifecycle contract stays here.
            result = await initFramework()

            result!.game.start()

            expect(result!.game.getState().gameStarted).toBe(true)
        })
    })

    describe('cell clicks', () => {
        it('selects a cell when clicked after the game starts', async () => {
            result = await initFramework()
            result!.game.start()

            const container = document.getElementById('sudoku-container')!
            const firstCell = container.querySelector(
                '.sudoku-cell'
            ) as HTMLElement
            const selectSpy = vi.spyOn(result!.game, 'selectCell')

            firstCell.dispatchEvent(new MouseEvent('click', { bubbles: true }))

            expect(selectSpy).toHaveBeenCalled()
        })
    })

    describe('arrow-key selection movement', () => {
        // Regression: ArrowLeft must move the selection left (column clamp),
        // not vertically — guards against row/col mixups in the keydown handler.
        async function startAtCenter(): Promise<void> {
            result = await initFramework()
            result!.game.start()
            result!.game.selectCell(4, 4)
        }

        function pressKey(key: string): void {
            document.dispatchEvent(new KeyboardEvent('keydown', { key }))
        }

        it('moves the selection left with ArrowLeft', async () => {
            await startAtCenter()
            pressKey('ArrowLeft')
            expect(result!.game.getState().grid.selectedCell).toEqual({
                row: 4,
                col: 3,
            })
        })

        it('moves the selection right with ArrowRight', async () => {
            await startAtCenter()
            pressKey('ArrowRight')
            expect(result!.game.getState().grid.selectedCell).toEqual({
                row: 4,
                col: 5,
            })
        })

        it('moves the selection up with ArrowUp', async () => {
            await startAtCenter()
            pressKey('ArrowUp')
            expect(result!.game.getState().grid.selectedCell).toEqual({
                row: 3,
                col: 4,
            })
        })

        it('moves the selection down with ArrowDown', async () => {
            await startAtCenter()
            pressKey('ArrowDown')
            expect(result!.game.getState().grid.selectedCell).toEqual({
                row: 5,
                col: 4,
            })
        })

        it('clamps ArrowLeft at the first column', async () => {
            await startAtCenter()
            result!.game.selectCell(4, 0)
            pressKey('ArrowLeft')
            expect(result!.game.getState().grid.selectedCell).toEqual({
                row: 4,
                col: 0,
            })
        })
    })

    describe('end game', () => {
        it('submits the score on end', async () => {
            // Overlay/final-stat ownership moved to the SudokuScreen island
            // (HPA-393); the score-submission contract stays here.
            result = await initFramework()
            result!.game.start()

            await result!.endGame()
            await Promise.resolve()
            await Promise.resolve()

            expect(fetch).toHaveBeenCalledWith(
                '/api/scores',
                expect.objectContaining({ method: 'POST' })
            )
        })
    })

    describe('restart', () => {
        it('resets the game', async () => {
            result = await initFramework()
            result!.game.start()

            result!.restart()

            const state = result!.game.getState()
            expect(state.gameStarted).toBe(false)
            expect(state.score).toBe(0)
        })
    })

    describe('start after game over', () => {
        it('generates a fresh puzzle and resets score before starting', async () => {
            result = await initFramework()
            result!.game.start()
            // Capture the first run's puzzle givens and score a placement
            const firstState = result!.game.getState()
            const firstGivens = firstState.grid.cells
                .map(row =>
                    row.map(c => (c.isGiven ? c.value : null)).join(',')
                )
                .join('|')
            // Place a number to make the score non-zero
            const emptyCell = firstState.grid.cells
                .map(
                    (row, r) =>
                        row
                            .map((c, col) => (c.isGiven ? null : { r, col }))
                            .filter(Boolean) as { r: number; col: number }[]
                )
                .flat()[0]
            if (emptyCell) {
                result!.game.selectCell(emptyCell.r, emptyCell.col)
                result!.game.placeNumber(1)
            }
            expect(result!.game.getState().score).toBeGreaterThan(0)

            await result!.endGame()
            expect(result!.game.getState().isGameOver).toBe(true)

            // Click Start again — BaseGame.start() clears a completed run
            // itself (fresh puzzle), so it must not reuse the ended run's
            // grid/score.
            result!.game.start()

            const state = result!.game.getState()
            expect(state.gameStarted).toBe(true)
            expect(state.isGameOver).toBe(false)
            expect(state.score).toBe(0)
            const newGivens = state.grid.cells
                .map(row =>
                    row.map(c => (c.isGiven ? c.value : null)).join(',')
                )
                .join('|')
            // The new puzzle should differ from the ended one (puzzle
            // generation is randomized, so a fresh puzzle is expected).
            expect(newGivens).not.toBe(firstGivens)
        })
    })

    describe('reset', () => {
        it('resets the game through the initializer restart', async () => {
            result = await initFramework()
            result!.game.start()

            result!.restart()

            const state = result!.game.getState()
            expect(state.gameStarted).toBe(false)
        })
    })

    describe('pause', () => {
        it('pauses and resumes through the game API', async () => {
            // Pause-button wiring moved to the SudokuScreen island (HPA-393);
            // the game lifecycle contract stays here (also used by the P key).
            result = await initFramework()
            if (!result) {
                throw new Error('framework init returned undefined')
            }
            result.game.start()

            result.game.pause()
            expect(result.game.getState().isPaused).toBe(true)

            result.game.resume()
            expect(result.game.getState().isPaused).toBe(false)
        })
    })

    describe('beforeunload warning', () => {
        it('calls preventDefault when a game is in progress, including when paused', async () => {
            result = await initFramework()
            result!.game.start()

            const activeEvent = new Event('beforeunload', { cancelable: true })
            const activePreventDefault = vi.spyOn(activeEvent, 'preventDefault')
            window.dispatchEvent(activeEvent)
            expect(activePreventDefault).toHaveBeenCalled()

            result!.game.pause()
            const pausedEvent = new Event('beforeunload', { cancelable: true })
            const pausedPreventDefault = vi.spyOn(pausedEvent, 'preventDefault')
            window.dispatchEvent(pausedEvent)
            expect(pausedPreventDefault).toHaveBeenCalled()
        })
    })

    describe('modal key guard', () => {
        // The sheet/reward dialogs are native <dialog open> elements: any
        // open dialog must own the keyboard — number placement, arrow
        // navigation and erase must never act beneath it (P is covered in
        // its own paused-game pair below). The gameplay cases run against a
        // RUNNING game with a live selection: the paused-state guard stays
        // out of the way, so these assert the dialog guard alone.
        function openDialog(): void {
            const dialog = document.createElement('dialog')
            dialog.setAttribute('open', '')
            document.body.appendChild(dialog)
        }

        function pressKey(key: string): void {
            document.dispatchEvent(new KeyboardEvent('keydown', { key }))
        }

        const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9']

        // Running game, centre cell selected — every arrow stays in-bounds.
        // Returns the narrowed handle so the assertions below carry no
        // non-null-assertion diagnostics on these lines.
        async function startRunningWithSelection() {
            const handle = await initFramework()
            if (!handle) {
                throw new Error('initializer returned undefined')
            }
            result = handle
            handle.game.start()
            handle.game.selectCell(4, 4)
            expect(handle.game.getState().isPaused).toBe(false)
            expect(handle.game.getState().grid.selectedCell).toEqual({
                row: 4,
                col: 4,
            })
            return handle
        }

        it('no dialog: every digit 1-9 places its number, arrows move the selection, Backspace/Delete clear', async () => {
            const handle = await startRunningWithSelection()
            const placeSpy = vi.spyOn(handle.game, 'placeNumber')
            const clearSpy = vi.spyOn(handle.game, 'clearSelectedCell')

            // Arrows first: each placement releases the selection, so the
            // arrow leg runs while the selection is still live.
            pressKey('ArrowUp')
            expect(handle.game.getState().grid.selectedCell).toEqual({
                row: 3,
                col: 4,
            })
            pressKey('ArrowDown')
            expect(handle.game.getState().grid.selectedCell).toEqual({
                row: 4,
                col: 4,
            })
            pressKey('ArrowLeft')
            expect(handle.game.getState().grid.selectedCell).toEqual({
                row: 4,
                col: 3,
            })
            pressKey('ArrowRight')
            expect(handle.game.getState().grid.selectedCell).toEqual({
                row: 4,
                col: 4,
            })

            for (const digit of DIGITS) {
                pressKey(digit)
            }
            for (const [index, digit] of DIGITS.entries()) {
                expect(placeSpy).toHaveBeenNthCalledWith(
                    index + 1,
                    Number(digit)
                )
            }

            pressKey('Backspace')
            pressKey('Delete')
            expect(clearSpy).toHaveBeenCalledTimes(2)
        })

        it('a dialog[open] present: the same keys do nothing', async () => {
            const handle = await startRunningWithSelection()
            const placeSpy = vi.spyOn(handle.game, 'placeNumber')
            const clearSpy = vi.spyOn(handle.game, 'clearSelectedCell')
            // The arrow handler's only mutation path is selectCell: spying
            // on it proves no arrow acted even though an unblocked
            // Up/Down/Left/Right round trip would land the selection back
            // on its starting cell.
            const selectSpy = vi.spyOn(handle.game, 'selectCell')

            openDialog()
            // Arrows first, asserted one at a time — only a per-arrow
            // check can prove none of them moved anything.
            for (const key of [
                'ArrowUp',
                'ArrowDown',
                'ArrowLeft',
                'ArrowRight',
            ]) {
                pressKey(key)
                expect(selectSpy).not.toHaveBeenCalled()
                expect(handle.game.getState().grid.selectedCell).toEqual({
                    row: 4,
                    col: 4,
                })
            }

            for (const key of [...DIGITS, 'Backspace', 'Delete']) {
                pressKey(key)
            }

            expect(selectSpy).not.toHaveBeenCalled()
            expect(placeSpy).not.toHaveBeenCalled()
            expect(clearSpy).not.toHaveBeenCalled()
            // The selection never moved and the run never paused.
            expect(handle.game.getState().grid.selectedCell).toEqual({
                row: 4,
                col: 4,
            })
            expect(handle.game.getState().isPaused).toBe(false)
        })

        it('paused game without a dialog: P resumes', async () => {
            const handle = await initFramework()
            if (!handle) {
                throw new Error('initializer returned undefined')
            }
            result = handle
            handle.game.start()
            handle.game.pause()

            pressKey('p')

            expect(handle.game.getState().isPaused).toBe(false)
        })

        it('paused game behind a dialog: P does nothing', async () => {
            const handle = await initFramework()
            if (!handle) {
                throw new Error('initializer returned undefined')
            }
            result = handle
            handle.game.start()
            handle.game.pause()
            const resumeSpy = vi.spyOn(handle.game, 'resume')

            openDialog()
            pressKey('p')
            pressKey('P')

            expect(resumeSpy).not.toHaveBeenCalled()
            expect(handle.game.getState().isPaused).toBe(true)
        })
    })
})
