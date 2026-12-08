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
import type { CircuitHackerStats } from '@cetus/games/circuit-hacker/types'

const { initializeCircuitHackerGameMock, createHandleSessionMock } = vi.hoisted(
  () => ({
    initializeCircuitHackerGameMock: vi.fn(),
    createHandleSessionMock: vi.fn(),
  })
)

vi.mock('@/lib/games/circuit-hacker/init', () => ({
  initializeCircuitHackerGame: initializeCircuitHackerGameMock,
}))

// Spy wrapper around the real handle-session factory so a test can observe
// whether the island's result gate forwards an outcome to the bundle.
vi.mock('@cetus/app-core', async importOriginal => {
  const actual = await importOriginal<typeof import('@cetus/app-core')>()
  createHandleSessionMock.mockImplementation(actual.createHandleSession)
  return { ...actual, createHandleSession: createHandleSessionMock }
})

import CircuitHackerScreen from './CircuitHackerScreen'

interface CircuitHackerCallbacks {
  onTimeUpdate: (t: number) => void
  onRotation: (n: number) => void
  onStart: () => void
  onEnd: (
    stats: CircuitHackerStats,
    outcome: {
      title: string
      reason?: string
      runToken: number
      saveStatus?: 'pending' | 'saved' | 'unconfirmed'
      saveCode?: string
    }
  ) => void
}

type WindowWithCircuitHackerGame = Window & {
  circuitHackerGame?: { cleanup: () => void }
}
type WindowWithToasts = Window & {
  showAchievementAward?: Mock
  showChallengeComplete?: Mock
}

const fakeStats: CircuitHackerStats = {
  finalScore: 850,
  difficulty: 'easy',
  secondsRemaining: 42,
  rotationsUsed: 7,
  solved: true,
}

async function mountAndInit() {
  const view = render(<CircuitHackerScreen />)
  await waitFor(() => {
    expect(initializeCircuitHackerGameMock).toHaveBeenCalledTimes(1)
  })
  const [host, callbacks] = initializeCircuitHackerGameMock.mock.calls[0]
  return {
    view,
    host: host as HTMLElement,
    callbacks: callbacks as CircuitHackerCallbacks,
  }
}

describe('CircuitHackerScreen', () => {
  let startMock: Mock
  let stopMock: Mock
  let cleanupMock: Mock
  let fakeHandle: {
    start: Mock
    stop: Mock
    cleanup: Mock
    getGame: () => null
  }

  beforeEach(() => {
    vi.clearAllMocks()
    startMock = vi.fn().mockResolvedValue(undefined)
    stopMock = vi.fn()
    cleanupMock = vi.fn()
    fakeHandle = {
      start: startMock,
      stop: stopMock,
      cleanup: cleanupMock,
      getGame: () => null,
    }
    initializeCircuitHackerGameMock.mockResolvedValue(fakeHandle)
    // Toast spies: the island must never install a second toast path.
    ;(window as WindowWithToasts).showAchievementAward = vi.fn()
    ;(window as WindowWithToasts).showChallengeComplete = vi.fn()
  })

  afterEach(() => {
    delete (window as WindowWithToasts).showAchievementAward
    delete (window as WindowWithToasts).showChallengeComplete
  })

  it('mounts the initializer on the ref host element and publishes the debug handle', async () => {
    const { host } = await mountAndInit()

    // SSR/host markup keeps the frozen e2e selectors.
    expect(host.id).toBe('game-canvas-container')
    expect(document.querySelector('#difficulty-select')).not.toBeNull()
    for (const label of [
      'Easy (5×5)',
      'Medium (7×7)',
      'Hard (9×9)',
      'Expert (11×11)',
    ]) {
      expect(screen.getByRole('option', { name: label })).toBeInTheDocument()
    }
    // Idle HUD is byte-equal to the legacy route: pre-start prompt visible,
    // rotation count 0, initial time 180, start shown / stop hidden.
    expect(document.querySelector('#game-status')).not.toHaveClass('hidden')
    expect(document.querySelector('#rotation-count')?.textContent).toBe('0')
    expect(document.querySelector('#time-remaining')?.textContent).toBe('180')
    expect(document.querySelector('#start-btn')).toBeVisible()
    expect(document.querySelector('#stop-btn')).not.toBeVisible()
    expect((window as WindowWithCircuitHackerGame).circuitHackerGame).toBe(
      fakeHandle
    )
  })

  it('starts the selected difficulty through the handle and hides start during setup', async () => {
    let resolveStart: () => void = () => {}
    startMock.mockReturnValue(
      new Promise<void>(resolve => {
        resolveStart = resolve
      })
    )
    await mountAndInit()
    const select = document.querySelector(
      '#difficulty-select'
    ) as HTMLSelectElement

    fireEvent.change(select, { target: { value: 'easy' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))

    // The legacy double-click guard: start hides synchronously while
    // setupPixiJS is pending.
    await waitFor(() => {
      expect(startMock).toHaveBeenCalledWith('easy')
    })
    expect(document.querySelector('#start-btn')).toHaveStyle({
      display: 'none',
    })

    resolveStart()
    await waitFor(() => {
      expect(document.querySelector('#start-btn')).toBeVisible()
    })
  })

  it('drives the run chrome from onStart and projects time/rotation callbacks', async () => {
    const { callbacks } = await mountAndInit()

    callbacks.onStart()
    await waitFor(() => {
      expect(document.querySelector('#start-btn')).toHaveStyle({
        display: 'none',
      })
    })
    expect(document.querySelector('#stop-btn')).toBeVisible()
    expect(document.querySelector('#game-status')).toHaveClass('hidden')
    const select = document.querySelector(
      '#difficulty-select'
    ) as HTMLSelectElement
    expect(select.value).toBe('medium')
    expect(select).toBeDisabled()

    callbacks.onTimeUpdate(119)
    callbacks.onRotation(3)
    await waitFor(() => {
      expect(document.querySelector('#time-remaining')?.textContent).toBe('119')
    })
    expect(document.querySelector('#rotation-count')?.textContent).toBe('3')

    // Repeated identical rotations keep the projection stable without
    // breaking the display.
    callbacks.onRotation(3)
    expect(document.querySelector('#rotation-count')?.textContent).toBe('3')
  })

  it('opens the overlay with the final stats on end and never toasts from the display result', async () => {
    const { callbacks } = await mountAndInit()

    // A live run's first outcome: onStart arms the run, then the end lands.
    act(() => {
      callbacks.onStart()
      callbacks.onEnd(fakeStats, { title: 'CIRCUIT POWERED!', runToken: 1 })
    })

    const overlay = document.querySelector('#game-over-overlay')
    await waitFor(() => {
      expect(overlay).not.toHaveClass('hidden')
    })
    expect(document.querySelector('#game-over-title')?.textContent).toBe(
      'CIRCUIT POWERED!'
    )
    expect(document.querySelector('#final-score')?.textContent).toBe('850')
    expect(document.querySelector('#final-time')?.textContent).toBe('42s')
    expect(document.querySelector('#final-rotations')?.textContent).toBe('7')
    // Non-qualifying outcome carries no save status → no save-status line.
    expect(document.querySelector('#save-status')).toBeNull()
    // Display-only result: the saveGameScore path inside the initializer
    // stays the ONE toast owner — the island forwards nothing.
    const achievementToast = (window as WindowWithToasts)
      .showAchievementAward as Mock
    const challengeToast = (window as WindowWithToasts)
      .showChallengeComplete as Mock
    expect(achievementToast).not.toHaveBeenCalled()
    expect(challengeToast).not.toHaveBeenCalled()
    // Ending is not a run: buttons return to idle, prompt stays hidden.
    expect(document.querySelector('#start-btn')).toBeVisible()
    expect(document.querySelector('#stop-btn')).not.toBeVisible()
  })

  it('shows "Saving score…" while pending and swaps to saved without reopening Results', async () => {
    const { callbacks } = await mountAndInit()

    act(() => {
      callbacks.onStart()
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
      'hidden'
    )
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Saving score…'
    )

    // The real save succeeded: the SAME finished result is replaced in
    // place (same overlay instance, no second finish transition).
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        runToken: 1,
      })
    })
    expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
      'hidden'
    )
    expect(document.querySelector('#game-over-title')?.textContent).toBe(
      'CIRCUIT POWERED!'
    )
    expect(document.querySelector('#save-status')).toBeNull()
    expect(document.querySelector('#final-score')?.textContent).toBe('850')
  })

  it('shows "Score not saved" when the save reports unconfirmed', async () => {
    const { callbacks } = await mountAndInit()

    act(() => {
      callbacks.onStart()
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'unconfirmed',
        saveCode: 'UNAUTHENTICATED',
        runToken: 1,
      })
    })

    // The interim line keeps the save failure visible in the legacy
    // overlay instead of routing it through a fatal error surface.
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Score not saved'
    )
    expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
      'hidden'
    )
  })

  it('ignores a late save update after Play again — Results never reopens', async () => {
    const { callbacks } = await mountAndInit()

    act(() => {
      callbacks.onStart()
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Saving score…'
    )

    // Player returns to Start while the save is still in flight.
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')

    // The save lands afterwards: tagged with the old run token, it must
    // NOT reopen Results or restore the finished result.
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        runToken: 1,
      })
    })
    expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')
    expect(document.querySelector('#game-status')).not.toHaveClass('hidden')
    expect(document.querySelector('#final-score')?.textContent).toBe('0')
  })

  it('rejects a superseded run\u2019s late outcome as the new run\u2019s first result', async () => {
    const { callbacks } = await mountAndInit()

    act(() => {
      callbacks.onStart()
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))

    // A new run starts (onStart) and the OLD run's save lands before the
    // new run finishes: the old result must never return.
    act(() => {
      callbacks.onStart()
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        runToken: 1,
      })
    })
    expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')

    // The new run's own outcome (newer token) is accepted.
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 2,
      })
    })
    expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
      'hidden'
    )
    expect(document.querySelector('#save-status')?.textContent).toBe(
      'Saving score…'
    )
  })

  it('ignores late save-status outcomes after disposal (gate refs cleared in cleanup)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { callbacks, view } = await mountAndInit()

    act(() => {
      callbacks.onStart()
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
      'hidden'
    )

    // Wrap the (about-to-be-disposed) bundle's onEnd so the gate decision
    // is directly observable.
    const bundle = createHandleSessionMock.mock.results[0]?.value as {
      handlers: { onEnd: Mock }
    }
    bundle.handlers.onEnd = vi.fn(bundle.handlers.onEnd)

    view.unmount()
    expect(cleanupMock).toHaveBeenCalledTimes(1)

    // A save settling after disposal — success and the thrown-save
    // unconfirmed path — must not pass the cleared result gate.
    expect(() =>
      act(() => {
        callbacks.onEnd(fakeStats, {
          title: 'CIRCUIT POWERED!',
          saveStatus: 'saved',
          runToken: 1,
        })
        callbacks.onEnd(fakeStats, {
          title: 'CIRCUIT POWERED!',
          saveStatus: 'unconfirmed',
          runToken: 1,
        })
      })
    ).not.toThrow()
    expect(bundle.handlers.onEnd).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('stops through the handle and returns to the pre-start prompt via Play Again', async () => {
    const { callbacks } = await mountAndInit()

    callbacks.onStart()
    await waitFor(() => {
      expect(document.querySelector('#stop-btn')).toBeVisible()
    })
    callbacks.onTimeUpdate(95)
    callbacks.onRotation(4)

    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    expect(stopMock).toHaveBeenCalledTimes(1)

    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'GAME OVER',
        reason: 'manual',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(document.querySelector('#game-over-overlay')).not.toHaveClass(
        'hidden'
      )
    })

    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    await waitFor(() => {
      expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')
    })
    // Play again goes explicitly idle: prompt visible, start shown, stop
    // hidden, difficulty re-enabled — and score/time/rotations reset
    // (selected tier retained) with no lingering finished status.
    expect(document.querySelector('#game-status')).not.toHaveClass('hidden')
    expect(document.querySelector('#start-btn')).toBeVisible()
    expect(document.querySelector('#stop-btn')).not.toBeVisible()
    expect(
      document.querySelector('#difficulty-select') as HTMLSelectElement
    ).toBeEnabled()
    expect(document.querySelector('#final-score')?.textContent).toBe('0')
    expect(document.querySelector('#time-remaining')?.textContent).toBe('180')
    expect(document.querySelector('#rotation-count')?.textContent).toBe('0')
  })

  it('restores the buttons when handle.start rejects', async () => {
    startMock.mockRejectedValueOnce(new Error('boom'))
    await mountAndInit()

    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))

    const errorSurface = document.querySelector('#game-error')
    await waitFor(() => {
      expect(errorSurface).not.toHaveClass('hidden')
    })
    expect(document.querySelector('#game-error-title')?.textContent).toBe(
      'Failed to Start Game'
    )
    expect(document.querySelector('#game-error-message')?.textContent).toBe(
      'boom'
    )
    expect(document.querySelector('#start-btn')).toBeVisible()
    expect(
      document.querySelector('#difficulty-select') as HTMLSelectElement
    ).toBeEnabled()
  })

  it('cleans up the handle and deletes the debug handle on unmount', async () => {
    const { view } = await mountAndInit()
    expect(
      (window as WindowWithCircuitHackerGame).circuitHackerGame
    ).toBeDefined()

    view.unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithCircuitHackerGame).circuitHackerGame
    ).toBeUndefined()
  })
})
