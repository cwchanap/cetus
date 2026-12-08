// Island + REAL initializer + a settlement-controlled saveGameScore: the
// replay-during-save reward path and the new-start stale suppression are
// exercised through the actual runGuard/isStale predicates instead of
// manually fabricated callbacks (HPA-1293 fix round 1, review finding 3).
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

const saveGameScore = vi.fn()
vi.mock('@/lib/services/scoreService', () => ({
  submitScore: vi
    .fn()
    .mockResolvedValue({ success: true, newAchievements: [] }),
  saveGameScore: (...args: unknown[]) => saveGameScore(...args),
}))

import CircuitHackerScreen from './CircuitHackerScreen'
import type { CircuitHackerGame } from '@cetus/games/circuit-hacker/game'
import { solveGameForTest } from '@cetus/games/circuit-hacker/test-utils'

type WindowWithCircuitHackerGame = Window & {
  circuitHackerGame?: { getGame: () => unknown }
}

interface SaveResult {
  success: boolean
  newAchievements?: string[]
}

/**
 * Deferred save mirroring scoreService.saveGameScore's settlement
 * contract: the transport result is withheld until the test fires
 * `settle`, and the initializer-supplied isStale predicate is consulted
 * AT settlement before the success callback runs (exactly the check
 * scoreService performs before invoking onSuccess and its toasts).
 */
function mockDeferredSave(): {
  settle: (result?: SaveResult) => void
  isStale: () => boolean
} {
  let captured: {
    onSuccess: (result: SaveResult) => void
    isStale: () => boolean
  } | null = null
  let deferredResolve: () => void = () => {}
  saveGameScore.mockImplementationOnce(
    (
      _gameId: unknown,
      _score: unknown,
      onSuccess: (result: SaveResult) => void,
      _onError: unknown,
      _gameData: unknown,
      opts?: { isStale?: () => boolean }
    ) =>
      new Promise<void>(resolve => {
        captured = {
          onSuccess,
          isStale: opts?.isStale ?? (() => false),
        }
        deferredResolve = resolve
      })
  )
  return {
    settle: (result?: SaveResult) => {
      if (!captured) {
        throw new Error('saveGameScore was not called')
      }
      if (!captured.isStale()) {
        captured.onSuccess(
          result ?? { success: true, newAchievements: ['ach-1'] }
        )
      }
      deferredResolve()
    },
    isStale: () => captured?.isStale() ?? false,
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

describe('CircuitHackerScreen save contract (real initializer)', () => {
  let achievementsEarnedSpy: Mock

  beforeEach(() => {
    saveGameScore.mockReset()
    achievementsEarnedSpy = vi.fn()
    window.addEventListener('achievementsEarned', achievementsEarnedSpy)
  })

  afterEach(() => {
    window.removeEventListener('achievementsEarned', achievementsEarnedSpy)
  })

  it('delivers rewards when a save settles after Play again — without reopening Results', async () => {
    const save = mockDeferredSave()
    const { game, view } = await mountAndStart()

    // Solved run: pending result published immediately, save in flight.
    act(() => {
      solveGameForTest(game)
    })
    expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
      'hidden'
    )
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Saving score…'
    )
    // Replay must not have touched the persistence guard yet.
    expect(save.isStale()).toBe(false)

    // Play again while the save is in flight: Results closes, Start
    // opens.
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')
    expect(document.querySelector('#game-status')).not.toHaveClass('hidden')
    expect(screen.getByRole('button', { name: 'Start Game' })).toBeVisible()

    // The real save settles on the Start sheet: the success callback
    // runs (isStale false at settlement) and delivers its reward.
    save.settle()
    await act(async () => {})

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
    const save = mockDeferredSave()
    const { game, view } = await mountAndStart()

    act(() => {
      solveGameForTest(game)
    })
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Saving score…'
    )
    expect(save.isStale()).toBe(false)

    // A NEW run starts before the old save settles.
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'End Game' })).toBeVisible()
    })
    // The new run's start() advanced the initializer's runGuard.
    expect(save.isStale()).toBe(true)

    // Settlement consults the real isStale predicate: the old run's
    // notifications and result updates are suppressed.
    save.settle()
    await act(async () => {})

    expect(achievementsEarnedSpy).not.toHaveBeenCalled()
    expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')
    expect(document.querySelector('#final-score')?.textContent).toBe('0')
    // The new run stays live, untouched by the old save.
    expect(screen.queryByRole('button', { name: 'End Game' })).toBeVisible()

    view.unmount()
  })
})
