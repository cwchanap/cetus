import { useEffect, useState } from 'react'
import type { GameSessionResult } from '@cetus/app-core'
import type { BaseGame, BaseGameStats } from '@cetus/games'

export interface VisitEntry {
    runId: number
    score: number
    stats: BaseGameStats
    saveStatus?: GameSessionResult['saveStatus']
    saveCode?: GameSessionResult['saveCode']
}

export interface UseVisitHistoryOptions {
    /** Live game whose current runId identifies the finished run. */
    game: Pick<BaseGame, 'getRunId'> | null
    /** Current finished result (provisional then settled), or null. */
    result: GameSessionResult | null
}

export interface UseVisitHistoryResult {
    /** Finished runs, newest first — one entry per runId. */
    visits: VisitEntry[]
    /** Highest visit score, or null (unknown → em dash) when no visit yet. */
    best: number | null
}

/**
 * Per-mount visit history for the standard shell (HPA-1291): records each
 * finished run once by its live runId and upserts the same run when the
 * structured end settles (so provisional + saved results never add a second
 * entry). It stays independent of remote best / baseline data; islands use
 * it for Records history and guest HUD Best.
 */
export function useVisitHistory({
    game,
    result,
}: UseVisitHistoryOptions): UseVisitHistoryResult {
    const [visits, setVisits] = useState<VisitEntry[]>([])
    const runId = game && result ? game.getRunId() : null

    useEffect(() => {
        if (!result || runId === null) {
            return
        }
        setVisits(prev => {
            const entry: VisitEntry = {
                runId,
                score: result.score,
                stats: result.stats,
                saveStatus: result.saveStatus,
                saveCode: result.saveCode,
            }
            const index = prev.findIndex(visit => visit.runId === runId)
            if (index === -1) {
                return [entry, ...prev]
            }
            const existing = prev[index]
            if (
                existing.score === entry.score &&
                existing.stats === entry.stats &&
                existing.saveStatus === entry.saveStatus &&
                existing.saveCode === entry.saveCode
            ) {
                return prev
            }
            const next = [...prev]
            next[index] = entry
            return next
        })
    }, [result, runId])

    const best = visits.reduce<number | null>(
        (max, visit) => (max === null || visit.score > max ? visit.score : max),
        null
    )
    return { visits, best }
}
