// Island + REAL initializer + REAL saveGameScore over a deferred fetch
// transport: the replay-during-save reward path and the new-start stale
// suppression settle through the actual scoreService → api-client →
// POST /api/scores chain, with the transport response held until the test
// releases it (HPA-1293 fix round 2, re-review finding 3).
import {
  type Mock,
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('pixi.js', () => {
  const makeGraphics = () => {
    const g: Record<string, unknown> = { alpha: 1, x: 0, y: 0 }
    for (const m of [
      'clear',
      'rect',
      'fill',
      'stroke',
      'circle',
      'moveTo',
      'lineTo',
      'roundRect',
    ]) {
      g[m] = vi.fn(() => g)
    }
    g['destroy'] = vi.fn()
    return g
  }
  const makeApp = () => {
    const canvas = document.createElement('canvas')
    Object.defineProperty(canvas, 'style', {
      value: { border: '', borderRadius: '', boxShadow: '' },
      writable: true,
    })
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 240, height: 240 }) as DOMRect
    return {
      init: vi.fn().mockResolvedValue(undefined),
      canvas,
      stage: { addChild: vi.fn() },
      destroy: vi.fn(),
    }
  }
  // Constructable mocks: vitest 5.1.2 cannot `new` an arrow-based vi.fn.
  return {
    Application: vi.fn(function () {
      return makeApp()
    }),
    Container: vi.fn(function () {
      return { addChild: vi.fn(), destroy: vi.fn() }
    }),
    Graphics: vi.fn(function () {
      return makeGraphics()
    }),
  }
})

import CircuitHackerScreen from './CircuitHackerScreen'
import type { CircuitHackerGame } from '@cetus/games/circuit-hacker/game'
import { solveGameForTest } from '@cetus/games/circuit-hacker/test-utils'

type WindowWithCircuitHackerGame = Window & {
  circuitHackerGame?: { getGame: () => unknown }
}

interface DeferredResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

/**
 * Defers the POST /api/scores transport response: the REAL saveGameScore
 * (scoreService → api-client) runs and its fetch is parked until the test
 * releases a status/body pair or a network rejection; every other request
 * passes through to the real fetch. Restored by vi.unstubAllGlobals().
 */
function deferScorePost(): {
  fetchMock: Mock
  settleWith: (status: number, body: unknown) => void
  reject: () => void
} {
  let release: ((deliver: () => Promise<DeferredResponse>) => void) | null =
    null
  const gate = new Promise<() => Promise<DeferredResponse>>(resolve => {
    release = resolve
  })
  const realFetch = globalThis.fetch.bind(globalThis)
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/scores') && init?.method === 'POST') {
        const deliver = await gate
        return deliver()
      }
      return realFetch(input, init)
    }
  )
  vi.stubGlobal('fetch', fetchMock)
  return {
    fetchMock,
    settleWith: (status, body) => {
      release?.(() =>
        Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          json: async () => body,
        })
      )
    },
    reject: () => {
      release?.(() => Promise.reject(new Error('network down')))
    },
  }
}

async function mountAndStart(): Promise<{
  view: { unmount: () => void }
  game: CircuitHackerGame
}> {
  const view = render(<CircuitHackerScreen />)
  await waitFor(() => {
    expect(
      (window as WindowWithCircuitHackerGame).circuitHackerGame
    ).toBeDefined()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: 'End Game' })).toBeVisible()
  })
  const game = (
    window as WindowWithCircuitHackerGame
  ).circuitHackerGame?.getGame() as CircuitHackerGame | null
  if (!game) {
    throw new Error('game did not start')
  }
  return { view, game }
}

// Drain the settled transport → api-client → scoreService microtask chain
// (and flush any React update it triggers) before asserting.
async function flushSettlement(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

describe('CircuitHackerScreen save contract (real initializer + real saveGameScore)', () => {
  let achievementsEarnedSpy: Mock

  beforeEach(() => {
    achievementsEarnedSpy = vi.fn()
    window.addEventListener('achievementsEarned', achievementsEarnedSpy)
  })

  afterEach(() => {
    window.removeEventListener('achievementsEarned', achievementsEarnedSpy)
    vi.unstubAllGlobals()
  })

  it('delivers rewards when the real save settles after Play again — without reopening Results', async () => {
    const save = deferScorePost()
    const { game, view } = await mountAndStart()

    // Solved run: pending result published immediately and the REAL
    // saveGameScore parked on the deferred transport.
    act(() => {
      solveGameForTest(game)
    })
    expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
      'hidden'
    )
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Saving score…'
    )
    // The api-client only reaches fetch after a few async hops, so wait
    // for the save to park on the deferred transport.
    await waitFor(() => expect(save.fetchMock).toHaveBeenCalledTimes(1))

    // Play again while the save is in flight: Results closes, Start
    // opens.
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')
    expect(document.querySelector('#game-status')).not.toHaveClass('hidden')
    expect(screen.getByRole('button', { name: 'Start Game' })).toBeVisible()

    // The transport settles 2xx on the Start sheet: the real
    // saveGameScore passes isStale (replay never advances the run guard)
    // and the initializer's success callback delivers its reward.
    save.settleWith(200, { success: true, newAchievements: ['ach-1'] })
    await flushSettlement()

    expect(achievementsEarnedSpy).toHaveBeenCalledTimes(1)
    expect(
      (achievementsEarnedSpy.mock.calls[0][0] as CustomEvent).detail
        .achievementIds
    ).toEqual(['ach-1'])
    // The status update did NOT reopen Results; the old result never
    // returns.
    expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')
    expect(document.querySelector('#final-score')?.textContent).toBe('0')
    expect(document.querySelector('#game-status')).not.toHaveClass('hidden')

    view.unmount()
  })

  it('suppresses a stale save\u2019s rewards once a new run has started', async () => {
    const save = deferScorePost()
    const { game, view } = await mountAndStart()

    act(() => {
      solveGameForTest(game)
    })
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Saving score…'
    )
    await waitFor(() => expect(save.fetchMock).toHaveBeenCalledTimes(1))

    // A NEW run starts before the old save settles.
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'End Game' })).toBeVisible()
    })

    // Settlement through the real transport: the new run's start()
    // advanced the initializer's run guard, so the real isStale
    // predicate suppresses the old save's notifications and result
    // updates entirely.
    save.settleWith(200, { success: true, newAchievements: ['ach-1'] })
    await flushSettlement()

    expect(achievementsEarnedSpy).not.toHaveBeenCalled()
    expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')
    expect(document.querySelector('#final-score')?.textContent).toBe('0')
    // The new run stays live, untouched by the old save.
    expect(screen.queryByRole('button', { name: 'End Game' })).toBeVisible()

    view.unmount()
  })

  it('reports the unconfirmed save status through the real 401 transport path', async () => {
    const save = deferScorePost()
    const { game, view } = await mountAndStart()

    act(() => {
      solveGameForTest(game)
    })
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Saving score…'
    )
    await waitFor(() => expect(save.fetchMock).toHaveBeenCalledTimes(1))

    // The transport settles 401: the real api-client maps it to
    // UNAUTHENTICATED and the initializer's error callback replaces the
    // pending result with unconfirmed — no reward, Results stays open.
    await act(async () => {
      save.settleWith(401, {
        error: 'You must be logged in to save scores',
      })
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    expect(achievementsEarnedSpy).not.toHaveBeenCalled()
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Score not saved'
    )
    expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
      'hidden'
    )

    view.unmount()
  })
})
