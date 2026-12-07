import { describe, expect, it } from 'vitest'
import { createMineGridProjector, IDLE_MINE_GRID_SNAPSHOT } from './projector'
import type { MineGridCell, MineGridState } from '@cetus/games/mine-grid/types'

function makeCell(overrides: Partial<MineGridCell> = {}): MineGridCell {
    return {
        hasMine: false,
        adjacentMines: 0,
        revealed: false,
        flagged: false,
        ...overrides,
    }
}

function makeState(
    board: MineGridCell[][],
    result: MineGridState['result'] = 'playing',
    isGameOver = false
): MineGridState {
    return {
        score: 0,
        timeRemaining: 300,
        isActive: false,
        isPaused: false,
        isGameOver,
        gameStarted: false,
        difficulty: 'medium',
        board,
        minesPlaced: false,
        revealedSafeCells: 0,
        flagsPlaced: board.flat().filter(cell => cell.flagged).length,
        incorrectFlagActions: 0,
        result,
    }
}

describe('createMineGridProjector', () => {
    it('keeps the idle snapshot free of correct flags', () => {
        expect(IDLE_MINE_GRID_SNAPSHOT.projected).toEqual({
            difficulty: 'medium',
            flagsPlaced: 0,
            revealedSafeCells: 0,
            correctFlags: 0,
        })
    })

    it('projects 0 correct flags while the run is playing', () => {
        const project = createMineGridProjector()
        const board = [
            [makeCell({ hasMine: true, flagged: true }), makeCell()],
            [makeCell({ hasMine: true, flagged: true }), makeCell()],
        ]

        expect(project(makeState(board, 'playing')).correctFlags).toBe(0)
    })

    it('counts hasMine && flagged cells once the result is terminal', () => {
        const board = [
            [
                makeCell({ hasMine: true, flagged: true }),
                makeCell({ flagged: true }),
            ],
            [makeCell({ hasMine: true }), makeCell()],
        ]

        for (const result of ['mine', 'cleared', 'timeout'] as const) {
            const project = createMineGridProjector()
            const projected = project(makeState(board, result))

            expect(projected.correctFlags).toBe(1)
        }
    })

    it('counts correct flags for a finished state still reporting result playing', () => {
        const project = createMineGridProjector()
        const board = [
            [
                makeCell({ hasMine: true, flagged: true }),
                makeCell({ flagged: true }),
            ],
        ]

        expect(project(makeState(board, 'playing', true)).correctFlags).toBe(1)
    })

    it('returns a stable reference while nothing changes and a new one when correctFlags changes', () => {
        const project = createMineGridProjector()
        const board = [[makeCell()]]

        const first = project(makeState(board, 'playing'))
        expect(project(makeState(board, 'playing'))).toBe(first)

        // Terminal without a correct flag yet: still no projected change.
        expect(project(makeState(board, 'timeout'))).toBe(first)

        const second = project(
            makeState([[makeCell({ hasMine: true, flagged: true })]], 'mine')
        )
        expect(second).not.toBe(first)
        expect(second.correctFlags).toBe(1)
        expect(
            project(
                makeState(
                    [[makeCell({ hasMine: true, flagged: true })]],
                    'mine'
                )
            )
        ).toBe(second)

        // Back to a fresh idle state: correctFlags resets to 0.
        const reset = project(makeState([[makeCell()]], 'playing'))
        expect(reset.correctFlags).toBe(0)
    })

    it('leaks neither the board nor hasMine into the projected value', () => {
        const project = createMineGridProjector()
        const projected = project(
            makeState([[makeCell({ hasMine: true, flagged: true })]], 'mine')
        )

        expect('hasMine' in projected).toBe(false)
        expect('board' in projected).toBe(false)
        expect(Object.keys(projected).sort()).toEqual([
            'correctFlags',
            'difficulty',
            'flagsPlaced',
            'revealedSafeCells',
        ])
    })
})
