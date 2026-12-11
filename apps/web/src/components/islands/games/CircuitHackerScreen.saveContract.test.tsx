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
import { installDialogStubs } from '@/test/dialog-stubs'
import type { CircuitHackerGame } from '@cetus/games/circuit-hacker/game'
import { solveGameForTest } from '@cetus/games/circuit-hacker/test-utils'

type WindowWithCircuitHackerGame = Window & {
  circuitHackerGame?: {
    getGame: () => unknown
    cleanup: () => void
  }
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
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
  const view = render(<CircuitHackerScreen signedIn={false} />)
  await waitFor(() => {
    expect(
      (window as WindowWithCircuitHackerGame).circuitHackerGame
    ).toBeDefined()
  })
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  // The real initializer reports the actual start through onStart; the
  // shell then shows the End run tool for the live run.
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'End run' })).toBeVisible()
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
  let restoreDialogStubs: () => void

  beforeEach(() => {
    achievementsEarnedSpy = vi.fn()
    window.addEventListener('achievementsEarned', achievementsEarnedSpy)
    // The shell renders its sheets in a native <dialog>; jsdom needs the
    // shared showModal/close stubs.
    restoreDialogStubs = installDialogStubs()
  })

  afterEach(() => {
    window.removeEventListener('achievementsEarned', achievementsEarnedSpy)
    restoreDialogStubs()
    document.body.innerHTML = ''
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
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    expect(sheetDialog().open).toBe(true)
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Saving score…'
    )
    // The api-client only reaches fetch after a few async hops, so wait
    // for the save to park on the deferred transport.
    await waitFor(() => expect(save.fetchMock).toHaveBeenCalledTimes(1))

    // Play again while the save is in flight: Results closes, Start
    // opens.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)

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
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(document.querySelector('#final-score')).toBeNull()
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()

    view.unmount()
  })

  it('suppresses a stale save\u2019s rewards once a new run has started', async () => {
    const save = deferScorePost()
    const { game, view } = await mountAndStart()

    act(() => {
      solveGameForTest(game)
    })
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Saving score…'
    )
    await waitFor(() => expect(save.fetchMock).toHaveBeenCalledTimes(1))

    // A NEW run starts before the old save settles.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'End run' })).toBeVisible()
    })

    // Settlement through the real transport: the new run's start()
    // advanced the initializer's run guard, so the real isStale
    // predicate suppresses the old save's notifications and result
    // updates entirely.
    save.settleWith(200, { success: true, newAchievements: ['ach-1'] })
    await flushSettlement()

    expect(achievementsEarnedSpy).not.toHaveBeenCalled()
    expect(document.querySelector('#final-score')).toBeNull()
    // The new run stays live, untouched by the old save.
    expect(screen.getByRole('button', { name: 'End run' })).toBeVisible()

    view.unmount()
  })

  it('reports the unconfirmed save through the real 401 transport path (guest → sign-in prompt)', async () => {
    const save = deferScorePost()
    const { game, view } = await mountAndStart()

    act(() => {
      solveGameForTest(game)
    })
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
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
    // The uniform status line routes an UNAUTHENTICATED save (and any
    // guest save) to the sign-in prompt — never to a fatal error surface.
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    expect(sheetDialog().open).toBe(true)
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Sign in to save your scores'
    )

    view.unmount()
  })
})
