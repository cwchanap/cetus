import type { GameSessionResult } from '@cetus/app-core'
import type { BestBaseline } from './useGameRecords'

/**
 * Derived record presentation for a finished run (HPA-1293): the previous
 * best comes ONLY from the immutable pre-run baseline, and "New best"
 * qualifies only for a confirmed positive save — unknown, pending,
 * unconfirmed, absent and zero-score results never qualify, and a saved
 * score merely EQUAL to the known best is not a New best either.
 */
export interface RecordDisplay {
    /** Known prior best (0 included); null when none or unknown. */
    previousBest: number | null
    previousBestKind: 'known' | 'none' | 'unknown'
    isNewBest: boolean
}

/** Shared fallback for an uncaptured baseline: never a record. */
export const UNKNOWN_BASELINE: BestBaseline = { status: 'unknown' }

export function resolveRecordDisplay(
    baseline: BestBaseline,
    result: Pick<GameSessionResult, 'score' | 'saveStatus'> | null
): RecordDisplay {
    return {
        previousBest: baseline.status === 'known' ? baseline.value : null,
        previousBestKind: baseline.status,
        isNewBest:
            result !== null &&
            result.saveStatus === 'saved' &&
            result.score > 0 &&
            (baseline.status === 'none' ||
                (baseline.status === 'known' && result.score > baseline.value)),
    }
}
