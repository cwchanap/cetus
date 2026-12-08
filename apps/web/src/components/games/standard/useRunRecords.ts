import { useCallback, useEffect, useRef, useState } from 'react'
import type { GameSessionResult, UseRemoteDataResult } from '@cetus/app-core'
import type { ApiClient } from '@cetus/api-client/api-client'
import type { BaseGame, GameEvent } from '@cetus/games'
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

type RunRecordsGame = Pick<BaseGame, 'getRunId' | 'on' | 'off'>

export interface UseRunRecordsOptions {
    gameId: GameID
    signedIn: boolean
    /** True only while the Records sheet is open (`sheet === 'records'`). */
    recordsOpen: boolean
    /** The current finished result; null while no run is finished. */
    result: GameSessionResult | null
    /** The session phase the result belongs to. */
    phase: GamePhase
    /** Live BaseGame whose runId/end events identify superseded saves. */
    game: RunRecordsGame | null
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
    /**
     * Call immediately before resetting/replaying a finished run. Event-time
     * tracking is required because reset changes the live runId before the
     * next render; a render-effect cannot reliably recover the old one.
     */
    trackPendingSave(): void
}

/**
 * Shared run-records lifecycle for the standard game shell (HPA-1293):
 * composes `useGameRecords` (the two `useRemoteData` calls) with the
 * per-run behaviors every standard island must reuse — baseline capture at
 * actual start, save-settlement tracking, the pending-save stale mark
 * (per-runId tracking, max-threshold judgment, failed-save removal), the
 * Start "best or —" freshness verdict and the derived Results record line.
 * The island keeps only its game-specific mapping (which gameId, sheet
 * state, result and live game) and calls trackPendingSave before reset.
 */
export function useRunRecords(
    options: UseRunRecordsOptions
): UseRunRecordsResult {
    const { gameId, signedIn, recordsOpen, result, game, client } = options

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
    // never sees that settle through the snapshot (the adapter drops the
    // superseded run's late result), so trackPendingSave marks the save
    // by runId — the threshold is the MAX pending score — and refreshes
    // best-effort. While any mark is set the Start best shows '—' and the
    // next baseline is 'unknown'. The mark clears ONLY when a resolved
    // error-free best refresh arrives with NEW data (see lastJudgedRef)
    // reaching at least the MAX pending score, or when every tracked
    // pending save has settled FAILED (the end listener drops failed
    // runIds and recomputes the MAX). A Records fetch below the pending
    // score NEVER clears the mark: it may predate the pending POST's
    // commit. A failed refresh keeps the old data object and is never
    // judged.
    const [pendingSaves, setPendingSaves] = useState<
        ReadonlyMap<number, number>
    >(() => new Map())
    const pendingScore =
        pendingSaves.size === 0 ? null : Math.max(...pendingSaves.values())
    // The resolved best.data object last judged against the mark,
    // initialized to the object present when the mark is set: only a
    // DIFFERENT data object is fresh evidence and gets judged. Object
    // identity — not the loading flag — makes this work whether or not
    // React commits an intermediate loading render (a fast refresh can
    // batch loading+success into a single render).
    const lastJudgedRef = useRef<BestScoreResponse | undefined>(undefined)

    const resolvedBest = signedIn ? best : null
    const currentBest = pendingScore === null ? resolvedBest : null
    const startBest =
        hasResolvedBest(currentBest) && currentBest.data.bestScore !== null
            ? currentBest.data.bestScore
            : null

    const captureBaseline = () => {
        setBaseline(captureBestBaseline(currentBest))
    }

    const recordDisplay = (finished: GameSessionResult | null) =>
        resolveRecordDisplay(baseline, finished)

    // Track a positive signed-in pending save before the island resets the
    // run. Guests never fetch a best, and a 0-point save can never clear
    // the mark against a null best (the judgment requires bestScore >=
    // pendingScore with bestScore !== null), so tracking either would
    // poison every later baseline.
    const trackPendingSave = useCallback(() => {
        if (
            result?.saveStatus !== 'pending' ||
            !signedIn ||
            result.score <= 0
        ) {
            return
        }
        lastJudgedRef.current = best.data
        const runId = game?.getRunId()
        if (typeof runId === 'number') {
            setPendingSaves(prev => {
                if (prev.get(runId) === result.score) {
                    return prev
                }
                const next = new Map(prev)
                next.set(runId, result.score)
                return next
            })
        }
        refreshAll()
    }, [result, signedIn, best.data, game, refreshAll])

    // Refresh the authoritative records once the run's save settles
    // ('saved'/'unconfirmed' arrive with the structured end event after
    // the score POST resolves). The settle is async adapter state, not a
    // send path, so an effect is the honest place for this observation —
    // batched arrivals ('saved' as the first observed status) settle too.
    const saveStatus = result?.saveStatus
    const prevSaveStatusRef = useRef(saveStatus)
    useEffect(() => {
        const prev = prevSaveStatusRef.current
        prevSaveStatusRef.current = saveStatus
        if (
            (saveStatus === 'saved' || saveStatus === 'unconfirmed') &&
            prev !== saveStatus
        ) {
            refreshAll()
        }
    }, [saveStatus, refreshAll])

    const { refresh: refreshBest } = best
    // Records entry refresh: the leaderboard refetches anyway through its
    // enabled flip in this same render (a refreshAll here would
    // double-fetch it), so only the best needs the explicit refresh. Entry
    // itself never clears the stale mark; a below-threshold resolution may
    // predate the pending POST's commit.
    useEffect(() => {
        if (recordsOpen) {
            refreshBest()
        }
    }, [recordsOpen, refreshBest])

    // Stale-mark judgment: a resolved error-free best data object different
    // from the last judged one is fresh evidence. Clear every pending mark
    // iff the value reaches the MAX pending score — the POST committed or
    // a better record exists. A below-threshold value keeps the mark even
    // when fetched for Records. A failed refresh keeps the old data object,
    // so it is never judged.
    useEffect(() => {
        if (pendingScore === null || !hasResolvedBest(best)) {
            return
        }
        if (best.data === lastJudgedRef.current) {
            return
        }
        lastJudgedRef.current = best.data
        if (
            best.data.bestScore !== null &&
            best.data.bestScore >= pendingScore
        ) {
            // The committed/better best covers every tracked pending save
            // (each at most the MAX), so the whole mark clears.
            setPendingSaves(new Map())
        }
    }, [best, pendingScore])

    // Superseded-run settlement: the session adapter drops a stale run's
    // structured end wholesale, so the snapshot settle effect above never
    // refreshes records for a run the player already replayed past. This
    // listener catches exactly those ends (runId no longer current). A
    // FAILED superseded save will never land its score, so its runId is
    // dropped from the tracked pending saves and the MAX recomputes: if
    // it was the maximum but a lower save is still pending, the mark
    // survives at the lower threshold until that save settles; it clears
    // outright only when no tracked save remains. Live-run ends are
    // ignored here: the snapshot effect owns their settle refresh.
    useEffect(() => {
        if (!game || pendingScore === null) {
            return
        }
        const onGameEnd = (event: GameEvent) => {
            const data = event.data
            if (
                !data ||
                typeof data.score !== 'number' ||
                typeof data.stats !== 'object' ||
                data.stats === null
            ) {
                return
            }
            const payload = data as {
                score: number
                runId?: number
                save?: { success?: boolean }
            }
            if (
                typeof payload.runId !== 'number' ||
                payload.runId === game.getRunId()
            ) {
                return
            }
            if (payload.save?.success !== true) {
                const failedRunId = payload.runId
                setPendingSaves(prev => {
                    if (!prev.has(failedRunId)) {
                        return prev
                    }
                    const next = new Map(prev)
                    next.delete(failedRunId)
                    return next
                })
            }
            refreshAll()
        }
        game.on('end', onGameEnd)
        return () => {
            game.off('end', onGameEnd)
        }
    }, [game, pendingScore, refreshAll])

    return {
        best,
        leaderboard,
        refreshAll,
        startBest,
        captureBaseline,
        baseline,
        recordDisplay,
        trackPendingSave,
    }
}
