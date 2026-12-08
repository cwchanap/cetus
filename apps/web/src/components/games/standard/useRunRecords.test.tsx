import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, type Mock } from 'vitest'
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
import type { GamePhase } from './sheetState'
import { useRunRecords } from './useRunRecords'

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

describe('useRunRecords', () => {
  it('refreshes once when the save settles (saved or unconfirmed), never on a settled reset', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })
    expect(client.getBestScore).toHaveBeenCalledTimes(1)

    // Run 1: pending → saved — exactly one settle refresh; the
    // leaderboard half stays inert while Records is closed.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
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

    // Run 2 settles 'unconfirmed': the settle path covers both
    // outcomes.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'unconfirmed'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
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
    // mid-save: the settle event will never arrive, so the reset
    // itself refreshes best-effort and marks the best stale.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    expect(client.getBestScore).toHaveBeenCalledTimes(2)
    // The mark poisons the verdict: Start '—' and the capture unknown.
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // The refresh resolves with the committed 30 (≥ the pending 20):
    // the mark clears and the next capture trusts the fresh data.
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

  // Fast GET / slow POST: the reset refresh lands BEFORE the POST
  // commits and returns the old, lower score — the reference-free stale
  // mark must survive it and only clear once a refresh reaches the
  // pending score.
  it('fast GET / slow POST: the stale mark survives the stale reset refresh and clears on a later qualifying refresh', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial: best 5
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: POST uncommitted — OLD score
      .mockResolvedValue({ bestScore: 30 }) // run 2 settle: committed
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // let the reset refresh resolve (old 5)
    // 5 < the pending 20: the mark STAYS.
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // Run 2 saves and settles normally: the settle refresh returns the
    // committed 30 (≥ 20) — the mark clears.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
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
  // replays — 20 then 3 stays 20 (a GET returning 5 keeps the mark; one
  // returning 20 clears it).
  it('a second pending replay keeps the MAX threshold (20 then 3 → 20)', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh after PA1: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh after PA2: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // settle of run 3: 5 < 20 — keeps the mark
      .mockResolvedValue({ bestScore: 20 }) // settle of run 4: 20 ≥ 20 — clears
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Run 1: pending 20, reset mid-save.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Run 2: pending only 3 — the threshold must STAY 20.
    h.set({ result: runResult(3, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(client.getBestScore).toHaveBeenCalledTimes(3)
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    // Run 3 settles: its GET also returns 5 < 20 — kept.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Run 4 settles: its GET returns 20 ≥ 20 — the mark clears.
    h.set({ result: runResult(25, 'pending'), phase: 'finished' })
    h.set({ result: runResult(25, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(5)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(20)
    })
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 20,
    })
  })

  // Rule (b) requires the refresh to RESOLVE while the Records sheet is
  // open: leaving after a FAILED entry refresh disarms it — a later
  // ordinary below-threshold refresh keeps the mark.
  it('Records entry with a failed refresh + leave: a later below-threshold settle keeps the mark', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockRejectedValueOnce(new Error('offline')) // Records-entry refresh FAILS
      .mockResolvedValueOnce({ bestScore: 7 }) // run 2 settle: ordinary refresh, 7 < 20
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Mark set.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // let the reset refresh resolve (old 5)
    expect(h.result.current.startBest).toBeNull()

    // Records entry arms the rule; the entry refresh FAILS: the mark
    // must stay.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // Leave WITHOUT a successful resolution: the rule disarms.
    h.set({ recordsOpen: false })

    // Run 2 settles normally: its settle refresh is now an ORDINARY
    // refresh (rule (a) only) and returns 7 < the pending 20 — the
    // mark must stay (had the flag stayed armed, rule (b) would have
    // cleared).
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {}) // let the settle refresh resolve + judge
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
  })

  // The mark survives a FAILED entry refresh — it clears only when a
  // RESOLVED error-free object lands (here via the sheet's Retry, rule
  // (b)).
  it('Records entry with a failed refresh keeps the mark until a Retry succeeds', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockRejectedValueOnce(new Error('offline')) // Records-entry refresh FAILS
      .mockResolvedValueOnce({ bestScore: 5 }) // Retry resolves: authoritative old 5
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Records entry arms the rule; the entry refresh FAILS.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // Retry resolves with the authoritative old 5 — rule (b): the
    // sheet has shown the server state, so the mark clears even below
    // the pending 20.
    act(() => {
      h.result.current.best.refresh()
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })

    // The next capture trusts the authoritative value again.
    h.set({ recordsOpen: false })
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 5,
    })
  })

  // Overlap: Back and a below-threshold resolved best land in the SAME
  // committed render — the judging effect still sees the armed flag (the
  // disarm effect only schedules an update for the next render), so
  // rule (b) must consult the sheet state of that render. Records is
  // closed there, so the ordinary below-threshold refresh keeps the
  // mark.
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

    // Records entry arms the rule; the entry refresh is HELD.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })

    // One committed render carries BOTH the below-threshold
    // resolution and the sheet change (Back): resolving the held
    // refresh schedules the hook's setResult microtask first; the
    // queued rerender runs right after it, with the data update
    // already pending on the fiber — one render commits with the
    // sheet closed and the flag still armed (the disarm effect has
    // not run yet).
    await act(async () => {
      d.resolve({ bestScore: 7 })
      queueMicrotask(() => h.set({ recordsOpen: false }))
    })

    // The sheet-closed ordinary refresh must NOT clear via rule (b).
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
  })

  // Fix-round regression: the reset re-baselines the judgment at the
  // PREVIOUSLY rendered object, so a fresh qualifying resolution landing
  // in the SAME committed render as the reset is still judged — even
  // though the reset's own best-effort refresh then FAILS.
  it('a qualifying resolution landing in the reset render clears the mark even though the reset refresh fails', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // initial
    const settleGet = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => settleGet.promise) // run 1 settle refresh: HELD
    client.getBestScore.mockRejectedValueOnce(new Error('offline')) // reset refresh FAILS
    client.getBestScore.mockResolvedValueOnce({ bestScore: 7 }) // run 2 settle: 7 < 25
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Run 1 settles while its refresh is still in flight; run 2 then
    // goes pending and is reset in the SAME committed render the held
    // resolution lands in (the queueMicrotask rerender batches with the
    // pending data update into one render).
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
    h.set({ result: runResult(25, 'pending'), phase: 'finished' })
    await act(async () => {
      settleGet.resolve({ bestScore: 30 })
      queueMicrotask(() => h.set({ result: null, phase: 'idle' }))
    })

    // The reset's own refresh fails — it must not resurrect anything:
    // the 30 that landed with the reset already cleared the mark.
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    // Proof the mark is gone: a later ORDINARY below-threshold refresh
    // (7 < the pending 25) is trusted again.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(7)
    })
  })

  // Fix-round regression: the entry transition is processed BEFORE the
  // judgment in the same committed render, so a below-threshold response
  // landing in the commit that opens Records is judged with rule (b)
  // ALREADY armed — clearing the mark even though the entry refresh
  // itself then fails (the old handler armed its flag before any
  // response could be judged).
  it('Records entry and a below-threshold resolution in one render clear via rule (b) even though the entry refresh fails', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // initial
    const resetGet = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => resetGet.promise) // reset refresh: HELD
    client.getBestScore.mockRejectedValueOnce(new Error('offline')) // entry refresh FAILS
    client.getBestScore.mockResolvedValueOnce({ bestScore: 6 }) // later settle: 6 < 20
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Mark set; the reset refresh is still in flight when Records opens.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    expect(h.result.current.startBest).toBeNull()

    // ONE committed render carries the below-threshold resolution AND
    // the Records entry.
    await act(async () => {
      resetGet.resolve({ bestScore: 7 })
      queueMicrotask(() => h.set({ recordsOpen: true }))
    })

    // The entry refresh fails — the mark must already be gone.
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    h.set({ recordsOpen: false })
    // Proof the mark is gone: a later ORDINARY below-threshold refresh
    // (6 < the pending 20) is trusted again.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(6)
    })
  })

  // The other half of the overlap: when the response landing in the
  // entry commit is the FAILED one, nothing is judged (a failed refresh
  // keeps the old data object) and the mark survives — even with the
  // entry refresh failing too and a later below-threshold settle.
  it('Records entry overlapping a FAILED resolution keeps the mark', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // initial
    const resetGet = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => resetGet.promise) // reset refresh: HELD
    client.getBestScore.mockRejectedValueOnce(new Error('offline')) // entry refresh FAILS
    client.getBestScore.mockResolvedValueOnce({ bestScore: 7 }) // later settle: 7 < 20
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    expect(h.result.current.startBest).toBeNull()

    // ONE committed render carries the FAILED resolution AND the
    // Records entry: no resolved error-free evidence — no clear.
    await act(async () => {
      resetGet.reject(new Error('offline'))
      queueMicrotask(() => h.set({ recordsOpen: true }))
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    h.set({ recordsOpen: false })
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    // The later below-threshold settle keeps the mark.
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
  })

  // Fix-round regression: a mark created while Records is ALREADY open
  // arms nothing (no entry transition happened while marked), so a
  // later below-threshold ordinary refresh keeps the mark (R20).
  it('a mark created while Records is already open is not armed — a later below-threshold refresh keeps it', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // entry refresh (unmarked — no arm)
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockResolvedValueOnce({ bestScore: 7 }) // later settle: 7 < 20
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Records opens UNMARKED: the entry refreshes but arms nothing.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })

    // The pending run is reset WHILE the sheet is open: the mark is
    // created without any entry transition.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // let the reset refresh resolve (old 5)
    // 5 < 20 and rule (b) was never armed: the mark stays.
    expect(h.result.current.startBest).toBeNull()

    h.set({ recordsOpen: false })
    // A later ordinary below-threshold settle keeps the mark too.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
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
    client.getBestScore.mockResolvedValueOnce({ bestScore: 25 }) // later settle: clears at 25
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

    // The raised mark is still live: a later refresh reaching 25
    // clears it.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(25)
    })
  })

  // Fix-round-2 regression: a reset creating the FIRST mark and the
  // Records entry land in ONE committed render — the entry must arm
  // rule (b) against the mark THIS render creates (the queued state is
  // still null), so a below-threshold resolution landing in that same
  // render clears it even though the entry refresh then fails.
  it('reset creating the first mark + Records entry in one render arm rule (b) — a below-threshold resolution in that render clears it even though the entry refresh fails', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValueOnce({ bestScore: 5 }) // initial
    const settleGet = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => settleGet.promise) // run 1 settle refresh: HELD
    client.getBestScore.mockRejectedValueOnce(new Error('offline')) // entry refresh FAILS
    client.getBestScore.mockResolvedValueOnce({ bestScore: 6 }) // later settle: 6 < 25
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Run 1 settles while its refresh is held; run 2 goes pending at
    // 25 and is reset WHILE Records opens — the FIRST mark and the
    // entry land in ONE committed render together with the held
    // below-threshold resolution.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
    h.set({ result: runResult(25, 'pending'), phase: 'finished' })
    await act(async () => {
      settleGet.resolve({ bestScore: 7 })
      queueMicrotask(() =>
        h.set({ result: null, phase: 'idle', recordsOpen: true })
      )
    })

    // The entry refresh fails — the mark must already be gone: the
    // in-render 7 cleared it via the freshly armed rule (b).
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    h.set({ recordsOpen: false })
    // Proof the mark is gone: a later ORDINARY below-threshold refresh
    // (6 < the pending 25) is trusted again.
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(6)
    })
  })

  // Same overlap, entry-refresh half: the entry refresh RESOLVING
  // below threshold clears the freshly created first mark via rule
  // (b) — the sheet has shown the authoritative server state.
  it('reset creating the first mark + Records entry in one render arm rule (b) — the entry refresh resolving below threshold clears the mark', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // entry refresh: authoritative old 5
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // The pending run is reset WHILE Records opens: the FIRST mark and
    // the entry land in ONE committed render.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle', recordsOpen: true })

    // The entry refresh re-shows the authoritative old 5 (the POST is
    // slow) and its RESOLVED data clears the freshly created mark via
    // rule (b).
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })
  })

  // Boundary of the overlap: with the entry refresh FAILING there is
  // no resolved error-free object — the freshly created mark stays.
  it('reset creating the first mark + Records entry in one render: a FAILED entry refresh keeps the mark', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockRejectedValueOnce(new Error('offline')) // entry refresh FAILS
      .mockResolvedValueOnce({ bestScore: 7 }) // later settle: 7 < 20
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // First mark + entry in ONE committed render — rule (b) arms —
    // but the entry refresh FAILS: no resolved evidence, no clear.
    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle', recordsOpen: true })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // Leaving disarms; a later ORDINARY below-threshold settle keeps
    // the mark (7 < the pending 20).
    h.set({ recordsOpen: false })
    h.set({ result: runResult(4, 'pending'), phase: 'finished' })
    h.set({ result: runResult(4, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
  })

  // Restored island coverage: a marked best clears when the
  // Records-entry refresh itself RESOLVES below threshold (rule (b)).
  it('the first Records entry refresh succeeding below threshold clears the mark', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // entry refresh: authoritative old 5
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // let the reset refresh resolve (old 5)
    expect(h.result.current.startBest).toBeNull()

    // The entry refresh re-shows the authoritative server state (still
    // the old 5 — the POST is slow) and its RESOLVED data clears the
    // mark via rule (b).
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })

    // The authoritative value is trusted again.
    h.set({ recordsOpen: false })
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 5,
    })
  })

  // Fast reset-refresh resolution: the identity-based judgment
  // (lastJudgedRef) clears the mark from the qualifying value of the
  // reset refresh itself — no observed loading render and no later
  // refresh is needed.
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

    // A settled save refreshes the best — the captured baseline is
    // untouched, and the record line keeps the pre-run values (the
    // run's 150 beats the known 120 → New best).
    const finished = runResult(150, 'saved')
    h.set({ result: runResult(150, 'pending'), phase: 'finished' })
    h.set({ result: finished, phase: 'finished' })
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
})
