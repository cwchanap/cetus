import { useCallback, useEffect, useRef, useState } from 'react'
import type { GameSessionResult, UseRemoteDataResult } from '@cetus/app-core'
import type { ApiClient } from '@cetus/api-client/api-client'
import type {
    BestScoreResponse,
    GameLeaderboardResponse,
} from '@cetus/shared/api-dto'
import type { GameID } from '@cetus/shared/games'
import {
    SCORE_SETTLED_EVENT,
    type ScoreSettledDetail,
} from '@/lib/services/scoreSettled'
import { resolveRecordDisplay, type RecordDisplay } from './recordDisplay'
import type { GamePhase } from './sheetState'
import {
    captureBestBaseline,
    hasResolvedBest,
    useGameRecords,
    type BestBaseline,
} from './useGameRecords'

export interface UseRunRecordsOptions {
    gameId: GameID
    signedIn: boolean
    /** True only while the Records sheet is open (`sheet === 'records'`). */
    recordsOpen: boolean
    /** The current finished result; null while no run is finished. */
    result: GameSessionResult | null
    /** The session phase the result belongs to. */
    phase: GamePhase
    /** Injectable for tests; default is the same-origin client. */
    client?: Pick<ApiClient, 'getBestScore' | 'getLeaderboard'>
}

export interface UseRunRecordsResult {
    best: UseRemoteDataResult<BestScoreResponse>
    leaderboard: UseRemoteDataResult<GameLeaderboardResponse>
    refreshAll(): void
    /**
     * Known fresh best for the Start sheet; null (→ '—') when guest,
     * unresolved, settle-pending-marked or no record. One freshness verdict
     * shared by the Start display and the capture — they can never disagree.
     */
    startBest: number | null
    /** Call at ACTUAL start, before the run begins; never replaced afterwards. */
    captureBaseline(): void
    /** The immutable pre-run baseline for the finished run (UNKNOWN until captured). */
    baseline: BestBaseline
    /** Convenience: resolveRecordDisplay(baseline, result). */
    recordDisplay(result: GameSessionResult | null): RecordDisplay
    /**
     * Report that a run's score submission SETTLED (success OR failure),
     * independent of the displayed result (R40) — a replayed run's save
     * never reaches the session adapter. Clearing the settle-pending mark
     * requires this observation (or the bounded fallback) so Start can
     * trust the next resolved best. A settle only SATISFIES the mark when
     * its score reaches the marked threshold (C1a) — a settle from a
     * different, smaller run must not clear a bigger pending save. Pilots
     * report through `cetus:score-settled` (Snake, Mine Grid via the
     * wrapped submitter; Circuit Hacker from init after saveGameScore
     * settles — this hook listens for that event).
     */
    notifySettled(score: number): void
}

/**
 * Bounded fallback (R40): a settle never observed (the window event lost,
 * an initializer without the reporting wrapper) is treated as settled
 * after this long, so Start cannot show '—' forever.
 *
 * 120s (not 30s): the fallback must only ever fire when the settle signal
 * was LOST — a POST still in flight is not dead, and firing early would
 * clear the pending mark on a stale best. 120s is far beyond any realistic
 * save round-trip (the settle event dispatches the moment the fetch
 * settles, success or failure), so a mark surviving this long really does
 * mean the event never arrives; Start showing '—' for two minutes in that
 * pathological window is the acceptable cost of never trusting a stale
 * best.
 */
export const SETTLE_FALLBACK_MS = 120_000

/**
 * Shared run-records lifecycle for the standard game shell (HPA-1293):
 * composes `useGameRecords` (the two `useRemoteData` calls) with the
 * per-run behaviors every standard island must reuse — baseline capture at
 * actual start, save-settlement tracking via `notifySettled` /
 * `cetus:score-settled`, the pending-save stale mark (max threshold +
 * settlement-independent clears, R40), the Start "best or —" freshness
 * verdict and the derived Results record line. The island keeps only its
 * game-specific mapping (which gameId, which sheet state, which result).
 */
export function useRunRecords(
    options: UseRunRecordsOptions
): UseRunRecordsResult {
    const { gameId, signedIn, recordsOpen, result, phase, client } = options

    // Records data: private best only while signed in, public leaderboard
    // only while the Records sheet is open.
    const { best, leaderboard, refreshAll } = useGameRecords({
        gameId,
        signedIn,
        leaderboardEnabled: recordsOpen,
        client,
    })

    // Pre-run best snapshot for the Results record line: taken at ACTUAL
    // start from the authoritative fetch — a successful null is a known
    // "no record yet" — and never replaced by post-submit values. Start
    // never waits for it.
    const [baseline, setBaseline] = useState<BestBaseline>({
        status: 'unknown',
    })

    // Settle-pending mark (R40): a reset while a save is still pending
    // never observes that save's settle through the DISPLAYED result (the
    // adapter drops the superseded run's late result), so the reset sets a
    // DETERMINISTIC mark — the MAX pending score over all pending replays
    // since the mark was set — and refreshes best-effort: while the mark
    // is set the Start best shows '—' and the next baseline is 'unknown' —
    // never a possibly outdated number. `settled` tracks whether a settle
    // was OBSERVED for the marked runs — via notifySettled
    // (cetus:score-settled), INDEPENDENT of the displayed result — or the
    // bounded fallback fired. The mark clears ONLY by
    //   (a) a resolved error-free best >= pendingScore, or
    //   (b) settled observed AND a later resolved error-free best arrives
    //       (any value).
    // Records entry alone never clears the mark — the sheet's view proves
    // nothing about the unobserved POST. A failed refresh keeps the old
    // data object and never clears anything.
    const [settlePending, setSettlePending] = useState<{
        pendingScore: number
        settled: boolean
    } | null>(null)
    // The resolved best.data object last judged against the mark,
    // initialized at mark time to the object rendered BEFORE the commit
    // that set the mark: only a DIFFERENT data object is fresh evidence
    // and gets judged (so a qualifying response landing in the same
    // commit as the reset is still judged). Object identity — not the
    // loading flag — makes this work whether or not React commits an
    // intermediate loading render (a fast refresh can batch
    // loading+success into a single render).
    const lastJudgedRef = useRef<BestScoreResponse | undefined>(undefined)

    const resolvedBest = signedIn ? best : null
    const currentBest = settlePending === null ? resolvedBest : null
    const startBest =
        hasResolvedBest(currentBest) && currentBest.data.bestScore !== null
            ? currentBest.data.bestScore
            : null

    const captureBaseline = () => {
        setBaseline(captureBestBaseline(currentBest))
    }

    const recordDisplay = (finished: GameSessionResult | null) =>
        resolveRecordDisplay(baseline, finished)

    // R40 settle intake (C1a): flip the mark's settled flag ONLY when the
    // settling score reaches the marked threshold — a settle from a
    // different, smaller run must not clear a bigger pending save (100
    // pending, a replayed 3-run settles: the mark stays). The threshold
    // comparison is `<=` on the mark: the mark's own score satisfies it.
    // The authoritative records still refresh on EVERY settle (the POST
    // just resolved, so the best may have changed — this is also the only
    // settle-driven refresh for a normally displayed run).
    const notifySettled = useCallback(
        (score: number) => {
            setSettlePending(current =>
                current === null ||
                current.settled ||
                current.pendingScore > score
                    ? current
                    : { ...current, settled: true }
            )
            refreshAll()
        },
        [refreshAll]
    )

    // The initializer dispatch (cetus:score-settled, keyed by gameId) is
    // the pilots' settle source; direct notifySettled calls (Circuit
    // Hacker) bypass this listener.
    useEffect(() => {
        const onSettled = (event: Event) => {
            const detail = (event as CustomEvent<ScoreSettledDetail>).detail
            if (detail?.gameId !== gameId) {
                return
            }
            notifySettled(detail.score)
        }
        window.addEventListener(SCORE_SETTLED_EVENT, onSettled)
        return () => {
            window.removeEventListener(SCORE_SETTLED_EVENT, onSettled)
        }
    }, [gameId, notifySettled])

    // Bounded fallback (C1c): an unobserved settle becomes settled after
    // SETTLE_FALLBACK_MS so Start cannot show '—' forever — and the mark's
    // refresh is TRIGGERED here too (a lost event means the settle-driven
    // refresh never ran; without this the settled flag would wait for an
    // unrelated fetch to judge against). Re-armed on every new unsettled
    // mark (a replay resets `settled`).
    useEffect(() => {
        if (settlePending === null || settlePending.settled) {
            return
        }
        const timer = window.setTimeout(() => {
            setSettlePending(current =>
                current === null || current.settled
                    ? current
                    : { ...current, settled: true }
            )
            refreshAll()
        }, SETTLE_FALLBACK_MS)
        return () => {
            window.clearTimeout(timer)
        }
    }, [settlePending, refreshAll])

    // ONE ordered lifecycle effect over the committed snapshot: the
    // PREVIOUS committed snapshot is kept in prevRef (updated at the END
    // of each run) and processed in this fixed order —
    //   1. Reset-while-pending: re-baseline the judgment at the object
    //      rendered BEFORE this commit (prev.bestData — a fresh response
    //      landing in the same commit as the reset is still judged),
    //      raise the threshold to the MAX pending score, reset the
    //      settled observation (the new replay's save has not settled
    //      yet) and refresh best-effort.
    //   2. Records entry: opening the sheet refreshes the best for
    //      DISPLAY — it never clears the mark by itself (R40: the
    //      sheet's view proves nothing about an unobserved POST); the
    //      resolved response is judged like any other under step 3.
    //   3. Judge: a resolved error-free best.data object different from
    //      the last judged one is fresh evidence (a failed refresh keeps
    //      the old data object and is never judged); clear the mark iff
    //      (a) the value reaches the pending score, or (b) a settle was
    //      observed (notifySettled / cetus:score-settled / fallback) and
    //      any resolved value arrives.
    const prevRef = useRef<{
        result: GameSessionResult | null
        phase: GamePhase
        recordsOpen: boolean
        bestData: BestScoreResponse | undefined
    }>({ result, phase, recordsOpen, bestData: best.data })
    const { refresh: refreshBest } = best
    useEffect(() => {
        const prev = prevRef.current
        const prevResult = prev.result
        // The EFFECTIVE mark for this run: `settlePending` is the state as
        // of the PREVIOUS committed render; a reset in this run raises it
        // and a judgment clear in this run drops it. The judgment must
        // evaluate against the mark THIS run produced — the queued state
        // update is invisible until the next render — so the new value is
        // committed to state at the END of the run.
        let effectiveMark = settlePending
        let markChanged = false
        // 1. Supersede: the finished run's save was still pending and the
        // run left 'finished' without settling (reset / play again — the
        // DISPLAYED result never carries that run's settle; the real
        // settlement arrives through notifySettled instead).
        if (
            prev.phase === 'finished' &&
            prevResult?.saveStatus === 'pending' &&
            (phase !== 'finished' || result === null)
        ) {
            lastJudgedRef.current = prev.bestData
            effectiveMark = {
                pendingScore: Math.max(
                    settlePending?.pendingScore ?? 0,
                    prevResult.score
                ),
                settled: false,
            }
            markChanged = true
            refreshAll()
        }
        // 2. Records entry refresh (display only — see the comment above).
        if (!prev.recordsOpen && recordsOpen) {
            refreshBest()
        }
        // 3. Judge fresh evidence against the EFFECTIVE mark.
        if (
            effectiveMark !== null &&
            hasResolvedBest(best) &&
            best.data !== lastJudgedRef.current
        ) {
            lastJudgedRef.current = best.data
            const qualifies =
                (best.data.bestScore !== null &&
                    best.data.bestScore >= effectiveMark.pendingScore) ||
                effectiveMark.settled
            if (qualifies) {
                effectiveMark = null
                markChanged = true
            }
        }
        // Commit this run's mark, then the snapshot for the next run.
        if (markChanged) {
            setSettlePending(effectiveMark)
        }
        prevRef.current = {
            result,
            phase,
            recordsOpen,
            bestData: best.data,
        }
    }, [
        phase,
        result,
        recordsOpen,
        best,
        settlePending,
        refreshAll,
        refreshBest,
    ])

    return {
        best,
        leaderboard,
        refreshAll,
        startBest,
        captureBaseline,
        baseline,
        recordDisplay,
        notifySettled,
    }
}
