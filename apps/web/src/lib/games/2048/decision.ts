import type { Game2048State } from '@cetus/games/2048/frameworkTypes'

/** A paused 2048 decision: win confirmation or a recoverable lockout. */
export type Game2048Decision = 'win' | 'stuck' | null

/**
 * Pure 2048 decision selector (HPA-1291): derive the choice from live active
 * state. An unacknowledged win wins first, then a stuck run with a legal
 * undo, otherwise none. Paused is intentionally ignored: the web host
 * recomputes after an acknowledgment even while the run stays paused.
 */
export function select2048Decision(
    state: Pick<Game2048State, 'isActive' | 'isGameOver' | 'won' | 'stuck'>,
    undoAvailable: boolean,
    acknowledged: boolean
): Game2048Decision {
    if (!state.isActive || state.isGameOver) {
        return null
    }
    if (state.won && !acknowledged) {
        return 'win'
    }
    if (state.stuck && undoAvailable) {
        return 'stuck'
    }
    return null
}
