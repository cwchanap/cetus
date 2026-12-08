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
    // record exists) or was fetched for Records (rule (b), see
    // recordsRefreshPending). A smaller best keeps the mark; a failed
    // refresh keeps the old data object and never clears it.
    const [staleBest, setStaleBest] = useState<{
        pendingScore: number
    } | null>(null)
    // The resolved best.data object last judged against the mark,
    // initialized to the object present when the mark is set: only a
    // DIFFERENT data object is fresh evidence and gets judged. Object
    // identity — not the loading flag — makes this work whether or not
    // React commits an intermediate loading render (a fast refresh can
    // batch loading+success into a single render).
    const lastJudgedRef = useRef<BestScoreResponse | undefined>(undefined)
    // Armed when the Records sheet is entered while the mark is set; it is
    // consumed only by a resolved error-free data object that arrives
    // while the sheet is open (rule (b)) — the sheet has then shown the
    // authoritative server state, so Start may trust it again even below
    // the pending score. A failed refresh leaves it armed so a later
    // Retry's success (still on the sheet) can clear the mark; leaving
    // the sheet before any resolution disarms it (see the sheet effect
    // below), so a later ordinary refresh is judged by rule (a) only.
    const [recordsRefreshPending, setRecordsRefreshPending] = useState(false)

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

    // Run-lifecycle observation — settlement and supersede in one effect
    // whose previous run is tracked in a ref. The settle is async adapter
    // state, not a send path, so an effect is the honest place for this
    // observation — batched arrivals ('saved' as the first observed
    // status) settle too.
    const prevRunRef = useRef<{
        phase: GamePhase
        result: GameSessionResult | null
    }>({ phase, result })
    useEffect(() => {
        const prev = prevRunRef.current
        prevRunRef.current = { phase, result }
        const saveStatus = result?.saveStatus
        const prevSave = prev.result?.saveStatus
        // Settlement: refresh the authoritative records once when the
        // run's save settles ('saved'/'unconfirmed' arrive with the
        // structured end event after the score POST resolves).
        if (
            (saveStatus === 'saved' || saveStatus === 'unconfirmed') &&
            prevSave !== saveStatus
        ) {
            refreshAll()
        }
        // Supersede: the finished run's save was still pending and the run
        // left 'finished' without settling (reset / play again — the
        // superseded run's settle event will never arrive). Re-baseline
        // the judgment at the data object present now, start the Records
        // rule clean, raise the threshold to the MAX pending score — a
        // smaller later pending must not lower it — and refresh
        // best-effort.
        const prevResult = prev.result
        if (
            prev.phase === 'finished' &&
            prevResult?.saveStatus === 'pending' &&
            (phase !== 'finished' || result === null)
        ) {
            lastJudgedRef.current = best.data
            setRecordsRefreshPending(false)
            setStaleBest(prevMark =>
                prevMark === null
                    ? { pendingScore: prevResult.score }
                    : {
                          pendingScore: Math.max(
                              prevMark.pendingScore,
                              prevResult.score
                          ),
                      }
            )
            refreshAll()
        }
    }, [phase, result, best, refreshAll])

    const { refresh: refreshBest } = best
    // Records entry refresh: the leaderboard refetches anyway through its
    // enabled flip in this same render (a refreshAll here would
    // double-fetch it — the handler-based entry used to get them batched
    // into one request), so only the best needs the explicit refresh.
    useEffect(() => {
        if (recordsOpen) {
            refreshBest()
        }
    }, [recordsOpen, refreshBest])

    // Stale-mark judgment: whenever the mark is set and a resolved
    // error-free best data object arrives that differs from the last
    // judged one (fresh evidence, independent of any committed loading
    // render), clear the mark iff (a) the value reaches the pending
    // score — the POST committed or a better record exists — or (b) the
    // Records rule is armed AND the sheet is open in this same committed
    // render — Back and a below-threshold resolution can land in one
    // batch, and the disarm effect below only schedules an update for the
    // next render, so the sheet state of this render is the source of
    // truth. Otherwise keep the mark. A failed refresh keeps the old data
    // object, so it is never judged.
    useEffect(() => {
        if (staleBest === null || !hasResolvedBest(best)) {
            return
        }
        if (best.data === lastJudgedRef.current) {
            return
        }
        lastJudgedRef.current = best.data
        const qualifies =
            (best.data.bestScore !== null &&
                best.data.bestScore >= staleBest.pendingScore) ||
            (recordsRefreshPending && recordsOpen)
        if (qualifies) {
            setRecordsRefreshPending(false)
            setStaleBest(null)
        }
    }, [best, staleBest, recordsRefreshPending, recordsOpen])

    // Rule (b) covers only a refresh that RESOLVES while the Records sheet
    // is open: leaving the sheet (Back, dismiss — any transition out)
    // before an error-free object arrived disarms it, so a later ordinary
    // refresh is judged by rule (a) only. When rule (b) already consumed
    // the flag (mark cleared on the sheet), the disarm is a no-op. One
    // effect on recordsOpen — leaving has several send paths (Back,
    // dismiss, a late finished/playAgain event) and watching the state
    // keeps them all covered.
    // shortcut: a Records entry while the POST is still in flight can
    // clear the mark below the pending score (rule (b) trusts the sheet's
    // authoritative view over verifying the POST) — accepted residual
    // limit.
    useEffect(() => {
        if (!recordsOpen) {
            setRecordsRefreshPending(false)
        } else if (staleBest !== null) {
            setRecordsRefreshPending(true)
        }
    }, [recordsOpen, staleBest])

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
