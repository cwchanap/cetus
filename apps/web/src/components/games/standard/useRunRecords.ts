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
import {
    captureBestBaseline,
    hasResolvedBest,
    useGameRecords,
    type BestBaseline,
} from './useGameRecords'

type RunRecordsGame = Pick<BaseGame, 'getRunId' | 'on' | 'off'>

/**
 * Default bound for a pending save's freshness mark (see below). 120s:
 * this fallback is only for a LOST settle signal — a POST still in flight
 * is not dead, and expiring early would trust a stale best.
 */
const PENDING_SAVE_TIMEOUT_MS = 120_000

/** Failure codes produced only when the write was rejected before storage. */
function isDefinitelyRejectedSaveCode(
    code: GameSessionResult['saveCode']
): boolean {
    return (
        code === 'UNAUTHENTICATED' ||
        code === 'SCORE_CONTEXT_UNAVAILABLE' ||
        code === 'SCORE_REJECTED'
    )
}

export interface UseRunRecordsOptions {
    gameId: GameID
    signedIn: boolean
    /**
     * How long a tracked pending save may hide the best before its
     * freshness mark expires (the save stays outstanding for its late
     * settlement either way). Injectable for tests.
     */
    pendingSaveTimeoutMs?: number
    /** True only while the Records sheet is open (`sheet === 'records'`). */
    recordsOpen: boolean
    /** The current finished result; null while no run is finished. */
    result: GameSessionResult | null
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
    /** Increments once for every live or superseded save settlement. */
    saveSettledVersion: number
    /**
     * Call immediately before resetting/replaying a finished run. Event-time
     * tracking is required because reset changes the live runId before the
     * next render; a render-effect cannot reliably recover the old one.
     * Pending saves and unconfirmed saves without proof of rejection are
     * both uncertain enough to track.
     */
    trackPendingSave(): void
}

/**
 * Shared run-records lifecycle for the standard game shell (HPA-1293):
 * composes `useGameRecords` (the two `useRemoteData` calls) with the
 * per-run behaviors every standard island must reuse — baseline capture at
 * actual start, save-settlement tracking, the uncertain-save stale mark
 * (per-runId tracking, max-threshold judgment, rejection-proven removal),
 * the Start "best or —" freshness verdict and the derived Results record line.
 * The island keeps only its game-specific mapping (which gameId, sheet
 * state, result and live game) and calls trackPendingSave before reset.
 */
export function useRunRecords(
    options: UseRunRecordsOptions
): UseRunRecordsResult {
    const {
        gameId,
        signedIn,
        recordsOpen,
        result,
        game,
        client,
        pendingSaveTimeoutMs = PENDING_SAVE_TIMEOUT_MS,
    } = options

    // Records data: private best only while signed in, public leaderboard
    // only while the Records sheet is open.
    const { best, leaderboard, refreshAll } = useGameRecords({
        gameId,
        signedIn,
        leaderboardEnabled: recordsOpen,
        client,
    })
    const [saveSettledVersion, setSaveSettledVersion] = useState(0)

    // Pre-run best snapshot for the Results record line: taken at ACTUAL
    // start from the authoritative fetch — a successful null is a known
    // "no record yet" — and never replaced by post-submit values. Start
    // never waits for it.
    const [baseline, setBaseline] = useState<BestBaseline>({
        status: 'unknown',
    })

    // Save-settlement tracking across runs: 'saved'/'unconfirmed' settles
    // a save with one refreshAll. A reset can still leave the server
    // outcome uncertain: a pending save's late settlement is dropped from
    // the snapshot (the adapter rejects the superseded run's result), and
    // an unconfirmed network/code-less failure can commit after that one
    // settlement refresh. trackPendingSave marks either uncertain outcome
    // by runId — the threshold is the MAX pending score — and refreshes
    // best-effort. While any mark is set the Start best shows '—' and the
    // next baseline is 'unknown'. The mark clears ONLY when a resolved
    // error-free best refresh arrives with NEW data (see lastJudgedRef)
    // reaching at least the MAX pending score, when a tracked pending
    // save settles with proof of rejection (the end listener drops only
    // definitely rejected runIds and recomputes the MAX), or when a mark
    // outlives pendingSaveTimeoutMs (bounded fallback below — the score
    // POST has no deadline of its own, so an unsettled save must not hide
    // later records forever). A Records fetch below the pending score NEVER
    // clears the mark: it may predate the pending POST's commit. A failed
    // refresh keeps the old data object and is never judged.
    //
    // Two lifecycles are tracked separately: the freshness mark above
    // (pendingSaves: runId → score + tracking time) and the outstanding
    // settlements (outstandingSaves: pending runIds whose superseded 'end'
    // has not arrived yet). A qualifying best can clear the mark while its
    // POST is still in flight — the best is then usable immediately —
    // but the end listener stays attached until the settlement arrives,
    // so the late 'end' still refreshes Records (which may not yet show
    // the late-committed leaderboard row, even below the personal best).
    const [pendingSaves, setPendingSaves] = useState<
        ReadonlyMap<number, { score: number; trackedAt: number }>
    >(() => new Map())
    const [outstandingSaves, setOutstandingSaves] = useState<
        ReadonlySet<number>
    >(() => new Set())
    const pendingScore =
        pendingSaves.size === 0
            ? null
            : Math.max(
                  ...[...pendingSaves.values()].map(pending => pending.score)
              )
    const outstandingCount = outstandingSaves.size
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

    // Track a signed-in save whose server outcome is still uncertain
    // before the island resets the run. An unconfirmed NETWORK_ERROR, 5xx
    // or code-less failure is uncertain too: the acknowledgment was lost,
    // not necessarily the write. UNAUTHENTICATED, SCORE_CONTEXT_UNAVAILABLE
    // and SCORE_REJECTED prove rejection. Guests never fetch a best. A
    // 0-point save IS tracked: it commits as { bestScore: 0 } (0 >= 0 with
    // bestScore !== null clears the mark), and skipping it would lose the
    // late-settlement refresh — the next baseline would capture 'none'
    // instead of known 0. Negative scores can never become a best, so they
    // stay untracked.
    const trackPendingSave = useCallback(() => {
        const uncertainSave =
            result?.saveStatus === 'pending' ||
            (result?.saveStatus === 'unconfirmed' &&
                !isDefinitelyRejectedSaveCode(result.saveCode))
        if (
            result === null ||
            !uncertainSave ||
            !signedIn ||
            result.score < 0
        ) {
            return
        }
        lastJudgedRef.current = best.data
        const runId = game?.getRunId()
        if (typeof runId === 'number') {
            setPendingSaves(prev => {
                if (prev.get(runId)?.score === result.score) {
                    return prev
                }
                const next = new Map(prev)
                next.set(runId, { score: result.score, trackedAt: Date.now() })
                return next
            })
            if (result.saveStatus === 'pending') {
                setOutstandingSaves(prev => {
                    if (prev.has(runId)) {
                        return prev
                    }
                    const next = new Set(prev)
                    next.add(runId)
                    return next
                })
            }
        }
        refreshAll()
    }, [result, signedIn, best.data, game, refreshAll])

    // Refresh the authoritative records once the run's save settles
    // ('saved'/'unconfirmed' arrive with the structured end event after
    // the score POST resolves). The settle is async adapter state, not a
    // send path, so an effect is the honest place for this observation —
    // batched arrivals ('saved' as the first observed status) settle too.
    const saveStatus = result?.saveStatus
    const resultPending = saveStatus === 'pending'
    const prevSaveStatusRef = useRef(saveStatus)
    useEffect(() => {
        const prev = prevSaveStatusRef.current
        prevSaveStatusRef.current = saveStatus
        if (
            (saveStatus === 'saved' || saveStatus === 'unconfirmed') &&
            prev !== saveStatus
        ) {
            setSaveSettledVersion(version => version + 1)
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

    // Bounded fallback for a save that never settles: once a mark is
    // pendingSaveTimeoutMs old it stops hiding the best (the timed-out
    // save is NOT treated as confirmed — the mark simply expires) and
    // the authoritative best is refreshed. The runId stays in
    // outstandingSaves, so a settlement arriving after the deadline
    // still refreshes Records through the listener below.
    useEffect(() => {
        if (pendingSaves.size === 0) {
            return
        }
        let oldest = Infinity
        for (const pending of pendingSaves.values()) {
            oldest = Math.min(oldest, pending.trackedAt)
        }
        const delay = Math.max(0, oldest + pendingSaveTimeoutMs - Date.now())
        const timer = setTimeout(() => {
            setPendingSaves(prev => {
                let changed = false
                const next = new Map(prev)
                for (const [runId, pending] of prev) {
                    if (pending.trackedAt <= oldest) {
                        next.delete(runId)
                        changed = true
                    }
                }
                return changed ? next : prev
            })
            refreshAll()
        }, delay)
        return () => {
            clearTimeout(timer)
        }
    }, [pendingSaves, pendingSaveTimeoutMs, refreshAll])

    // Superseded-run settlement: the session adapter drops a stale run's
    // structured end wholesale, so the snapshot settle effect above never
    // refreshes records for a run the player already replayed past. This
    // listener catches exactly those ends (runId no longer current) and
    // stays attached while any settlement is outstanding — independently
    // of the freshness mark, which a qualifying best may already have
    // cleared — and already while the current result is still pending,
    // so it is registered BEFORE a replay click can reset (bumping the
    // live runId) ahead of the passive effect that the queued
    // outstanding-state update would otherwise attach it in. Every
    // superseded end retires its runId from the
    // outstanding set and refreshes Records. A superseded save whose failure
    // code proves rejection (UNAUTHENTICATED, SCORE_CONTEXT_UNAVAILABLE or
    // SCORE_REJECTED) will never land its score, so its runId is additionally
    // dropped from the tracked pending saves and the MAX recomputes.
    // Network/5xx/code-less failures stay tracked: they prove only that the
    // acknowledgment did not arrive, not that the write was rejected.
    // Live-run ends are ignored here: the snapshot effect owns their settle
    // refresh.
    useEffect(() => {
        if (
            !game ||
            (pendingScore === null && outstandingCount === 0 && !resultPending)
        ) {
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
                save?: {
                    success?: boolean
                    code?: GameSessionResult['saveCode']
                }
            }
            if (
                typeof payload.runId !== 'number' ||
                payload.runId === game.getRunId()
            ) {
                return
            }
            const supersededRunId = payload.runId
            setOutstandingSaves(prev => {
                if (!prev.has(supersededRunId)) {
                    return prev
                }
                const next = new Set(prev)
                next.delete(supersededRunId)
                return next
            })
            if (
                payload.save?.success !== true &&
                isDefinitelyRejectedSaveCode(payload.save?.code)
            ) {
                setPendingSaves(prev => {
                    if (!prev.has(supersededRunId)) {
                        return prev
                    }
                    const next = new Map(prev)
                    next.delete(supersededRunId)
                    return next
                })
            }
            setSaveSettledVersion(version => version + 1)
            refreshAll()
        }
        game.on('end', onGameEnd)
        return () => {
            game.off('end', onGameEnd)
        }
    }, [game, pendingScore, outstandingCount, resultPending, refreshAll])

    return {
        best,
        leaderboard,
        refreshAll,
        startBest,
        captureBaseline,
        baseline,
        recordDisplay,
        saveSettledVersion,
        trackPendingSave,
    }
}
