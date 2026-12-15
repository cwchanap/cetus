import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { GameSessionResult } from '@cetus/app-core'
import type { BaseGameStats } from '@cetus/games'
import { useVisitHistory } from './useVisitHistory'

function runResult(
  score: number,
  saveStatus: GameSessionResult['saveStatus'] = 'pending',
  bubblesPopped = 0
): GameSessionResult {
  return {
    score,
    stats: {
      finalScore: score,
      timeElapsed: 10,
      gameCompleted: true,
      bubblesPopped,
    } as unknown as BaseGameStats,
    saveStatus,
  }
}

describe('useVisitHistory', () => {
  it('starts empty with an unknown (null) best', () => {
    const game = { getRunId: () => 1 }
    const { result } = renderHook(() => useVisitHistory({ game, result: null }))
    expect(result.current.visits).toEqual([])
    expect(result.current.best).toBeNull()
  })

  it('upserts one entry per run across provisional and settled results', () => {
    const game = { getRunId: () => 1 }
    const provisional = runResult(120, 'pending', 12)
    const settled = runResult(120, 'saved', 12)
    const { result, rerender } = renderHook(
      ({ run }: { run: GameSessionResult | null }) =>
        useVisitHistory({ game, result: run }),
      { initialProps: { run: null as GameSessionResult | null } }
    )

    rerender({ run: provisional })
    expect(result.current.visits).toHaveLength(1)
    expect(result.current.visits[0]).toMatchObject({
      runId: 1,
      score: 120,
      saveStatus: 'pending',
    })
    expect(result.current.best).toBe(120)

    // The structured end (settlement) is the SAME run: upsert the entry
    // instead of appending a second line for one dive.
    rerender({ run: settled })
    expect(result.current.visits).toHaveLength(1)
    expect(result.current.visits[0]).toMatchObject({
      runId: 1,
      score: 120,
      saveStatus: 'saved',
    })
    expect(result.current.best).toBe(120)
  })

  it('adds one newest-first entry per new run and keeps the max best', () => {
    let runId = 1
    const game = { getRunId: () => runId }
    const { result, rerender } = renderHook(
      ({ run }: { run: GameSessionResult | null }) =>
        useVisitHistory({ game, result: run }),
      { initialProps: { run: null as GameSessionResult | null } }
    )

    rerender({ run: runResult(80, 'saved') })
    expect(result.current.visits.map(v => v.score)).toEqual([80])
    expect(result.current.best).toBe(80)

    runId = 2
    rerender({ run: null })
    rerender({ run: runResult(130, 'saved') })
    expect(result.current.visits.map(v => v.runId)).toEqual([2, 1])
    expect(result.current.best).toBe(130)

    runId = 3
    rerender({ run: null })
    rerender({ run: runResult(40, 'pending') })
    expect(result.current.visits.map(v => v.runId)).toEqual([3, 2, 1])
    expect(result.current.best).toBe(130)
  })

  it('does not record while the result or live game is absent', () => {
    const game = { getRunId: vi.fn(() => 1) }
    const { result, rerender } = renderHook(
      ({ run, live }: { run: GameSessionResult | null; live: boolean }) =>
        useVisitHistory({ game: live ? game : null, result: run }),
      {
        initialProps: {
          run: runResult(10) as GameSessionResult | null,
          live: false,
        },
      }
    )
    expect(result.current.visits).toEqual([])
    rerender({ run: runResult(10), live: true })
    expect(result.current.visits).toHaveLength(1)
  })
})
