// Sudoku renderer fluid-sizing contract (HPA-1292): the 9×9 board must
// size from its container — the legacy fixed 416px board overflowed 390px
// phones, and the shell's square host owns the size cap now.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { SudokuRenderer, createSudokuRendererConfig } from './SudokuRenderer'
import { appRoot } from '@/test/app-root'
import type { SudokuState } from '@cetus/games/sudoku/frameworkTypes'

function makeState(cells: Partial<SudokuState> = {}): SudokuState {
    return {
        grid: {
            cells: Array.from({ length: 9 }, (_, row) =>
                Array.from({ length: 9 }, (_, col) => ({
                    value: null,
                    isGiven: false,
                    isHighlighted: false,
                    isConflicting: false,
                    // The center cell carries a digit so the value render
                    // path is exercised once.
                    ...(row === 4 && col === 4 ? { value: 7 } : {}),
                }))
            ),
            selectedCell: null,
        },
        isPaused: false,
        ...cells,
    } as SudokuState
}

describe('SudokuRenderer fluid sizing', () => {
    let renderer: SudokuRenderer

    beforeEach(() => {
        document.body.innerHTML =
            '<div id="sudoku-container" style="width: 358px"></div>'
    })

    afterEach(() => {
        renderer?.destroy()
        document.body.innerHTML = ''
    })

    it('keeps no 416 (or any fixed board px) literal in the source', () => {
        const source = readFileSync(
            resolve(appRoot, 'src/lib/games/sudoku/SudokuRenderer.ts'),
            'utf-8'
        )
        expect(source).not.toContain('416')
        expect(source).not.toContain("style.width = '4")
        expect(source).not.toContain("style.height = '4")
    })

    it('renders the board fluidly: 100% width, no fixed height, square fraction cells', async () => {
        renderer = new SudokuRenderer(createSudokuRendererConfig())
        await renderer.initialize()

        renderer.render(makeState())

        const container = document.querySelector(
            '#sudoku-container'
        ) as HTMLElement
        const board = container.querySelector(
            ':scope > div > .grid'
        ) as HTMLElement
        expect(board).not.toBeNull()
        // The board tracks its container — never a fixed px size.
        expect(board.style.width).toBe('100%')
        expect(board.style.height).toBe('')
        expect(board.style.containerType).toBe('inline-size')
        expect(board.className).toContain('grid-cols-9')
        expect(board.className).toContain('grid-rows-9')
        expect(board.className).toContain('aspect-square')

        const cells = container.querySelectorAll<HTMLElement>('.sudoku-cell')
        expect(cells).toHaveLength(81)
        for (const cell of cells) {
            expect(cell.className).toContain('aspect-square')
            expect(cell.className).toContain('leading-none')
            expect(cell.className).toContain('text-[clamp(')
            expect(cell.className).not.toContain('text-lg')
            expect(cell.className).not.toContain('w-10')
            expect(cell.className).not.toContain('h-10')
        }
        expect(cells[4 * 9 + 4].textContent).toBe('7')
    })
})
