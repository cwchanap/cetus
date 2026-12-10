import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { GameSessionResult } from '@cetus/app-core'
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
import { SCORE_SETTLED_EVENT } from '@/lib/services/scoreSettled'
import type { GamePhase } from './sheetState'
import { SETTLE_FALLBACK_MS, useRunRecords } from './useRunRecords'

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

function boardResponse(): GameLeaderboardResponse {
  return { gameId: 'snake', gameName: 'Snake', leaderboard: [BOARD_ENTRY] }
}

/** A finished run result shaped like the session adapter's. */
function runResult(
  score: number,
  saveStatus?: GameSessionResult['saveStatus']
): GameSessionResult {
  return {
    score,
    stats: { finalScore: score, timeElapsed: 12, gameCompleted: true },
    saveStatus,
  }
}

interface RunProps {
  signedIn: boolean
  recordsOpen: boolean
  result: GameSessionResult | null
  phase: GamePhase
}

function renderRunRecords(
  client: RecordsClientMocks,
  props: RunProps = {
    signedIn: true,
    recordsOpen: false,
    result: null,
    phase: 'idle',
  }
) {
  const view = renderHook(
    (next: RunProps) =>
      useRunRecords({ gameId: GameID.SNAKE, client, ...next }),
    { initialProps: props }
  )
  // set() rerenders with the tracked current props plus a patch, so the
  // lifecycle effects always see a coherent {result, phase} pair.
  let current = props
  const set = (patch: Partial<RunProps>) => {
    current = { ...current, ...patch }
    view.rerender(current)
  }
  return { ...view, set }
}

/**
 * R40 settle intake through the same channel the pilots use: the wrapped
 * submitters dispatch `cetus:score-settled` when a submit promise settles
 * (success OR failure — including a superseded run's late save).
 */
function dispatchSettled(score: number, gameId: GameID = GameID.SNAKE) {
  return act(async () => {
    window.dispatchEvent(
      new CustomEvent(SCORE_SETTLED_EVENT, {
        detail: { gameId, score },
      })
    )
  })
}

describe('useRunRecords', () => {
  it('refreshes once when a settle is reported, never from the displayed result alone', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })
    expect(client.getBestScore).toHaveBeenCalledTimes(1)

    // Run 1: pending → saved — R40: the DISPLAYED status transition alone
    // never refreshes; settlement is tracked independently.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
    await act(async () => {})
    expect(client.getBestScore).toHaveBeenCalledTimes(1)

    // The settle report (cetus:score-settled from the wrapped submitter)
    // triggers exactly one authoritative refresh; the leaderboard half
    // stays inert while Records is closed.
    await dispatchSettled(20)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })
    expect(client.getLeaderboard).not.toHaveBeenCalled()

    // A re-committed identical settled result does not refresh again.
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
    await act(async () => {})
    expect(client.getBestScore).toHaveBeenCalledTimes(2)

    // Resetting a SETTLED run marks nothing and fetches nothing.
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(client.getBestScore).toHaveBeenCalledTimes(2)
    expect(h.result.current.startBest).toBe(5)

    // Run 2 settles 'unconfirmed': the settle path covers both outcomes.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'unconfirmed'), phase: 'finished' })
    await dispatchSettled(4)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
  })

  it('ignores settle events for another game', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    await dispatchSettled(20, GameID.MINE_GRID)
    await act(async () => {})
    expect(client.getBestScore).toHaveBeenCalledTimes(1)

    await dispatchSettled(20, GameID.SNAKE)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })
  })

  it('accepts a direct notifySettled call (Circuit Hacker path)', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    act(() => {
      h.result.current.notifySettled(42)
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })
  })

  it('a reset while the save is pending marks best stale, refreshes best-effort and forces the next baseline unknown', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // initial
    const d = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => d.promise) // reset refresh HELD
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Run 1 finishes provisionally (stalled save), then is reset
    // mid-save: the displayed result will never carry that run's settle,
    // so the reset itself refreshes best-effort and marks the best stale.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    expect(client.getBestScore).toHaveBeenCalledTimes(2)
    // The mark poisons the verdict: Start '—' and the capture unknown.
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // The refresh resolves with the committed 30 (≥ the pending 20):
    // the mark clears via (a) and the next capture trusts the fresh data.
    await act(async () => {
      d.resolve({ bestScore: 30 })
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(30)
    })
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 30,
    })
  })

  // R40 reviewer scenario: replay while 100 is saving → Records shows the
  // old best 10 → the 100 commits (settle reported) → the NEXT run saves
  // 50 → its Results must say Previous best 100, NOT New best.
  it('replay while 100 is saving: Records shows old 10, the 100 settles, the next 50 run is not a New best', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 10 }) // initial
      .mockResolvedValueOnce({ bestScore: 10 }) // reset refresh: POST uncommitted
      .mockResolvedValueOnce({ bestScore: 10 }) // Records entry: still uncommitted
      .mockResolvedValue({ bestScore: 100 }) // settle refresh: committed
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 10 })
    })

    // Run A finishes at 100 with the save still in flight; the player
    // replays (Play again) before it commits.
    h.set({ result: runResult(100, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // reset refresh resolves with the OLD 10
    // The mark holds: 10 < 100 and no settle was observed.
    expect(h.result.current.startBest).toBeNull()

    // Records opened while the POST is still pending: shows the old best
    // 10 and NEVER clears the mark.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 10 })
    })
    expect(h.result.current.startBest).toBeNull()
    h.set({ recordsOpen: false })

    // The 100 commits: the settle report clears the mark via (b) — the
    // refreshed best (100) also clears via (a).
    await dispatchSettled(100)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(100)
    })

    // Run B starts (baseline captured from the fresh authoritative 100),
    // finishes at 50 and saves: NOT a New best against the known 100.
    h.set({ result: runResult(50, 'pending'), phase: 'finished' })
    act(() => h.result.current.captureBaseline())
    const finished = runResult(50, 'saved')
    h.set({ result: finished, phase: 'finished' })
    expect(h.result.current.recordDisplay(finished)).toEqual({
      previousBest: 100,
      previousBestKind: 'known',
      isNewBest: false,
    })
  })

  // R40 (b): once a settle was observed for the marked runs, ANY later
  // resolved error-free best clears the mark — even below the threshold.
  it('an observed settle clears the mark with any later resolved best (10 below the pending 100)', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 10 }) // initial
      .mockResolvedValueOnce({ bestScore: 10 }) // reset refresh: old score
      .mockResolvedValueOnce({ bestScore: 15 }) // settle refresh: the 100 FAILED to save
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 10 })
    })

    h.set({ result: runResult(100, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // reset refresh resolves (old 10) — mark stays
    expect(h.result.current.startBest).toBeNull()

    // The superseded save settles (here: it failed — best stays 10→15);
    // the observed settle + any resolved best clears the mark.
    await dispatchSettled(100)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(15)
    })
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'known', value: 15 })
  })

  // The settle observation only counts when a resolved best ARRIVES after
  // it: an observed settle with a FAILED refresh keeps the mark.
  it('an observed settle with a FAILED refresh keeps the mark until a resolved best lands', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 10 }) // initial
      .mockResolvedValueOnce({ bestScore: 10 }) // reset refresh: old score
      .mockRejectedValueOnce(new Error('offline')) // settle refresh FAILS
      .mockResolvedValueOnce({ bestScore: 10 }) // Retry: resolved evidence
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 10 })
    })

    h.set({ result: runResult(100, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Settle observed, but its refresh FAILS: no resolved evidence yet.
    await dispatchSettled(100)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // The Retry's resolved 10 (< 100) clears via (b) — any value.
    act(() => {
      h.result.current.best.refresh()
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(10)
    })
  })

  // Fast GET / slow POST: the reset refresh lands BEFORE the POST commits
  // and returns the old, lower score — an UNOBSERVED settle keeps the
  // mark through below-threshold refreshes.
  it('fast GET / slow POST: the stale mark survives the stale reset refresh and clears on the observed settle', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial: best 5
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: POST uncommitted — OLD score
      .mockResolvedValue({ bestScore: 30 }) // settle refresh: committed
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // let the reset refresh resolve (old 5)
    // 5 < the pending 20 and nothing settled: the mark STAYS.
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // Run 2 saves and settles normally: the settle report triggers the
    // refresh that returns the committed 30 (≥ 20) — the mark clears.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await dispatchSettled(4)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(30)
    })
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 30,
    })
  })

  // Second pending replay: the threshold is the MAX over all pending
  // replays — 20 then 3 stays 20 (a GET returning 5 keeps the unobserved
  // mark; had the threshold dropped to 3, the same 5 would have cleared).
  // C1a: the smaller run's settle also must not SATISFY the mark — only
  // the marked run's own (or bigger) settle does.
  it('a second pending replay keeps the MAX threshold (20 then 3 → 20); the 3-run settle does not satisfy it', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh after PA1: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh after PA2: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // settle refresh (3-run): old score
      .mockResolvedValueOnce({ bestScore: 5 }) // settle refresh (20-run): clears via (b)
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Run 1: pending 20, reset mid-save.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Run 2: pending only 3 — the threshold must STAY 20: the same 5
    // would clear a 3 threshold, and it must not.
    h.set({ result: runResult(3, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(client.getBestScore).toHaveBeenCalledTimes(3)
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // C1a: the 3-point run's settle arrives — a settle from a different,
    // SMALLER run must not satisfy the 20 mark (the reviewer's
    // counterexample at threshold scale).
    await dispatchSettled(3)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // The marked run's own settle satisfies the mark (20 <= 20): the
    // refreshed 5 clears via (b).
    await dispatchSettled(20)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(5)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })
  })

  // C1a, the reviewer's counterexample verbatim: a 3-point run settling
  // while a 100-point save is pending does NOT clear the 100 mark — only
  // the 100's own settlement does.
  it('a 3-point run settling while a 100-point save is pending does NOT clear the 100 mark', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh after the 100-run: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // settle refresh (3-run): old score
      .mockResolvedValueOnce({ bestScore: 5 }) // settle refresh (100-run): clears via (b)
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // A 100-point save is pending and its run is reset (superseded):
    // the mark holds at 100, Start shows '—'.
    h.set({ result: runResult(100, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // A small 3-point run's save settles in the window: 3 < 100 — the
    // mark must survive.
    await dispatchSettled(3)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // The 100's own settlement satisfies the mark (100 <= 100) and the
    // refreshed resolved best clears it via (b).
    await dispatchSettled(100)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })
  })

  // Rule (a) has no Records bypass: an entry refresh that RESOLVES below
  // the pending score never clears an unobserved mark (the sheet's view
  // proves nothing about the uncommitted POST).
  it('Records entry while pending does NOT clear the mark (resolved below threshold keeps it)', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // entry refresh: authoritative old 5
      .mockResolvedValueOnce({ bestScore: 5 }) // settle refresh: still the old 5
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // reset refresh resolves (old 5)
    expect(h.result.current.startBest).toBeNull()

    // Records entry refreshes the best (display) and resolves with the
    // authoritative old 5 — the mark MUST stay (R40: no armed-entry rule).
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // Leaving keeps the mark; only the settle report + a resolved best
    // clear it.
    h.set({ recordsOpen: false })
    await dispatchSettled(20)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })
  })

  // A mark created while Records is ALREADY open behaves like any other:
  // entry alone (no transition while marked) clears nothing, and the
  // below-threshold resolutions keep it until a settle is observed.
  it('a mark created while Records is already open keeps through below-threshold resolutions', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // entry refresh (unmarked)
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // settle refresh: observed — clears
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Records opens UNMARKED: the entry refreshes the best.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })

    // The pending run is reset WHILE the sheet is open: the mark is
    // created without any entry transition.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // reset refresh resolves (old 5)
    // 5 < 20 and nothing settled: the mark stays.
    expect(h.result.current.startBest).toBeNull()

    h.set({ recordsOpen: false })
    // The settle report + the resolved best clear via (b).
    await dispatchSettled(20)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })
  })

  // A failed refresh keeps the old data object and is never judged: the
  // mark survives a FAILED entry refresh and even a Retry below the
  // threshold while no settle was observed.
  it('a FAILED entry refresh keeps the mark; a below-threshold Retry keeps it too (unobserved)', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockRejectedValueOnce(new Error('offline')) // entry refresh FAILS
      .mockResolvedValueOnce({ bestScore: 5 }) // Retry resolves: authoritative old 5
      .mockResolvedValueOnce({ bestScore: 5 }) // settle refresh: resolved evidence
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Records entry arms nothing (R40); the entry refresh FAILS.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // Retry resolves with the authoritative old 5 (< 20) — UNOBSERVED:
    // the mark stays even though the sheet showed the server state.
    act(() => {
      h.result.current.best.refresh()
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // The settle report + the next resolved best clear via (b).
    await dispatchSettled(20)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(5)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })
    h.set({ recordsOpen: false })
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'known', value: 5 })
  })

  // Overlap: Back and a below-threshold resolution land in the SAME
  // committed render — without a settle observation the ordinary
  // below-threshold refresh keeps the mark either way.
  it('Back and a below-threshold resolution in the same render keep the mark', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
    const d = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => d.promise) // Records-entry refresh HELD
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Records entry; the entry refresh is HELD.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })

    // One committed render carries BOTH the below-threshold resolution
    // and the sheet change (Back): resolving the held refresh schedules
    // the hook's setResult microtask first; the queued rerender runs
    // right after it, with the data update already pending on the fiber —
    // one render commits with the sheet closed.
    await act(async () => {
      d.resolve({ bestScore: 7 })
      queueMicrotask(() => h.set({ recordsOpen: false }))
    })

    // 7 < 20 and nothing settled: the mark survives.
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
  })

  // Parked overlap variant (S1): the sheet's entry refresh FAILS and the
  // Retry's below-threshold resolution lands in the SAME committed render
  // as Back — leaving Records never arms rule (b), so the unobserved mark
  // stays either way.
  it('FAILED entry refresh + Retry resolving below threshold + Back in the same render keep the mark', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockRejectedValueOnce(new Error('offline')) // entry refresh FAILS
      .mockResolvedValueOnce({ bestScore: 7 }) // Retry: authoritative old 7
      .mockResolvedValueOnce({ bestScore: 7 }) // settle refresh: clears via (b)
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Records entry; the entry refresh FAILS.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })

    // One committed render carries BOTH the Retry's below-threshold
    // resolution and Back (same queueMicrotask batching as the resolved
    // variant above).
    await act(async () => {
      queueMicrotask(() => {
        act(() => {
          h.result.current.best.refresh()
        })
        queueMicrotask(() => h.set({ recordsOpen: false }))
      })
    })

    // 7 < 20 and no settle was observed (Back disarms nothing): the mark
    // survives.
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // The mark is still live: the marked run's own settle + a resolved
    // best clear it via (b).
    await dispatchSettled(20)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(5)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(7)
    })
  })

  // Fix-round regression, restated under C1a: the reset re-baselines the
  // judgment at the PREVIOUSLY rendered object, but a held qualifying
  // resolution racing the reset refresh LOSES to the generation guard —
  // so the mark survives the reset render, a SMALLER run's settle must
  // not satisfy it, and only the MARKED run's own settle clears it.
  it('a held resolution racing a failing reset refresh keeps the mark; only the marked run settle clears it', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // initial
    const settleGet = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => settleGet.promise) // settle report refresh: HELD
    client.getBestScore.mockRejectedValueOnce(new Error('offline')) // reset refresh FAILS
    client.getBestScore.mockResolvedValueOnce({ bestScore: 7 }) // 4-run settle refresh: 7 < 25
    client.getBestScore.mockResolvedValueOnce({ bestScore: 7 }) // marked-run settle refresh: clears
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Run 1 settles (settle reported while its refresh is held); run 2
    // then goes pending and is reset in the SAME committed render the
    // held resolution lands in (the queueMicrotask rerender batches with
    // the pending data update into one render).
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
    h.set({ result: runResult(25, 'pending'), phase: 'finished' })
    await act(async () => {
      await dispatchSettled(20)
      settleGet.resolve({ bestScore: 30 })
      queueMicrotask(() => h.set({ result: null, phase: 'idle' }))
    })

    // The reset's own refresh fails, and the held 30 lost the generation
    // race against it — it never lands as data, so the 25 mark SURVIVES.
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // A smaller run (4) saves and settles in the window: its settle must
    // NOT satisfy the 25 mark (C1a), and the refreshed 7 < 25 keeps it.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await dispatchSettled(4)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // The MARKED run's own settle satisfies the mark (25 <= 25): the
    // next resolved best clears via (b).
    await dispatchSettled(25)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(5)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(7)
    })
  })

  // Fix-round-2 regression: the judgment in the reset render must use
  // the EFFECTIVE (raised) mark, not the old queued state — an existing
  // mark of 20 plus a reset of a pending 25 must judge the 22 landing
  // in the same render against 25 (staying marked), not against 20
  // (clearing while the 25-point save is unaccounted).
  it('a reset raising the threshold in the same render as a resolution judges against the raised mark (20 + reset of 25 → 22 stays)', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // initial
    const settleGet = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => settleGet.promise) // reset refresh of the 20-run: HELD
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // reset refresh of the 25-run: old score
    client.getBestScore.mockResolvedValueOnce({ bestScore: 25 }) // settle refresh of run 3: clears at 25
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Mark 20 exists: run 1 (pending 20) is reset mid-save; its reset
    // refresh is HELD in flight.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })

    // Run 2 goes pending at 25 and is reset in the SAME committed
    // render the held 22 resolution lands in.
    h.set({ result: runResult(25, 'pending'), phase: 'finished' })
    await act(async () => {
      settleGet.resolve({ bestScore: 22 })
      queueMicrotask(() => h.set({ result: null, phase: 'idle' }))
    })
    await act(async () => {}) // let the reset refresh resolve (old 5)

    // The 22 is judged against the RAISED threshold 25 — the mark
    // stays (judging against the old 20 would have cleared it).
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // The raised mark is still live: an observed settle OF THE MARKED
    // RUN (25 <= 25, C1a) whose refresh reaches 25 clears it via (a).
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await dispatchSettled(25)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(25)
    })
  })

  // Fix-round regression: a mark created and a below-threshold
  // resolution landing in ONE committed render (reset while Records
  // opens) — without a settle observation the resolution never clears.
  it('reset creating the first mark + Records entry in one render: a below-threshold resolution in that render keeps the mark', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // initial
    const settleGet = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => settleGet.promise) // run 1 settle refresh: HELD
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // entry refresh: authoritative old 5
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Run 1 settles (settle reported; its refresh is held); run 2 goes
    // pending at 25 and is reset WHILE Records opens — the FIRST mark
    // and the entry land in ONE committed render together with the held
    // below-threshold resolution.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
    h.set({ result: runResult(25, 'pending'), phase: 'finished' })
    await act(async () => {
      await dispatchSettled(20)
      settleGet.resolve({ bestScore: 7 })
      queueMicrotask(() =>
        h.set({ result: null, phase: 'idle', recordsOpen: true })
      )
    })

    // The 7 landed below the freshly created 25 mark with no NEW settle
    // observed (the reset reset the observation): the mark STAYS.
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // The entry refresh resolves below threshold too — still unobserved:
    // no clear.
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()
  })

  it('the reset refresh resolving with a qualifying score clears the mark — no later refresh needed', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 30 }) // reset refresh: the GET raced past the committed write
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    // The reset refresh resolves with the committed 30 (≥ 20): the
    // mark clears from that value alone and Start trusts it.
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(30)
    })
    expect(client.getBestScore).toHaveBeenCalledTimes(2)
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 30,
    })
  })

  it('startBest is the resolved bestScore — 0 included — and null for a guest', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 0 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(0)
    })

    // Guest: the private best is never fetched and the verdict is —.
    const guestClient = makeClient()
    const g = renderRunRecords(guestClient, {
      signedIn: false,
      recordsOpen: false,
      result: null,
      phase: 'idle',
    })
    await act(async () => {})
    expect(g.result.current.startBest).toBeNull()
    expect(guestClient.getBestScore).not.toHaveBeenCalled()
  })

  it('startBest is null while unresolved and when a failed refresh leaves stale data', async () => {
    const client = makeClient()
    const d = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => d.promise)
    const h = renderRunRecords(client)
    // In flight: no verdict yet.
    expect(h.result.current.startBest).toBeNull()

    await act(async () => {
      d.resolve({ bestScore: 120 })
    })
    expect(h.result.current.startBest).toBe(120)

    // A failed refresh keeps the stale data visible in Records but
    // never presents it as current on Start.
    client.getBestScore.mockRejectedValueOnce(new Error('offline'))
    act(() => {
      h.result.current.best.refresh()
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.best.data).toEqual({ bestScore: 120 })
    expect(h.result.current.startBest).toBeNull()
  })

  it('records entry refreshes the best once and lazy-loads the leaderboard once', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(1)
    })
    expect(client.getLeaderboard).not.toHaveBeenCalled()

    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(client.getLeaderboard).toHaveBeenCalledTimes(1)
    })
    // Exactly {gameId, limit} — the unscoped game-filtered query.
    expect(client.getLeaderboard.mock.calls[0][0]).toEqual({
      gameId: GameID.SNAKE,
      limit: 10,
    })

    // Closing Records disables the leaderboard; reopening fetches the
    // leaderboard again plus the second entry refresh of the best.
    h.set({ recordsOpen: false })
    await act(async () => {})
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getLeaderboard).toHaveBeenCalledTimes(2)
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
  })

  it('the baseline is captured once at actual start and never replaced by refreshes', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 120 }) // initial
      .mockResolvedValue({ bestScore: 30 }) // settle refresh
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(120)
    })

    // Before any capture: unknown baseline, never a record.
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
    expect(h.result.current.recordDisplay(null)).toEqual({
      previousBest: null,
      previousBestKind: 'unknown',
      isNewBest: false,
    })

    // Captured from the resolved best.
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 120,
    })

    // A reported settle refreshes the best — the captured baseline is
    // untouched, and the record line keeps the pre-run values (the
    // run's 150 beats the known 120 → New best).
    const finished = runResult(150, 'saved')
    h.set({ result: runResult(150, 'pending'), phase: 'finished' })
    h.set({ result: finished, phase: 'finished' })
    await dispatchSettled(150)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 30 })
    })
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 120,
    })
    expect(h.result.current.recordDisplay(finished)).toEqual({
      previousBest: 120,
      previousBestKind: 'known',
      isNewBest: true,
    })

    // Only the NEXT actual start re-captures — from the fresh data.
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 30,
    })
  })

  // R40 bounded fallback: a settle NEVER observed (event lost) is treated
  // as settled after SETTLE_FALLBACK_MS, so Start cannot show '—' forever.
  describe('settle fallback', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('after the fallback an unobserved mark clears from any resolved best', async () => {
      vi.useFakeTimers()
      const client = makeClient()
      client.getBestScore
        .mockResolvedValueOnce({ bestScore: 5 }) // initial
        .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
        .mockResolvedValueOnce({ bestScore: 5 }) // entry refresh BEFORE fallback: old score
        .mockResolvedValueOnce({ bestScore: 8 }) // FALLBACK refresh (C1c): clears
        .mockResolvedValueOnce({ bestScore: 8 }) // entry refresh AFTER the fallback
      const h = renderRunRecords(client)
      await act(async () => {})
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })

      h.set({ result: runResult(20, 'pending'), phase: 'finished' })
      h.set({ result: null, phase: 'idle' })
      await act(async () => {}) // reset refresh resolves (old 5)
      expect(h.result.current.startBest).toBeNull()

      // Before the fallback an unobserved below-threshold refresh keeps
      // the mark.
      h.set({ recordsOpen: true })
      await act(async () => {}) // entry refresh resolves 5 — unobserved
      expect(h.result.current.startBest).toBeNull()
      h.set({ recordsOpen: false })
      await act(async () => {})

      // Advance past the fallback: the unobserved settle counts as
      // settled; the next resolved best (8 < 20) clears via (b).
      act(() => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS + 1000)
      })
      h.set({ recordsOpen: true })
      await act(async () => {}) // entry refresh resolves 8
      await act(async () => {}) // judgment settles through
      expect(h.result.current.startBest).toBe(8)
    })

    // C1c: the fallback TRIGGERS the mark's refresh itself — a lost
    // settle event means the settle-driven refresh never ran, so without
    // this the settled flag would wait for an unrelated fetch to judge.
    it('the fallback fires the refresh: the settled mark judges its own refreshed best', async () => {
      vi.useFakeTimers()
      const client = makeClient()
      client.getBestScore
        .mockResolvedValueOnce({ bestScore: 5 }) // initial
        .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
        .mockResolvedValueOnce({ bestScore: 7 }) // FALLBACK refresh
      const h = renderRunRecords(client)
      await act(async () => {})

      h.set({ result: runResult(20, 'pending'), phase: 'finished' })
      h.set({ result: null, phase: 'idle' })
      await act(async () => {}) // reset refresh resolves (old 5)
      expect(h.result.current.startBest).toBeNull()
      expect(client.getBestScore).toHaveBeenCalledTimes(2)

      act(() => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS + 1000)
      })
      // The refresh was triggered BY the fallback (3rd call); its
      // resolved 7 (< 20) clears via (b) — settled observed.
      await act(async () => {})
      await act(async () => {})
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
      expect(h.result.current.startBest).toBe(7)
      act(() => h.result.current.captureBaseline())
      expect(h.result.current.baseline).toEqual({ status: 'known', value: 7 })
    })

    it('a settle observed before the fallback clears immediately on the next resolved best', async () => {
      vi.useFakeTimers()
      const client = makeClient()
      client.getBestScore
        .mockResolvedValueOnce({ bestScore: 5 }) // initial
        .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
        .mockResolvedValueOnce({ bestScore: 6 }) // settle refresh
      const h = renderRunRecords(client)
      await act(async () => {})
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })

      h.set({ result: runResult(20, 'pending'), phase: 'finished' })
      h.set({ result: null, phase: 'idle' })
      await act(async () => {})
      expect(h.result.current.startBest).toBeNull()

      // Observed settle + its resolved refresh: cleared well before the
      // fallback could fire.
      act(() => {
        window.dispatchEvent(
          new CustomEvent(SCORE_SETTLED_EVENT, {
            detail: { gameId: GameID.SNAKE, score: 20 },
          })
        )
      })
      await act(async () => {})
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
      expect(h.result.current.startBest).toBe(6)

      // The fallback timer was disarmed with the mark — advancing time
      // changes nothing.
      act(() => {
        vi.advanceTimersByTime(SETTLE_FALLBACK_MS * 2)
      })
      await act(async () => {})
      expect(h.result.current.startBest).toBe(6)
    })
  })
})
