import { useEffect, useRef, useState } from 'react'
import type { GameSessionResult, UseRemoteDataResult } from '@cetus/app-core'
import type { ApiClient } from '@cetus/api-client/api-client'
import type {
    BestScoreResponse,
    GameLeaderboardResponse,
} from '@cetus/shared/api-dto'
import type { GameID } from '@cetus/shared/games'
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
     * unresolved, stale-marked or no record. One freshness verdict shared
     * by the Start display and the capture — they can never disagree.
     */
    startBest: number | null
    /** Call at ACTUAL start, before the run begins; never replaced afterwards. */
    captureBaseline(): void
    /** The immutable pre-run baseline for the finished run (UNKNOWN until captured). */
    baseline: BestBaseline
    /** Convenience: resolveRecordDisplay(baseline, result). */
    recordDisplay(result: GameSessionResult | null): RecordDisplay
}

/**
 * Shared run-records lifecycle for the standard game shell (HPA-1293):
 * composes `useGameRecords` (the two `useRemoteData` calls) with the
 * per-run behaviors every standard island must reuse — baseline capture at
 * actual start, save-settlement tracking, the pending-save stale mark
 * (max threshold + identity-judged clears + Records-entry rule armed on
 * entry / disarmed on leave), the Start "best or —" freshness verdict and
 * the derived Results record line. The island keeps only its game-specific
 * mapping (which gameId, which sheet state, which result).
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

    // Save-settlement tracking across runs: 'saved'/'unconfirmed' settles
    // a save with one refreshAll. A reset while the save is still pending
    // never sees that settle (the adapter drops the superseded run's late
    // result), so the reset sets a DETERMINISTIC stale mark — the MAX
    // pending score over all pending replays since the mark was set — and
    // refreshes best-effort: while the mark is set the Start best shows
    // '—' and the next baseline is 'unknown' — never a possibly outdated
    // number. The mark is cleared only when a resolved error-free best
    // refresh arrives with NEW data (see lastJudgedRef) that either
    // reaches at least the pending score (the POST committed, or a better
    // record exists) or was fetched for Records (rule (b), see the
    // Records transition in the lifecycle effect below). A smaller best
    // keeps the mark; a failed refresh keeps the old data object and
    // never clears it.
    const [staleBest, setStaleBest] = useState<{
        pendingScore: number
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
    // Armed when the Records sheet is ENTERED (false→true transition)
    // while the mark is set; consumed only by a resolved error-free data
    // object that arrives while the sheet is open (rule (b)) — the sheet
    // has then shown the authoritative server state, so Start may trust
    // it again even below the pending score. A failed refresh leaves it
    // armed so a later Retry's success (still on the sheet) can clear
    // the mark; leaving the sheet disarms it, so a later ordinary
    // refresh is judged by rule (a) only. A ref, not state: the arm and
    // the judgment of the SAME committed snapshot must agree — a response
    // landing in the commit that opens Records is judged with the rule
    // already armed (the old handler set its flag before any response
    // could be judged; state would lag one render behind).
    const recordsArmRef = useRef(false)

    const resolvedBest = signedIn ? best : null
    const currentBest = staleBest === null ? resolvedBest : null
    const startBest =
        hasResolvedBest(currentBest) && currentBest.data.bestScore !== null
            ? currentBest.data.bestScore
            : null

    const captureBaseline = () => {
        setBaseline(captureBestBaseline(currentBest))
    }

    const recordDisplay = (finished: GameSessionResult | null) =>
        resolveRecordDisplay(baseline, finished)

    // ONE ordered lifecycle effect over the committed snapshot: the
    // PREVIOUS committed snapshot is kept in prevRef (updated at the END
    // of each run) and processed in this fixed order —
    //   1. Reset-while-pending: re-baseline the judgment at the object
    //      rendered BEFORE this commit (prev.bestData — a fresh response
    //      landing in the same commit as the reset is still judged),
    //      start the Records rule clean, raise the threshold to the MAX
    //      pending score and refresh best-effort.
    //   2. Settle: pending → saved/unconfirmed on the same finished run
    //      refreshes the authoritative records exactly once; the mark
    //      then clears through step 4 when the refreshed best lands.
    //   3. Records transition: opening WHILE MARKED arms rule (b) and
    //      refreshes the best (the leaderboard refetches anyway through
    //      its enabled flip in this same render — a refreshAll here would
    //      double-fetch it); closing disarms. A mark created while the
    //      sheet is ALREADY open arms nothing: no entry happened while
    //      marked, so no unmarked entry may later clear the mark (R20).
    //   4. Judge: a resolved error-free best.data object different from
    //      the last judged one is fresh evidence (a failed refresh keeps
    //      the old data object and is never judged); clear the mark iff
    //      (a) the value reaches the pending score, or (b) the rule is
    //      armed AND the sheet is open in this same committed snapshot
    //      (Back and a below-threshold resolution can land in one batch).
    // shortcut: a Records entry while the POST is still in flight can
    // clear the mark below the pending score (rule (b) trusts the sheet's
    // authoritative view over verifying the POST) — accepted residual
    // limit.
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
        const saveStatus = result?.saveStatus
        let recordsArmed = recordsArmRef.current
        // The EFFECTIVE mark for this run: `staleBest` is the state as
        // of the PREVIOUS committed render; a reset in this run raises
        // it and a judgment clear in this run drops it. Steps 3 and 4
        // must judge against the mark THIS run produced — the queued
        // state update is invisible until the next render — so the new
        // value is committed to state at the END of the run.
        let effectiveMark = staleBest
        let markChanged = false
        // 1. Supersede: the finished run's save was still pending and the
        // run left 'finished' without settling (reset / play again — the
        // superseded run's settle event will never arrive).
        if (
            prev.phase === 'finished' &&
            prevResult?.saveStatus === 'pending' &&
            (phase !== 'finished' || result === null)
        ) {
            lastJudgedRef.current = prev.bestData
            recordsArmRef.current = false
            recordsArmed = false
            effectiveMark = {
                pendingScore: Math.max(
                    staleBest?.pendingScore ?? 0,
                    prevResult.score
                ),
            }
            markChanged = true
            refreshAll()
        } else if (
            (saveStatus === 'saved' || saveStatus === 'unconfirmed') &&
            prev.result?.saveStatus !== saveStatus
        ) {
            // 2. Settlement: the save settled ('saved'/'unconfirmed'
            // arrived with the structured end event after the score POST
            // resolved) — refresh the authoritative records once. The
            // settle is async adapter state, not a send path, so an
            // effect is the honest place for this observation — batched
            // arrivals ('saved' as the first observed status) settle too.
            refreshAll()
        }
        // 3. Records transition (arm + entry refresh on open, disarm on
        // leave — Back, dismiss, any transition out).
        if (!prev.recordsOpen && recordsOpen) {
            if (effectiveMark !== null) {
                recordsArmRef.current = true
                recordsArmed = true
            }
            refreshBest()
        } else if (prev.recordsOpen && !recordsOpen) {
            recordsArmRef.current = false
            recordsArmed = false
        }
        // 4. Judge fresh evidence against the EFFECTIVE mark.
        if (
            effectiveMark !== null &&
            hasResolvedBest(best) &&
            best.data !== lastJudgedRef.current
        ) {
            lastJudgedRef.current = best.data
            const qualifies =
                (best.data.bestScore !== null &&
                    best.data.bestScore >= effectiveMark.pendingScore) ||
                (recordsArmed && recordsOpen)
            if (qualifies) {
                recordsArmRef.current = false
                effectiveMark = null
                markChanged = true
            }
        }
        // Commit this run's mark, then the snapshot for the next run.
        if (markChanged) {
            setStaleBest(effectiveMark)
        }
        prevRef.current = {
            result,
            phase,
            recordsOpen,
            bestData: best.data,
        }
    }, [phase, result, recordsOpen, best, staleBest, refreshAll, refreshBest])

    return {
        best,
        leaderboard,
        refreshAll,
        startBest,
        captureBaseline,
        baseline,
        recordDisplay,
    }
}
