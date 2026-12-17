import { useCallback } from 'react'
import { useRemoteData, type UseRemoteDataResult } from '@cetus/app-core'
import { createApiClient, type ApiClient } from '@cetus/api-client/api-client'
import type {
    BestScoreResponse,
    GameLeaderboardResponse,
    LeaderboardResponse,
} from '@cetus/shared/api-dto'
import type { GameID } from '@cetus/shared/games'
import { moveFocusOutOfSheetError } from './sheetFocus'

/** Same-origin client for the default (non-injected) records fetches. */
const defaultClient: Pick<ApiClient, 'getBestScore' | 'getLeaderboard'> =
    createApiClient()

/**
 * Immutable pre-run best snapshot for the Results record line (HPA-1293):
 * 'known' carries the authoritative prior best (0 included), 'none' is a
 * successfully resolved "no record yet", 'unknown' is everything else
 * (guest, unresolved, loading/stale, failed fetch) and never counts as a
 * record.
 */
export type BestBaseline =
    | { status: 'known'; value: number }
    | { status: 'none' }
    | { status: 'unknown' }

export interface UseGameRecordsOptions {
    gameId: GameID
    signedIn: boolean
    /** Default false — the island passes true only while Records is open. */
    leaderboardEnabled?: boolean
    /** Default 10. */
    leaderboardLimit?: number
    /** Injectable for tests; default is the same-origin client. */
    client?: Pick<ApiClient, 'getBestScore' | 'getLeaderboard'>
}

export interface UseGameRecordsResult {
    /** Enabled only when signedIn (the endpoint returns 401 for guests). */
    best: UseRemoteDataResult<BestScoreResponse>
    /** Public game-filtered leaderboard; guests included. */
    leaderboard: UseRemoteDataResult<GameLeaderboardResponse>
    refreshAll(): void
}

/** Narrow the leaderboard union to the game-filtered branch we query. */
function isGameLeaderboard(
    data: LeaderboardResponse
): data is GameLeaderboardResponse {
    return 'leaderboard' in data && Array.isArray(data.leaderboard)
}

/**
 * Records data layer for the standard shell (HPA-1293): exactly two
 * useRemoteData calls over the existing typed API client — the private
 * best only for a signed-in user, the public game-filtered leaderboard
 * only while the Records sheet is open. All loading / error / stale-data
 * behavior stays in useRemoteData; this hook adds no fetch state of its
 * own. getBestScore takes no signal today, so the best call relies on the
 * hook's generation guard (no API client change); the leaderboard forwards
 * the hook's signal. Keys carry the game and the auth identity — an
 * in-place sign-in/out invalidates both requests instead of serving data
 * fetched under the other identity.
 */
export function useGameRecords(
    options: UseGameRecordsOptions
): UseGameRecordsResult {
    const {
        gameId,
        signedIn,
        leaderboardEnabled = false,
        leaderboardLimit = 10,
        client = defaultClient,
    } = options

    const best = useRemoteData(
        () => client.getBestScore(gameId),
        ['records', 'best', gameId, signedIn],
        signedIn
    )

    const leaderboard = useRemoteData<GameLeaderboardResponse>(
        async signal => {
            const data = await client.getLeaderboard(
                { gameId, limit: leaderboardLimit },
                { signal }
            )
            if (!isGameLeaderboard(data)) {
                throw new Error('Unexpected leaderboard response shape')
            }
            return data
        },
        ['records', 'leaderboard', gameId, leaderboardLimit, signedIn],
        leaderboardEnabled
    )

    const { refresh: refreshBest } = best
    const { refresh: refreshLeaderboard } = leaderboard
    const refreshAll = useCallback(() => {
        moveFocusOutOfSheetError()
        refreshBest()
        refreshLeaderboard()
    }, [refreshBest, refreshLeaderboard])

    return { best, leaderboard, refreshAll }
}

/**
 * The freshness guard shared by the Start display and the baseline
 * capture: only a successfully resolved, non-loading, error-free result
 * carries an authoritative best — cached data from a failed or in-flight
 * fetch is stale and counts as unavailable.
 */
export function hasResolvedBest(
    best: UseRemoteDataResult<BestScoreResponse> | null
): best is UseRemoteDataResult<BestScoreResponse> & {
    data: BestScoreResponse
} {
    return (
        best !== null &&
        !best.loading &&
        best.error === null &&
        best.data !== undefined
    )
}

/**
 * Snapshot the authoritative best for the pre-run baseline: capture ONLY
 * a resolved result passing hasResolvedBest — a resolved null is a KNOWN
 * "no record yet" (a positive confirmed save may later be a New best,
 * unlike unknown), a resolved number (0 included) is that best, and
 * guests / unresolved / loading (stale) / failed fetches are 'unknown'.
 * Start never waits for this.
 */
export function captureBestBaseline(
    best: UseRemoteDataResult<BestScoreResponse> | null
): BestBaseline {
    if (!hasResolvedBest(best)) {
        return { status: 'unknown' }
    }
    return best.data.bestScore === null
        ? { status: 'none' }
        : { status: 'known', value: best.data.bestScore }
}
