import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, type Mock } from 'vitest'
import type { UseRemoteDataResult } from '@cetus/app-core'
import type {
  ApiClient,
  ApiRequestOptions,
  LeaderboardQuery,
} from '@cetus/api-client/api-client'
import type {
  BestScoreResponse,
  GameLeaderboardResponse,
  LeaderboardResponse,
} from '@cetus/shared/api-dto'
import { GameID } from '@cetus/shared/games'
import { captureBestBaseline, useGameRecords } from './useGameRecords'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type RecordsClient = Pick<ApiClient, 'getBestScore' | 'getLeaderboard'>

type RecordsClientMocks = RecordsClient & {
  getBestScore: Mock<(gameId: GameID) => Promise<BestScoreResponse>>
  getLeaderboard: Mock<
    (
      query?: LeaderboardQuery,
      options?: ApiRequestOptions
    ) => Promise<LeaderboardResponse>
  >
}

function makeClient(): RecordsClientMocks {
  return {
    getBestScore: vi.fn<(gameId: GameID) => Promise<BestScoreResponse>>(),
    getLeaderboard:
      vi.fn<
        (
          query?: LeaderboardQuery,
          options?: ApiRequestOptions
        ) => Promise<LeaderboardResponse>
      >(),
  }
}

const BOARD_ENTRY = {
  rank: 1,
  name: 'Nova',
  username: 'nova',
  score: 220,
  created_at: '2026-01-01T00:00:00.000Z',
  image: null,
}

function boardResponse(
  entries: GameLeaderboardResponse['leaderboard'] = [BOARD_ENTRY]
): GameLeaderboardResponse {
  return { gameId: 'snake', gameName: 'Snake', leaderboard: entries }
}

function renderSignedIn(client: RecordsClient) {
  return renderHook(
    ({ enabled }: { enabled: boolean }) =>
      useGameRecords({
        gameId: GameID.SNAKE,
        signedIn: true,
        leaderboardEnabled: enabled,
        client,
      }),
    { initialProps: { enabled: false } }
  )
}

describe('useGameRecords', () => {
  it('never fetches the private best for a guest', async () => {
    const client = makeClient()
    renderHook(() =>
      useGameRecords({
        gameId: GameID.SNAKE,
        signedIn: false,
        leaderboardEnabled: false,
        client,
      })
    )
    await act(async () => {})

    expect(client.getBestScore).not.toHaveBeenCalled()
    expect(client.getLeaderboard).not.toHaveBeenCalled()
  })

  it('fetches the best once for a signed-in user and again on refreshAll', async () => {
    const client = makeClient()
    const d = deferred<BestScoreResponse>()
    client.getBestScore.mockReturnValueOnce(d.promise)
    const { result } = renderSignedIn(client)

    expect(client.getBestScore).toHaveBeenCalledTimes(1)
    expect(client.getBestScore).toHaveBeenCalledWith(GameID.SNAKE)
    expect(result.current.best.data).toBeUndefined()

    await act(async () => {
      d.resolve({ bestScore: 120 })
    })
    expect(result.current.best.data).toEqual({ bestScore: 120 })
    expect(result.current.best.error).toBeNull()

    act(() => {
      result.current.refreshAll()
    })
    expect(client.getBestScore).toHaveBeenCalledTimes(2)
    // The leaderboard is disabled here: refreshAll must not fetch it.
    expect(client.getLeaderboard).not.toHaveBeenCalled()
  })

  it('lazy-loads the leaderboard only when enabled, with exactly {gameId, limit} and a live signal', async () => {
    const client = makeClient()
    const d = deferred<LeaderboardResponse>()
    client.getLeaderboard.mockReturnValueOnce(d.promise)
    const { result, rerender } = renderSignedIn(client)

    expect(client.getLeaderboard).not.toHaveBeenCalled()

    rerender({ enabled: true })

    expect(client.getLeaderboard).toHaveBeenCalledTimes(1)
    const [query, options] = client.getLeaderboard.mock.calls[0]
    expect(query).toEqual({ gameId: GameID.SNAKE, limit: 10 })
    // No mode / competitionKey — the unscoped game-filtered leaderboard.
    expect(Object.keys(query ?? {}).sort()).toEqual(['gameId', 'limit'])
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    expect(options?.signal?.aborted).toBe(false)
    expect(result.current.leaderboard.data).toBeUndefined()

    await act(async () => {
      d.resolve(boardResponse())
    })
    expect(result.current.leaderboard.data).toEqual(boardResponse())
    expect(result.current.leaderboard.error).toBeNull()
  })

  it('invalidates and refetches the leaderboard when the auth identity changes in place', async () => {
    const client = makeClient()
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const { result, rerender } = renderHook(
      ({ signedIn }: { signedIn: boolean }) =>
        useGameRecords({
          gameId: GameID.SNAKE,
          signedIn,
          leaderboardEnabled: true,
          client,
        }),
      { initialProps: { signedIn: true } }
    )
    await waitFor(() => {
      expect(result.current.leaderboard.data).toEqual(boardResponse())
    })

    // Sign-out mid-session: the key changes, so the data fetched under the
    // old identity is discarded and the request re-runs.
    rerender({ signedIn: false })
    expect(result.current.leaderboard.data).toBeUndefined()
    await waitFor(() => {
      expect(client.getLeaderboard).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(result.current.leaderboard.data).toEqual(boardResponse())
    })
  })

  it('surfaces a leaderboard rejection as error with data undefined; refresh retries', async () => {
    const client = makeClient()
    const d = deferred<LeaderboardResponse>()
    client.getLeaderboard.mockReturnValueOnce(d.promise)
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const { result, rerender } = renderSignedIn(client)
    rerender({ enabled: true })

    const failure = new Error('offline')
    await act(async () => {
      d.reject(failure)
    })
    expect(result.current.leaderboard.error).toBe(failure)
    expect(result.current.leaderboard.data).toBeUndefined()
    expect(result.current.leaderboard.loading).toBe(false)

    act(() => {
      result.current.leaderboard.refresh()
    })
    expect(client.getLeaderboard).toHaveBeenCalledTimes(2)
    await waitFor(() => {
      expect(result.current.leaderboard.data).toEqual(boardResponse())
    })
    expect(result.current.leaderboard.error).toBeNull()
  })

  it('surfaces a best rejection as error; a failed refresh keeps the stale best and refresh retries', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 120 })
    client.getBestScore.mockRejectedValueOnce(new Error('offline'))
    client.getBestScore.mockResolvedValueOnce({ bestScore: 200 })
    const { result } = renderSignedIn(client)

    await waitFor(() => {
      expect(result.current.best.data).toEqual({ bestScore: 120 })
    })

    act(() => {
      result.current.best.refresh()
    })
    await waitFor(() => {
      expect(result.current.best.error).toBeInstanceOf(Error)
    })
    // The last good value survives the failed refetch — stale data stays
    // visible alongside the error, exactly like the leaderboard.
    expect(result.current.best.data).toEqual({ bestScore: 120 })
    expect(result.current.best.loading).toBe(false)

    // Refresh retries the fetch and recovers with the fresh value.
    act(() => {
      result.current.best.refresh()
    })
    expect(client.getBestScore).toHaveBeenCalledTimes(3)
    await waitFor(() => {
      expect(result.current.best.data).toEqual({ bestScore: 200 })
    })
    expect(result.current.best.error).toBeNull()
  })

  it('keeps stale leaderboard data alongside the error of a failed refresh', async () => {
    const client = makeClient()
    const first = boardResponse([{ ...BOARD_ENTRY, score: 10 }])
    client.getLeaderboard.mockResolvedValueOnce(first)
    client.getLeaderboard.mockRejectedValueOnce(new Error('offline'))
    const { result, rerender } = renderSignedIn(client)
    rerender({ enabled: true })

    await waitFor(() => {
      expect(result.current.leaderboard.data).toEqual(first)
    })

    act(() => {
      result.current.leaderboard.refresh()
    })
    await waitFor(() => {
      expect(result.current.leaderboard.error).toBeInstanceOf(Error)
    })
    // The last good value survives the failed refetch.
    expect(result.current.leaderboard.data).toEqual(first)
  })
})

describe('captureBestBaseline', () => {
  function bestResult(
    overrides: Partial<UseRemoteDataResult<BestScoreResponse>> = {}
  ): UseRemoteDataResult<BestScoreResponse> {
    return {
      data: undefined,
      loading: false,
      error: null,
      refresh: vi.fn(),
      ...overrides,
    }
  }

  it.each([
    [
      'known 0 stays a known 0 (never none/unknown)',
      bestResult({ data: { bestScore: 0 } }),
      { status: 'known', value: 0 },
    ],
    [
      'known 120 stays known 120',
      bestResult({ data: { bestScore: 120 } }),
      { status: 'known', value: 120 },
    ],
    [
      'a resolved null is a known no-record',
      bestResult({ data: { bestScore: null } }),
      { status: 'none' },
    ],
    ['guest null is unknown', null, { status: 'unknown' }],
    [
      'loading with a cached numeric best is unknown (stale rejected)',
      bestResult({ data: { bestScore: 42 }, loading: true }),
      { status: 'unknown' },
    ],
    [
      'error with a cached numeric best is unknown (stale rejected)',
      bestResult({ data: { bestScore: 42 }, error: new Error('offline') }),
      { status: 'unknown' },
    ],
    ['no data is unknown', bestResult(), { status: 'unknown' }],
  ])('%s', (_name, best, expected) => {
    expect(captureBestBaseline(best)).toEqual(expected)
  })
})
