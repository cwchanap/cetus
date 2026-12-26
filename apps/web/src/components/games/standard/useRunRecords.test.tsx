import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { describe, expect, it, vi, type Mock } from 'vitest'
import type { GameSessionResult } from '@cetus/app-core'
import type { GameEvent, GameEventType } from '@cetus/games'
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
import { RecordsSheet } from './GameSheets'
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

type GameEventListener = (event: GameEvent) => void

interface FakeRunGame {
  getRunId(): number
  on(eventType: GameEventType, listener: GameEventListener): void
  off(eventType: GameEventType, listener: GameEventListener): void
  emitEnd(data: Record<string, unknown>): void
  advanceRun(): void
  listenerCount(eventType: GameEventType): number
}

function makeGame(): FakeRunGame {
  let runId = 1
  const endListeners = new Set<GameEventListener>()
  return {
    getRunId: () => runId,
    on(eventType, listener) {
      if (eventType === 'end') {
        endListeners.add(listener)
      }
    },
    off(eventType, listener) {
      if (eventType === 'end') {
        endListeners.delete(listener)
      }
    },
    emitEnd(data) {
      const event: GameEvent = { type: 'end', data, timestamp: Date.now() }
      for (const listener of [...endListeners]) {
        listener(event)
      }
    },
    advanceRun() {
      runId += 1
    },
    listenerCount(eventType) {
      return eventType === 'end' ? endListeners.size : 0
    },
  }
}

interface RunProps {
  signedIn: boolean
  recordsOpen: boolean
  result: GameSessionResult | null
  phase: GamePhase
  pendingSaveTimeoutMs?: number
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
  const game = makeGame()
  const view = renderHook(
    (next: RunProps) => {
      // `phase` is harness-only bookkeeping (it drives the reset
      // emulation below); the hook itself no longer accepts it.
      const { phase: _phase, ...hookProps } = next
      return useRunRecords({ gameId: GameID.SNAKE, client, game, ...hookProps })
    },
    { initialProps: props }
  )
  // set() rerenders with the tracked current props plus a patch, so the
  // lifecycle effects always see a coherent {result, phase} pair. Leaving
  // a provisionally finished run emulates the island's reset handler:
  // track any uncertain save at event time, then advance the live runId.
  let current = props
  const set = (patch: Partial<RunProps>) => {
    const next = { ...current, ...patch }
    const leavesFinished = next.phase !== 'finished' || next.result === null
    if (current.phase === 'finished' && leavesFinished) {
      act(() => view.result.current.trackPendingSave())
      game.advanceRun()
    }
    current = next
    view.rerender(current)
  }
  return { ...view, set, game }
}

interface RecordsFocusHarnessProps {
  client: RecordsClientMocks
  game: FakeRunGame
  recordsOpen: boolean
  result: GameSessionResult | null
}

function RecordsFocusHarness(props: RecordsFocusHarnessProps) {
  const records = useRunRecords({
    gameId: GameID.SNAKE,
    signedIn: true,
    recordsOpen: props.recordsOpen,
    result: props.result,
    game: props.game,
    client: props.client,
  })
  return (
    <dialog open data-game-sheet="records">
      <h2 className="std-sheet-title" tabIndex={-1}>
        Records
      </h2>
      <RecordsSheet
        signedIn
        best={records.best}
        leaderboard={records.leaderboard}
        onBack={() => {}}
      />
    </dialog>
  )
}

describe('useRunRecords', () => {
  it('refreshes once when the save settles; a confirmed saved run needs no reset refresh', async () => {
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

    // Resetting a SAVED settled run marks nothing and fetches nothing.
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

  it('increments the save-settlement version for live and superseded save settlements', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })
    expect(h.result.current.saveSettledVersion).toBe(0)

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
    await waitFor(() => {
      expect(h.result.current.saveSettledVersion).toBe(1)
    })

    h.set({ result: null, phase: 'idle' })
    h.set({ result: runResult(30, 'pending'), phase: 'finished' })
    const supersededRunId = h.game.getRunId()
    h.set({ result: null, phase: 'idle' })
    expect(h.result.current.saveSettledVersion).toBe(1)

    act(() => {
      h.game.emitEnd({
        score: 30,
        stats: { finalScore: 30 },
        runId: supersededRunId,
        save: { success: true },
      })
    })
    await waitFor(() => {
      expect(h.result.current.saveSettledVersion).toBe(2)
    })
  })

  it.each(['best', 'leaderboard'] as const)(
    'moves focus to the Records heading when a save-triggered refresh clears the %s error',
    async failing => {
      const client = makeClient()
      const bestRetry = deferred<BestScoreResponse>()
      const boardRetry = deferred<GameLeaderboardResponse>()
      if (failing === 'best') {
        client.getBestScore
          .mockResolvedValueOnce({ bestScore: 5 })
          .mockRejectedValueOnce(new Error('offline'))
          .mockImplementationOnce(() => bestRetry.promise)
          .mockResolvedValue({ bestScore: 20 })
        client.getLeaderboard.mockResolvedValue(boardResponse())
      } else {
        client.getBestScore.mockResolvedValue({ bestScore: 5 })
        client.getLeaderboard
          .mockRejectedValueOnce(new Error('offline'))
          .mockImplementationOnce(() => boardRetry.promise)
          .mockResolvedValue(boardResponse())
      }
      const game = makeGame()
      const harness = (
        recordsOpen: boolean,
        result: GameSessionResult | null = null
      ) => (
        <RecordsFocusHarness
          client={client}
          game={game}
          recordsOpen={recordsOpen}
          result={result}
        />
      )
      const view = render(harness(false))
      await waitFor(() => {
        expect(client.getBestScore).toHaveBeenCalledTimes(1)
      })

      view.rerender(harness(true))
      const retry = await screen.findByRole('button', { name: 'Retry' })
      retry.focus()
      expect(retry).toHaveFocus()

      view.rerender(harness(true, runResult(20, 'pending')))
      view.rerender(harness(true, runResult(20, 'saved')))
      await waitFor(() => {
        expect(
          screen.queryByRole('button', { name: 'Retry' })
        ).not.toBeInTheDocument()
      })
      expect(screen.getByRole('heading', { name: 'Records' })).toHaveFocus()

      await act(async () => {
        if (failing === 'best') {
          bestRetry.resolve({ bestScore: 20 })
        } else {
          boardRetry.resolve(boardResponse())
        }
      })
    }
  )

  it('leaves focus outside the error in place during a save-triggered refresh', async () => {
    const client = makeClient()
    const bestRetry = deferred<BestScoreResponse>()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => bestRetry.promise)
      .mockResolvedValue({ bestScore: 20 })
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const game = makeGame()
    const harness = (
      recordsOpen: boolean,
      result: GameSessionResult | null = null
    ) => (
      <RecordsFocusHarness
        client={client}
        game={game}
        recordsOpen={recordsOpen}
        result={result}
      />
    )
    const view = render(harness(false))
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(1)
    })

    view.rerender(harness(true))
    await screen.findByRole('button', { name: 'Retry' })
    const back = screen.getByRole('button', { name: 'Back' })
    back.focus()
    expect(back).toHaveFocus()

    view.rerender(harness(true, runResult(20, 'pending')))
    view.rerender(harness(true, runResult(20, 'saved')))
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Retry' })
      ).not.toBeInTheDocument()
    })
    expect(back).toHaveFocus()

    await act(async () => {
      bestRetry.resolve({ bestScore: 20 })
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

  // An unconfirmed NETWORK_ERROR is not proof that the server rejected
  // the write: the POST may still commit after a below-threshold refresh.
  // The freshness mark must survive until fresh evidence reaches the
  // pending score.
  it('an ambiguous failed superseded settlement keeps the freshness mark until qualifying evidence arrives', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: POST uncommitted
      .mockResolvedValueOnce({ bestScore: 5 }) // ambiguous settle refresh: still uncommitted
      .mockResolvedValue({ bestScore: 20 }) // Records entry: committed
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // let the reset refresh resolve (old 5)
    expect(h.result.current.startBest).toBeNull()

    act(() => {
      h.game.emitEnd({
        score: 20,
        stats: { finalScore: 20 },
        runId: 1,
        save: { success: false, code: 'NETWORK_ERROR' },
      })
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {}) // let the settle refresh resolve + judge
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(20)
    })
  })

  it('a definitely rejected superseded save retires the freshness mark', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    act(() => {
      h.game.emitEnd({
        score: 20,
        stats: { finalScore: 20 },
        runId: 1,
        save: { success: false, code: 'UNAUTHENTICATED' },
      })
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(5)
    })
  })

  // The same uncertainty exists when the transport failure arrives BEFORE
  // replay: the settlement refresh may predate the commit, so leaving the
  // finished run must keep the best unproven until fresh evidence arrives.
  it('an ambiguous live settlement is still tracked when the run is replayed', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // settle refresh: POST uncommitted
      .mockResolvedValueOnce({ bestScore: 5 }) // replay refresh: still uncommitted
      .mockResolvedValue({ bestScore: 20 }) // Records entry: committed
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({
      result: {
        ...runResult(20, 'unconfirmed'),
        saveCode: 'NETWORK_ERROR',
      },
      phase: 'finished',
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {}) // let the settle refresh resolve (old 5)
    expect(h.result.current.startBest).toBe(5)

    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // let the replay refresh resolve (old 5)
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(20)
    })
  })

  it('a definitely rejected live settlement is not tracked on replay', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({
      result: {
        ...runResult(20, 'unconfirmed'),
        saveCode: 'UNAUTHENTICATED',
      },
      phase: 'finished',
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(2)
    })

    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(client.getBestScore).toHaveBeenCalledTimes(2)
    expect(h.result.current.startBest).toBe(5)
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

  // A Records refresh is not privileged evidence: after a failed entry
  // refresh and leaving the sheet, a later below-threshold refresh still
  // keeps the mark because it may predate the pending POST's commit.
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

    // Records entry refreshes the best; the entry refresh FAILS: the
    // mark must stay.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // Leave without a successful resolution.
    h.set({ recordsOpen: false })

    // Run 2 settles normally: its settle refresh returns 7 < the
    // pending 20 — the mark must stay.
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

  // The mark survives a FAILED entry refresh — and a later successful
  // Retry below the pending score is still not trusted evidence, since
  // it may predate the pending POST's commit.
  it('Records entry with a failed refresh keeps the mark even after a Retry succeeds below the pending score', async () => {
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

    // Records entry refreshes the best; the entry refresh FAILS.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // Retry resolves with the authoritative old 5 — still below the
    // pending 20, so the mark stays.
    act(() => {
      h.result.current.best.refresh()
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // The next capture remains unknown while the higher save is pending.
    h.set({ recordsOpen: false })
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
  })

  // Overlap: Back and a below-threshold resolved best land in the SAME
  // committed render. Records state does not make that value trusted
  // evidence, so the below-threshold refresh keeps the mark.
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

    // Records entry refreshes the best; the entry refresh is HELD.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })

    // One committed render carries BOTH the below-threshold
    // resolution and the sheet change (Back).
    await act(async () => {
      d.resolve({ bestScore: 7 })
      queueMicrotask(() => h.set({ recordsOpen: false }))
    })

    // The below-threshold refresh must NOT clear the mark.
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
  })

  // Combined overlap: Records-entry refresh FAILS, the player clicks Retry
  // (held), and the below-threshold Retry resolution lands in the SAME
  // committed render as Back. The mark must still survive.
  it('FAILED Records entry followed by held Retry + Back in the same render keeps the mark', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockRejectedValueOnce(new Error('offline')) // Records-entry refresh FAILS
    const retry = deferred<BestScoreResponse>()
    client.getBestScore.mockImplementationOnce(() => retry.promise) // Retry HELD
    client.getLeaderboard.mockResolvedValue(boardResponse())
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {})
    expect(h.result.current.startBest).toBeNull()

    // Records entry refreshes the best and FAILS.
    h.set({ recordsOpen: true })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    await waitFor(() => {
      expect(h.result.current.best.error).toBeInstanceOf(Error)
    })
    expect(h.result.current.startBest).toBeNull()

    // Retry starts a held fetch.
    act(() => {
      h.result.current.best.refresh()
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })

    // One committed render carries BOTH the below-threshold Retry
    // resolution and Back (closing Records).
    await act(async () => {
      retry.resolve({ bestScore: 7 })
      queueMicrotask(() => h.set({ recordsOpen: false }))
    })

    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })
  })

  // Default settle fallback is 120s so an in-flight POST is never expired
  // early (only a genuinely lost settle signal should hit the deadline).
  it('defaults the pending-save freshness deadline to 120s', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      const h = renderRunRecords(client)
      await waitFor(() => {
        expect(h.result.current.best.data).toEqual({ bestScore: 5 })
      })

      setTimeoutSpy.mockClear()
      h.set({ result: runResult(20, 'pending'), phase: 'finished' })
      h.set({ result: null, phase: 'idle' })
      await act(async () => {})

      const delays = setTimeoutSpy.mock.calls.map(call => call[1])
      expect(delays).toContain(120_000)
    } finally {
      nowSpy.mockRestore()
      setTimeoutSpy.mockRestore()
    }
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

  // A qualifying best clears the freshness mark while the superseded
  // POST is still in flight (best 2000 already covers the pending
  // 1500), but the settlement stays outstanding: when its late 'end'
  // finally arrives it must still refresh Records, because the
  // committed 1500 row can belong on the leaderboard even though it is
  // not a personal best.
  it('a qualifying best clears the mark while the save is outstanding; the late end still refreshes records', async () => {
    const client = makeClient()
    // Fresh object per call: the judgment keys on data identity.
    client.getBestScore.mockImplementation(async () => ({ bestScore: 2000 }))
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 2000 })
    })

    // Pending 1500 replayed past: tracked + outstanding, refresh issued.
    h.set({ result: runResult(1500, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    // The reset refresh returns 2000 (≥ 1500): the freshness mark
    // clears and the best is usable immediately, POST still in flight.
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(2000)
    })
    expect(client.getBestScore).toHaveBeenCalledTimes(2)

    // The late superseded settlement arrives: the listener must still
    // be attached and refresh records exactly once more.
    act(() => {
      h.game.emitEnd({
        score: 1500,
        stats: { finalScore: 1500 },
        runId: 1,
        save: { success: true },
      })
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(3)
    })
    // The refresh it triggered must APPLY (loading → resolved) before
    // the verdict is readable again — count alone only proves the
    // fetch was initiated.
    await waitFor(
      () => {
        expect(h.result.current.startBest).toBe(2000)
      },
      { timeout: 5000 }
    )
  })

  it('the deadline clears its tracked save even when the clock moves backwards', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score, mark stays
      .mockResolvedValue({ bestScore: 7 }) // deadline refresh onward
    const timeoutMs = 10_000
    const h = renderRunRecords(client, {
      signedIn: true,
      recordsOpen: false,
      result: null,
      phase: 'idle',
      pendingSaveTimeoutMs: timeoutMs,
    })
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Capture the deadline timer while it is scheduled. The callback is
    // then fired with Date.now() moved backwards — the browser timer uses
    // a monotonic clock, but the hook's expiry check reads the wall clock.
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    let deadlineCallback: (() => void) | undefined
    try {
      h.set({ result: runResult(2000, 'pending'), phase: 'finished' })
      h.set({ result: null, phase: 'idle' })
      for (const call of timeoutSpy.mock.calls) {
        const [callback, delay] = call
        if (
          typeof callback === 'function' &&
          typeof delay === 'number' &&
          delay <= timeoutMs &&
          delay > timeoutMs - 100
        ) {
          deadlineCallback = callback as () => void
        }
      }
    } finally {
      timeoutSpy.mockRestore()
    }
    if (!deadlineCallback) {
      throw new Error('deadline timer missing')
    }
    const fireDeadline = deadlineCallback
    await act(async () => {}) // let the reset refresh resolve (old 5)
    expect(h.result.current.startBest).toBeNull()

    const backwardsNow = Date.now() - timeoutMs * 2
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(backwardsNow)
    try {
      act(() => {
        fireDeadline()
      })
    } finally {
      nowSpy.mockRestore()
    }

    await waitFor(() => {
      expect(h.result.current.startBest).toBe(7)
    })
  })

  // A save that never settles must not hide later records forever:
  // after pendingSaveTimeoutMs the freshness mark expires (without
  // treating the timed-out save as confirmed), the authoritative best
  // is refreshed and trusted again — and a settlement arriving after
  // the deadline still refreshes records through the listener.
  it('an unsettled save stops hiding the best after the deadline; a late settlement still refreshes', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score, mark stays
      .mockResolvedValue({ bestScore: 7 }) // deadline refresh onward
    const h = renderRunRecords(client, {
      signedIn: true,
      recordsOpen: false,
      result: null,
      phase: 'idle',
      pendingSaveTimeoutMs: 30,
    })
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })

    // Pending 2000 replayed past and never settling.
    h.set({ result: runResult(2000, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // let the reset refresh resolve (old 5)
    expect(h.result.current.startBest).toBeNull()
    expect(client.getBestScore).toHaveBeenCalledTimes(2)

    // The deadline expires the mark and refreshes the authoritative
    // best (7 — below the timed-out 2000, now trusted again). Wait on
    // the applied outcome itself (real 30ms timer + refresh), not on
    // a fixed sleep margin: under full-suite load the timer can fire
    // arbitrarily late in wall-clock terms, so only the applied
    // state is a stable synchronization point.
    await waitFor(
      () => {
        expect(h.result.current.startBest).toBe(7)
      },
      { timeout: 5000 }
    )
    expect(client.getBestScore).toHaveBeenCalledTimes(3)
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({
      status: 'known',
      value: 7,
    })

    // A settlement arriving after the deadline is still processed.
    act(() => {
      h.game.emitEnd({
        score: 2000,
        stats: { finalScore: 2000 },
        runId: 1,
        save: { success: true },
      })
    })
    await waitFor(() => {
      expect(client.getBestScore).toHaveBeenCalledTimes(4)
    })
    await waitFor(
      () => {
        expect(h.result.current.startBest).toBe(7)
      },
      { timeout: 5000 }
    )
  })

  // The superseded-end listener must attach as soon as the current
  // result is pending — before any replay/reset can bump the live
  // runId — not only after the queued outstanding state commits.
  // At idle (no result) it stays detached.
  it('attaches the superseded-end listener while the result is pending, detaches at idle', async () => {
    const client = makeClient()
    client.getBestScore.mockResolvedValue({ bestScore: 5 })
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: 5 })
    })
    expect(h.game.listenerCount('end')).toBe(0)

    h.set({ result: runResult(20, 'pending'), phase: 'finished' })
    expect(h.game.listenerCount('end')).toBe(1)

    // Settled live run: no outstanding settlement, listener detaches.
    h.set({ result: runResult(20, 'saved'), phase: 'finished' })
    expect(h.game.listenerCount('end')).toBe(0)
  })

  // A 0-point pending save replayed past must still refresh on its
  // late settlement: the committed { bestScore: 0 } clears the mark
  // (0 >= 0) and resolves Start best / baseline to known 0.
  it('a 0-point pending replay refreshes to known best 0 on late settlement', async () => {
    const client = makeClient()
    client.getBestScore
      .mockResolvedValueOnce({ bestScore: null }) // initial: no record
      .mockResolvedValueOnce({ bestScore: null }) // reset refresh: POST uncommitted
      .mockResolvedValue({ bestScore: 0 }) // late-end refresh: committed 0
    const h = renderRunRecords(client)
    await waitFor(() => {
      expect(h.result.current.best.data).toEqual({ bestScore: null })
    })
    expect(h.result.current.startBest).toBeNull()

    h.set({ result: runResult(0, 'pending'), phase: 'finished' })
    h.set({ result: null, phase: 'idle' })
    await act(async () => {}) // reset refresh resolves (still null)
    expect(client.getBestScore).toHaveBeenCalledTimes(2)
    // The mark hides the verdict and forces an unknown baseline while
    // the 0-save is outstanding — never a false 'none'.
    expect(h.result.current.startBest).toBeNull()
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'unknown' })

    act(() => {
      h.game.emitEnd({
        score: 0,
        stats: { finalScore: 0 },
        runId: 1,
        save: { success: true },
      })
    })
    await waitFor(() => {
      expect(h.result.current.startBest).toBe(0)
    })
    expect(client.getBestScore).toHaveBeenCalledTimes(3)
    act(() => h.result.current.captureBaseline())
    expect(h.result.current.baseline).toEqual({ status: 'known', value: 0 })
  })
})
