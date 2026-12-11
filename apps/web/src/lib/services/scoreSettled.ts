import type { GameID } from '@cetus/shared/games'
import type { ScoreData, ScoreSubmitter } from '@cetus/shared/scores'

/**
 * Score-settlement signal (HPA-1293 final review R40): the standard
 * shell's `useRunRecords` tracks save settlement independently of the
 * displayed session result, because a replayed run's late save never
 * reaches the adapter. Sources dispatch ONE window CustomEvent when the
 * submit promise settles (success OR failure); the hook listens keyed by
 * `gameId`.
 */
export const SCORE_SETTLED_EVENT = 'cetus:score-settled'

export interface ScoreSettledDetail {
    gameId: GameID
    score: number
}

/** Dispatch the settlement event for one settled score submission. */
export function dispatchScoreSettled(detail: ScoreSettledDetail): void {
    window.dispatchEvent(new CustomEvent(SCORE_SETTLED_EVENT, { detail }))
}

/**
 * Wrap an injected submitter so every settlement (resolve or reject)
 * dispatches `cetus:score-settled`. The original outcome passes through
 * untouched; the BaseGame pilots (Snake, Mine Grid) wrap the config's
 * `submitScore` with this so even a superseded run's save reports its
 * settlement.
 */
export function notifyScoreSettled(submit: ScoreSubmitter): ScoreSubmitter {
    return (data: ScoreData) => {
        const pending = submit(data)
        const report = () =>
            dispatchScoreSettled({ gameId: data.gameId, score: data.score })
        pending.then(report, report)
        return pending
    }
}
