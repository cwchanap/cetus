import type { BaseGameState } from '@cetus/games'
import type { GameSessionSnapshot } from '@cetus/app-core'
import type {
    MineGridDifficulty,
    MineGridState,
} from '@cetus/games/mine-grid/types'

export interface MineGridProjected {
    difficulty: MineGridDifficulty
    flagsPlaced: number
    revealedSafeCells: number
    /** Cells with `hasMine && flagged`, counted only once the run is terminal. */
    correctFlags: number
}

export const INITIAL_TIME = 300

/** Stable null-session default so SSR markup matches the legacy route. */
export const IDLE_MINE_GRID_SNAPSHOT: GameSessionSnapshot<MineGridProjected> = {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: {
        difficulty: 'medium',
        flagsPlaced: 0,
        revealedSafeCells: 0,
        correctFlags: 0,
    },
    result: null,
}

/**
 * Project the Mine Grid HUD fields with a stable reference for unchanged
 * values — the session adapter requires it to keep `useSyncExternalStore`
 * from notifying on every fresh `getState()` object. Correct flags are
 * read off the board only when the run is terminal (`result !== 'playing'`;
 * the terminal state-change can precede `isGameOver`), never derived from
 * flag actions.
 */
export function createMineGridProjector() {
    let cached: MineGridProjected = IDLE_MINE_GRID_SNAPSHOT.projected
    return (state: BaseGameState): MineGridProjected => {
        const mineGridState = state as MineGridState
        // Only a genuinely terminal result counts (the terminal
        // state-change can precede isGameOver); anything else — including
        // a foreign state without a board — projects 0.
        const correctFlags =
            mineGridState.result === 'cleared' ||
            mineGridState.result === 'mine' ||
            mineGridState.result === 'timeout'
                ? mineGridState.board.reduce(
                      (count, row) =>
                          count +
                          row.filter(cell => cell.hasMine && cell.flagged)
                              .length,
                      0
                  )
                : 0
        if (
            cached.difficulty !== mineGridState.difficulty ||
            cached.flagsPlaced !== mineGridState.flagsPlaced ||
            cached.revealedSafeCells !== mineGridState.revealedSafeCells ||
            cached.correctFlags !== correctFlags
        ) {
            cached = {
                difficulty: mineGridState.difficulty,
                flagsPlaced: mineGridState.flagsPlaced,
                revealedSafeCells: mineGridState.revealedSafeCells,
                correctFlags,
            }
        }
        return cached
    }
}
