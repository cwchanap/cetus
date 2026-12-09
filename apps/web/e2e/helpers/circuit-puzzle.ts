import { expect, type Page } from '@playwright/test'
import {
    generatePuzzle,
    type GeneratedPuzzle,
} from '@cetus/games/circuit-hacker/generator'
import {
    DIFFICULTY_CONFIGS,
    computeFinalScore,
    countRotatableTiles,
} from '@cetus/games/circuit-hacker/utils'
import type { Difficulty } from '@cetus/games/circuit-hacker/types'

/**
 * Deterministic Circuit Hacker puzzle solving for E2E (HPA-1293 fix round).
 *
 * The browser game draws its puzzle from `Math.random` at `startGame()`
 * time, so draws consumed by hydration before that point would desync a
 * draw-count-seeded PRNG. Instead BOTH sides use a constant-draw function:
 * the page gets it installed before navigation (`seedCircuitRandom`), and
 * the Node twin (`computeCircuitPuzzle`) temporarily installs the SAME
 * function on `Math.random` while calling the real `generatePuzzle`. Every
 * draw returning the same constant makes the generated puzzle identical on
 * both sides regardless of draw counts — the divergence gate inside
 * `solveCircuitPuzzle` fails the test loudly if they ever drift apart.
 *
 * CIRCUIT_SEED_VALUE was verified offline against the seeded click plan:
 * the Easy puzzle needs 8 real clicks (each `(target − current) mod 4`),
 * all cores power up exactly on the last click (no premature solve), and
 * no generator retry loop is triggered. Any other value must be re-verified
 * the same way before use.
 */

export type CircuitDifficulty = Difficulty

/** Logical pixel size of one circuit tile (setupPixiJS CELL_SIZE). */
export const CIRCUIT_CELL = 48

/** Constant every seeded Math.random draw returns (see header). */
export const CIRCUIT_SEED_VALUE = 0.09

/** Read-only projection of the live circuit model via the debug handle. */
export interface CircuitBoardState {
    rows: number
    cols: number
    orientations: number[][]
    locked: boolean[][]
    rotationsUsed: number
    isGameActive: boolean
    isGameOver: boolean
}

/** Read-only projection of the session's finished result, if any. */
export interface CircuitResultProjection {
    score: number
    saveStatus?: string
    title?: string
}

/** Install the seeded Math.random for every subsequent navigation. */
export function seedCircuitRandom(page: Page) {
    return page.addInitScript(value => {
        Math.random = () => value
    }, CIRCUIT_SEED_VALUE)
}

/**
 * Node twin of the page's puzzle: the real generator with the identical
 * seeded PRNG temporarily installed on `Math.random` (restored in finally).
 */
export function computeCircuitPuzzle(
    difficulty: CircuitDifficulty
): GeneratedPuzzle {
    const original = Math.random
    Math.random = () => CIRCUIT_SEED_VALUE
    try {
        return generatePuzzle(DIFFICULTY_CONFIGS[difficulty])
    } finally {
        Math.random = original
    }
}

/** The model's own final-score formula for a seeded solve. */
export function circuitFinalScore(
    puzzle: GeneratedPuzzle,
    secondsRemaining: number,
    rotationsUsed: number,
    difficulty: CircuitDifficulty
): number {
    return computeFinalScore({
        secondsRemaining,
        rotationsUsed,
        rotatableTileCount: countRotatableTiles(puzzle.grid),
        multiplier: DIFFICULTY_CONFIGS[difficulty].multiplier,
    })
}

/** Read the live board through the page's debug handle (null when absent). */
export async function circuitState(page: Page) {
    return page.evaluate(() => {
        const state = (
            window as unknown as {
                circuitHackerGame?: {
                    getGame?: () =>
                        | {
                              getState?: () =>
                                  | {
                                        rows: number
                                        cols: number
                                        rotationsUsed: number
                                        isGameActive: boolean
                                        isGameOver: boolean
                                        grid:
                                            | {
                                                  orientation: number
                                                  locked: boolean
                                              }[][]
                                            | undefined
                                    }
                                  | null
                                  | undefined
                          }
                        | null
                        | undefined
                }
            }
        ).circuitHackerGame
            ?.getGame?.()
            ?.getState?.()
        if (!state || !Array.isArray(state.grid) || state.grid.length === 0) {
            return null
        }
        return {
            rows: Number(state.rows),
            cols: Number(state.cols),
            orientations: state.grid.map(row =>
                row.map(tile => Number(tile.orientation))
            ),
            locked: state.grid.map(row =>
                row.map(tile => tile.locked === true)
            ),
            rotationsUsed: Number(state.rotationsUsed),
            isGameActive: state.isGameActive === true,
            isGameOver: state.isGameOver === true,
        }
    })
}

/** Read the session's finished result through the debug handle. */
export async function circuitResult(page: Page) {
    return page.evaluate(() => {
        const result = (
            window as unknown as {
                circuitHackerGame?: {
                    getResult?: () => CircuitResultProjection | null
                }
            }
        ).circuitHackerGame?.getResult?.()
        return result ? { ...result } : null
    })
}

/**
 * Visible viewport centre of a logical tile: computed from the canvas's
 * bounding rect, the tier's grid dimensions and the 48px logical grid,
 * minus the canvas's painted border (the same shape as the product's own
 * border-aware mapping math — the point under test is that THIS visible
 * position maps back to exactly that tile).
 */
export async function circuitTileCenter(
    page: Page,
    cell: { row: number; col: number },
    rows: number,
    cols: number
) {
    return page.evaluate(
        ({ cell, rows, cols, cellSize }) => {
            const canvas = document.querySelector(
                '#game-canvas-container canvas'
            )
            if (!(canvas instanceof HTMLElement)) {
                throw new Error('circuit canvas is not mounted')
            }
            const rect = canvas.getBoundingClientRect()
            const style = getComputedStyle(canvas)
            const borderLeft = parseFloat(style.borderLeftWidth) || 0
            const borderTop = parseFloat(style.borderTopWidth) || 0
            const borderRight = parseFloat(style.borderRightWidth) || 0
            const borderBottom = parseFloat(style.borderBottomWidth) || 0
            const scaleX =
                (rect.width - borderLeft - borderRight || 1) / (cols * cellSize)
            const scaleY =
                (rect.height - borderTop - borderBottom || 1) /
                (rows * cellSize)
            return {
                x:
                    rect.left +
                    borderLeft +
                    (cell.col * cellSize + cellSize / 2) * scaleX,
                y:
                    rect.top +
                    borderTop +
                    (cell.row * cellSize + cellSize / 2) * scaleY,
            }
        },
        { cell, rows, cols, cellSize: CIRCUIT_CELL }
    )
}

/**
 * Solve the seeded puzzle with REAL input: one click/tap per needed
 * rotation, at each tile's recomputed visible centre (so a HUD reflow
 * between clicks can never skew a later click). Between clicks the board
 * must stay unsolved — all cores power up exactly on the LAST click.
 * The Node twin and the live board must match orientation-for-orientation
 * before the first click; a mismatch fails with a divergence message
 * instead of solving the wrong board.
 *
 * `input` places the real event (mouse click / touch tap) at viewport
 * coordinates, keeping the helper input-method agnostic.
 */
export async function solveCircuitPuzzle(
    page: Page,
    puzzle: GeneratedPuzzle,
    input: (x: number, y: number) => Promise<void>,
    what = 'circuit solve'
): Promise<{ totalClicks: number; finalState: CircuitBoardState }> {
    const live = await circuitState(page)
    expect(live, `${what}: live board state`).not.toBeNull()
    const board = live as NonNullable<typeof live>
    const rows = puzzle.grid.length
    const cols = puzzle.grid[0].length
    expect(
        { rows: board.rows, cols: board.cols },
        `${what}: tier dimensions`
    ).toEqual({ rows, cols })
    // Divergence gate: the page consumed the SAME seeded PRNG as the Node
    // twin — orientations and locked tiles must match cell for cell.
    expect(
        board.orientations,
        `${what}: live board diverges from the seeded Node twin`
    ).toEqual(puzzle.grid.map(row => row.map(tile => tile.orientation)))
    expect(
        board.locked,
        `${what}: locked tiles diverge from the seeded Node twin`
    ).toEqual(puzzle.grid.map(row => row.map(tile => tile.locked)))

    // Click plan: every unlocked tile needs (target − current) mod 4
    // real clicks to reach its solution orientation.
    const steps: { row: number; col: number; clicks: number }[] = []
    let totalClicks = 0
    for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
            if (puzzle.grid[row][col].locked) {
                continue
            }
            const need =
                (puzzle.solutionOrientations[row][col] -
                    board.orientations[row][col] +
                    4) %
                4
            if (need > 0) {
                steps.push({ row, col, clicks: need })
                totalClicks += need
            }
        }
    }
    expect(
        totalClicks,
        `${what}: the seeded puzzle needs real clicks`
    ).toBeGreaterThan(0)

    let clicksDone = 0
    let state = board
    for (const step of steps) {
        for (let i = 0; i < step.clicks; i += 1) {
            const center = await circuitTileCenter(page, step, rows, cols)
            await input(center.x, center.y)
            clicksDone += 1
            const after = await circuitState(page)
            expect(
                after,
                `${what}: board state after click ${clicksDone}/${totalClicks}`
            ).not.toBeNull()
            state = after as NonNullable<typeof after>
            const lastClick = clicksDone === totalClicks
            expect(
                state.isGameOver,
                `${what}: premature solve after click ${clicksDone}/${totalClicks}`
            ).toBe(lastClick)
        }
    }
    expect(
        state.rotationsUsed,
        `${what}: every real click reached the model`
    ).toBe(totalClicks)
    expect(
        state.orientations,
        `${what}: final board matches the solution`
    ).toEqual(puzzle.solutionOrientations)
    return { totalClicks, finalState: state }
}
