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
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { CircuitHackerStats } from '@cetus/games/circuit-hacker/types'

const {
  initializeCircuitHackerGameMock,
  createHandleSessionMock,
  recordsClient,
  captureBestBaselineMock,
} = vi.hoisted(() => ({
  initializeCircuitHackerGameMock: vi.fn(),
  // Spy wrapper around the real handle-session factory so tests can
  // observe whether the island's result gate forwards an outcome to the
  // bundle.
  createHandleSessionMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
  captureBestBaselineMock: vi.fn(),
}))

vi.mock('@/lib/games/circuit-hacker/init', () => ({
  initializeCircuitHackerGame: initializeCircuitHackerGameMock,
}))

vi.mock('@cetus/app-core', async importOriginal => {
  const actual = await importOriginal<typeof import('@cetus/app-core')>()
  createHandleSessionMock.mockImplementation(actual.createHandleSession)
  return { ...actual, createHandleSession: createHandleSessionMock }
})

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

// Spy wrapper around the real captureBestBaseline: the shared records
// hook calls it when the initializer's onStart callback runs.
vi.mock('@/components/games/standard/useGameRecords', async importOriginal => {
  const actual =
    await importOriginal<
      typeof import('@/components/games/standard/useGameRecords')
    >()
  return {
    ...actual,
    captureBestBaseline: (
      best: Parameters<typeof actual.captureBestBaseline>[0]
    ) => {
      captureBestBaselineMock(best)
      return actual.captureBestBaseline(best)
    },
  }
})

import CircuitHackerScreen from './CircuitHackerScreen'
import { installDialogStubs } from '@/test/dialog-stubs'

interface CircuitHackerCallbacks {
  onTimeUpdate: (t: number) => void
  onRotation: (n: number) => void
  onStart: () => void
  onEnd: (
    stats: CircuitHackerStats,
    outcome: {
      title: string
      reason?: 'timeout' | 'manual'
      runToken: number
      saveStatus?: 'pending' | 'saved' | 'unconfirmed'
      saveCode?: string
    }
  ) => void
}

interface FakeHandle {
  start: Mock
  stop: Mock
  cleanup: Mock
  getGame: () => null
  getResult?: () => {
    score: number
    saveStatus?: string
    saveCode?: string
    stats?: {
      secondsRemaining?: number
      timeElapsed?: number
      gameCompleted?: boolean
    }
  } | null
}

type WindowWithCircuitHackerGame = Window & {
  circuitHackerGame?: FakeHandle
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

const manualStats: CircuitHackerStats = {
  finalScore: 0,
  difficulty: 'medium',
  secondsRemaining: 0,
  rotationsUsed: 4,
  solved: false,
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

function boardHost(): HTMLElement {
  const host = document.querySelector('.std-board-host')
  if (!host) {
    throw new Error('board host missing')
  }
  return host as HTMLElement
}

async function renderReady(signedIn = false) {
  const view = render(<CircuitHackerScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initializeCircuitHackerGameMock).toHaveBeenCalledTimes(1)
  })
  const [host, callbacks] = initializeCircuitHackerGameMock.mock.calls[0]
  // The session commits a tick after init resolves — wait, never assume.
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  return {
    view,
    container: view.container,
    host: host as HTMLElement,
    callbacks: callbacks as CircuitHackerCallbacks,
  }
}

/** Start clicked + the initializer's actual-start callback delivered. */
async function renderStarted(signedIn = false) {
  const ctx = await renderReady(signedIn)
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  // The stub start() resolves without driving the game; the real
  // initializer reports the actual start through onStart.
  act(() => {
    ctx.callbacks.onStart()
  })
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
    expect(boardHost()).toHaveFocus()
  })
  return ctx
}

describe('CircuitHackerScreen (standard game shell)', () => {
  let fakeHandle: FakeHandle
  let startMock: Mock
  let stopMock: Mock
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    captureBestBaselineMock.mockReset()
    restoreDialogStubs = installDialogStubs()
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
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the shell board host, keeps #game-canvas-container and publishes the debug handle', async () => {
    const { host } = await renderReady()

    // The frozen e2e host id the initializer resolves lives INSIDE the
    // shell's square host; the initializer mounts onto it directly.
    expect(host.id).toBe('game-canvas-container')
    expect(boardHost()).toContainElement(host)
    expect(initializeCircuitHackerGameMock.mock.calls[0][0]).toBe(host)
    expect((window as WindowWithCircuitHackerGame).circuitHackerGame).toBe(
      fakeHandle
    )

    // Idle HUD: score 0, the default tier's full timer, rotations 0.
    expect(document.querySelector('#circuit-hacker-score')?.textContent).toBe(
      '0'
    )
    expect(document.querySelector('#circuit-hacker-time')?.textContent).toBe(
      '03:00'
    )
    expect(
      document.querySelector('#circuit-hacker-rotations')?.textContent
    ).toBe('0')
    expect(document.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('shows the Start sheet first: Medium checked, controls disabled until ready', async () => {
    render(<CircuitHackerScreen signedIn={false} />)

    const dialog = sheetDialog()
    expect(dialog.open).toBe(true)
    expect(dialog).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Circuit Hacker' })
    ).toBeInTheDocument()
    // Exactly three concise rules.
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    const medium = screen.getByRole('radio', { name: '7 × 7' })
    expect(medium).toBeChecked()
    expect(screen.getByRole('radio', { name: '5 × 5' })).not.toBeChecked()
    // Disabled until the async mount resolves — an eager selection would
    // be silently lost.
    expect(medium).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.getByRole('radio', { name: '7 × 7' })).toBeEnabled()
  })

  it('selecting Expert updates the timer base to the tier duration (300s → 05:00)', async () => {
    const { container } = await renderReady()

    fireEvent.click(screen.getByRole('radio', { name: '11 × 11' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: '11 × 11' })).toBeChecked()
    })
    // Idle projection follows the selected tier.
    expect(container.querySelector('#circuit-hacker-time')?.textContent).toBe(
      '05:00'
    )
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )

    // Back to the default tier: the base follows again.
    fireEvent.click(screen.getByRole('radio', { name: '7 × 7' }))
    await waitFor(() => {
      expect(container.querySelector('#circuit-hacker-time')?.textContent).toBe(
        '03:00'
      )
    })
  })

  it('caps the board by the tier NATURAL size — cols × 48 (F9)', async () => {
    const { container } = await renderReady()
    const board = () =>
      container.querySelector<HTMLElement>('#game-board') as HTMLElement
    const maxPx = () => board().style.getPropertyValue('--std-board-max')

    // Default Medium: 7 cols × 48 = 336px.
    expect(maxPx()).toBe('336px')

    // Easy: 5 × 48 = 240px — the logical board is never upscaled beyond
    // its natural size.
    fireEvent.click(screen.getByRole('radio', { name: '5 × 5' }))
    await waitFor(() => {
      expect(maxPx()).toBe('240px')
    })

    // Expert: 11 × 48 = 528px (the previous fixed cap).
    fireEvent.click(screen.getByRole('radio', { name: '11 × 11' }))
    await waitFor(() => {
      expect(maxPx()).toBe('528px')
    })
  })

  it('starts through the handle with a pending guard: double click starts once, dialog closes, board focused', async () => {
    let resolveStart: () => void = () => {}
    // Mimic the initializer's in-flight guard: a second overlapping
    // start() is rejected instead of interleaving a second renderer.
    startMock.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          resolveStart = resolve
        })
    )
    startMock.mockImplementationOnce(() =>
      Promise.reject(new Error('Circuit Hacker start is already in progress'))
    )
    const { callbacks } = await renderReady()

    const startButton = screen.getByRole('button', { name: 'Start' })
    fireEvent.click(startButton)
    // Double click: the pending state re-renders with the button disabled,
    // so the second activation never reaches the handle — starts once.
    expect(startButton).toBeDisabled()
    fireEvent.click(startButton)
    expect(startMock).toHaveBeenCalledTimes(1)

    resolveStart()
    // The actual start arrives through onStart; a failed start never
    // closes the sheet.
    act(() => {
      callbacks.onStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(boardHost()).toHaveFocus()
    })
    // Running: End run tool visible, no error behind the closed sheet.
    expect(screen.getByRole('button', { name: 'End run' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
  })

  it('a same-tick second Start activation never reaches the handle or clears the pending guard', async () => {
    let resolveStart: () => void = () => {}
    startMock.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          resolveStart = resolve
        })
    )
    startMock.mockImplementationOnce(() =>
      Promise.reject(new Error('Circuit Hacker start is already in progress'))
    )
    const { callbacks } = await renderReady()

    const startButton = screen.getByRole('button', { name: 'Start' })
    // Both activations in ONE act batch: React has not committed
    // startPending (or the disabled prop) between them, so only the
    // handler's synchronous ref guard can stop the second start.
    act(() => {
      startButton.click()
      startButton.click()
    })
    // Let any second-start rejection chain settle.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(startMock).toHaveBeenCalledTimes(1)
    expect(startButton).toBeDisabled()
    expect(sheetDialog().textContent).not.toContain('Could not start the run.')

    resolveStart()
    act(() => {
      callbacks.onStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
  })

  it('the End run tool exists only while running, calls the existing stop and yields Results "Game over" (no pause)', async () => {
    const { callbacks } = await renderReady()
    // Idle: no End run tool on the Start sheet.
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // Running: the tool preserves the manual stop; no Pause tool anywhere.
    const endRun = screen.getByRole('button', { name: 'End run' })
    expect(endRun).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()

    fireEvent.click(endRun)
    expect(stopMock).toHaveBeenCalledTimes(1)
    // The manual outcome arrives through the REAL onEnd → uniform Results.
    act(() => {
      callbacks.onEnd(manualStats, {
        title: 'GAME OVER',
        reason: 'manual',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'Game over' })
    ).toBeInTheDocument()
    // Ended is not running: the tool is gone and the run was never paused.
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
  })

  it('Help from the board does not pause and shows the time-keeps-running note', async () => {
    const { callbacks } = await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(sheetDialog().open).toBe(true)
    })
    // Nonpausable: the run keeps running behind the sheet (the End run
    // tool is still mounted for the live run) and the note warns.
    expect(screen.getByRole('button', { name: 'End run' })).toBeInTheDocument()
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    // Accordion: Rules expanded, Scoring and Controls collapsed.
    const details = document.querySelectorAll('details')
    expect(details).toHaveLength(3)
    expect(details[0].querySelector('summary')).toHaveTextContent('Rules')
    expect(details[0]).toHaveAttribute('open')

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    // Still running — never paused, so back needed no resume.
    expect(screen.getByRole('button', { name: 'End run' })).toBeInTheDocument()
    expect(boardHost()).toHaveFocus()
    // The callbacks still drive the HUD live behind the closed sheet.
    act(() => {
      callbacks.onTimeUpdate(119)
      callbacks.onRotation(3)
    })
    expect(document.querySelector('#circuit-hacker-time')?.textContent).toBe(
      '01:59'
    )
    expect(
      document.querySelector('#circuit-hacker-rotations')?.textContent
    ).toBe('3')
    // Repeated identical rotations keep the projection stable.
    act(() => {
      callbacks.onRotation(3)
    })
    expect(
      document.querySelector('#circuit-hacker-rotations')?.textContent
    ).toBe('3')
  })

  it('Help from the Start sheet shows no time-keeps-running note while idle', async () => {
    await renderReady()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    // No run is live from Start — the timer warning would be false.
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
  })

  it('Records from the board does not pause and the time note appears only while a run is live', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    const { callbacks } = await renderReady()

    // From Start: no run is active — no time warning. Two Records buttons
    // exist (title-row tool + Start sheet action); take the sheet's.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    // From the board while running: the clock keeps going — warn.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    // The live run's End run tool is still mounted behind the sheet.
    expect(screen.getByRole('button', { name: 'End run' })).toBeInTheDocument()

    // From Results: the run is over — no time warning either.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    act(() => {
      callbacks.onEnd(manualStats, {
        title: 'GAME OVER',
        reason: 'manual',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // Only the title-row tool remains while Results is open — the Results
    // sheet has its own Records action.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
  })

  it('the Help time note appears only while a run is live (absent from Start and Results)', async () => {
    const { callbacks } = await renderReady()

    // From Start: no run is active — no time warning. Two Help entries
    // exist (title-row tool + Start sheet action); take the sheet's.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    // From the board while running: the clock keeps going — warn.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // From Results: the run is over — no time warning either.
    act(() => {
      callbacks.onEnd(manualStats, {
        title: 'GAME OVER',
        reason: 'manual',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
  })

  it('finishing solved opens Results with the three stats, the record line and a live save-status line', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    const { callbacks } = await renderReady(true)
    expect(recordsClient.getBestScore).toHaveBeenCalledWith('circuit_hacker')
    expect(screen.getByText('Best · 120')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    // The baseline captured at actual start, before the run.
    expect(captureBestBaselineMock).toHaveBeenCalledTimes(1)

    // First outcome of the live run: pending save published immediately.
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'Circuit powered!' })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('850')
    // The three stats (HUD labels repeat 'Score'/'Time'/'Rotations', so
    // scope to the sheet).
    const results = within(sheetDialog())
    expect(results.getByText('Time left')).toBeInTheDocument()
    expect(results.getByText('42s')).toBeInTheDocument()
    expect(results.getByText('Rotations')).toBeInTheDocument()
    expect(results.getByText('7')).toBeInTheDocument()
    expect(results.getByText('Difficulty')).toBeInTheDocument()
    expect(results.getByText('5 × 5')).toBeInTheDocument()
    // Pending save: pending never qualifies as a New best.
    expect(results.getByText('Previous best')).toBeInTheDocument()
    expect(document.querySelector('.std-record-value')?.textContent).toBe('120')
    expect(results.queryByText('New best')).not.toBeInTheDocument()
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Saving score…'
    )

    // The real save settled: the SAME finished run is replaced in place —
    // the line re-renders, Results neither closes nor reopens.
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        runToken: 1,
      })
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    expect(sheetDialog().open).toBe(true)
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Score saved'
    )
    expect(document.querySelector('#final-score')?.textContent).toBe('850')
    // A confirmed score above the known best is a New best.
    expect(screen.getByText('New best')).toBeInTheDocument()
  })

  it('a save settling after Play again never reopens Results (run gates)', async () => {
    const { callbacks } = await renderStarted()
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Saving score…'
    )

    // Player returns to Start while the save is still in flight.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })

    // The save lands afterwards: tagged with the old run token and the UI
    // no longer displays that run — it must NOT reopen Results or restore
    // the finished result.
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        runToken: 1,
      })
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(document.querySelector('#final-score')).toBeNull()
    expect(document.querySelector('#circuit-hacker-score')?.textContent).toBe(
      '0'
    )
  })

  it('a superseded save settlement still refreshes records after Play again', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    const { callbacks } = await renderStarted(true)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(1)
    })
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    // Play again tracks the pending save and refreshes once; the late
    // settlement below must refresh again through the records bridge even
    // though the session/UI drop the stale outcome.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
  })

  it('rejects a superseded run\u2019s late outcome as the new run\u2019s first result', async () => {
    const { callbacks } = await renderStarted()
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))

    // A new run starts (onStart) and the OLD run's save lands before the
    // new run finishes: the old result must never return.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        runToken: 1,
      })
    })
    expect(screen.getByRole('button', { name: 'End run' })).toBeInTheDocument()

    // The new run's own outcome (newer token) is accepted.
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 2,
      })
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Saving score…'
    )
  })

  it('Play again calls onIdle explicitly, resets the projection and returns to Start with the tier retained (no auto-start)', async () => {
    const { callbacks } = await renderReady()
    fireEvent.click(screen.getByRole('radio', { name: '9 × 9' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: '9 × 9' })).toBeChecked()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onStart()
    })
    act(() => {
      callbacks.onTimeUpdate(37)
      callbacks.onRotation(5)
    })
    act(() => {
      callbacks.onEnd(manualStats, {
        title: 'GAME OVER',
        reason: 'manual',
        runToken: 1,
      })
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    const bundle = createHandleSessionMock.mock.results[0]?.value as {
      handlers: { onIdle: Mock }
    }
    // Wrap the (stable) handler so the explicit idle is directly
    // observable.
    bundle.handlers.onIdle = vi.fn(bundle.handlers.onIdle)
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))

    // Explicit idle through the handle-session handler.
    expect(bundle.handlers.onIdle).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    // The retained tier's initial values — never a silent auto-start.
    expect(screen.getByRole('radio', { name: '9 × 9' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '9 × 9' })).toBeEnabled()
    expect(document.querySelector('#circuit-hacker-time')?.textContent).toBe(
      '04:00'
    )
    expect(
      document.querySelector('#circuit-hacker-rotations')?.textContent
    ).toBe('0')
    expect(document.querySelector('#circuit-hacker-score')?.textContent).toBe(
      '0'
    )
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })

  it('surfaces fatal init errors with a Retry that re-runs initialization', async () => {
    initializeCircuitHackerGameMock.mockRejectedValue(
      new Error('Failed to initialize PixiJS')
    )
    render(<CircuitHackerScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not load the game.'
    )
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    initializeCircuitHackerGameMock.mockResolvedValue(fakeHandle)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(initializeCircuitHackerGameMock).toHaveBeenCalledTimes(2)
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a REJECTED CHUNK LOAD (dynamic import outside the module) still surfaces the Retry', async () => {
    // The import itself rejects — the mount must catch it (F3) instead of
    // leaving Start permanently disabled with no recovery.
    vi.resetModules()
    vi.doMock('@/lib/games/circuit-hacker/init', () => {
      throw new TypeError('Failed to fetch dynamically imported module')
    })
    try {
      render(<CircuitHackerScreen signedIn={false} />)
      await waitFor(
        () => {
          expect(screen.getByRole('alert')).toBeInTheDocument()
        },
        { timeout: 5000 }
      )
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not load the game.'
      )
      expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

      // Restore the module so the Retry re-runs initialization cleanly.
      vi.doMock('@/lib/games/circuit-hacker/init', () => ({
        initializeCircuitHackerGame: initializeCircuitHackerGameMock,
      }))
      initializeCircuitHackerGameMock.mockResolvedValue(fakeHandle)
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

      await waitFor(() => {
        expect(initializeCircuitHackerGameMock).toHaveBeenCalledTimes(1)
        expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
      })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    } finally {
      vi.doMock('@/lib/games/circuit-hacker/init', () => ({
        initializeCircuitHackerGame: initializeCircuitHackerGameMock,
      }))
      vi.resetModules()
    }
  })

  it('does not initialize when unmounted while the chunk import is in flight', async () => {
    const view = render(<CircuitHackerScreen signedIn={false} />)
    // Unmount before the mount's dynamic import resolves: the disposed
    // guard must stop it from initializing a detached board.
    view.unmount()
    await act(async () => {})
    expect(initializeCircuitHackerGameMock).not.toHaveBeenCalled()
  })

  it('a rejected start keeps the Start sheet with a Retry that restarts cleanly', async () => {
    startMock.mockRejectedValueOnce(new Error('boom'))
    const { callbacks } = await renderReady()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    // No `started` send: the Start sheet stays open with the recovery.
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not start the run.'
      )
    })
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()

    // Retry (the once-mock is consumed → the real start): running, sheet
    // closed, board focused.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    act(() => {
      callbacks.onStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(boardHost()).toHaveFocus()
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End run' })).toBeInTheDocument()
  })

  it('never toasts from the display result (the initializer stays the single notification path)', async () => {
    const { callbacks } = await renderStarted()
    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        runToken: 1,
      })
      callbacks.onEnd(manualStats, {
        title: 'GAME OVER',
        reason: 'manual',
        runToken: 2,
      })
    })
    const achievementToast = (window as WindowWithToasts)
      .showAchievementAward as Mock
    const challengeToast = (window as WindowWithToasts)
      .showChallengeComplete as Mock
    expect(achievementToast).not.toHaveBeenCalled()
    expect(challengeToast).not.toHaveBeenCalled()
  })

  it('getResult() returns null before finish and a detached clone of the result after', async () => {
    const { callbacks } = await renderStarted()
    const handle = (window as WindowWithCircuitHackerGame).circuitHackerGame
    expect(typeof handle?.getResult).toBe('function')
    expect(handle?.getResult?.()).toBeNull()

    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'saved',
        saveCode: undefined,
        runToken: 1,
      })
    })
    expect(handle?.getResult?.()).toMatchObject({
      score: 850,
      saveStatus: 'saved',
      // Shared BaseGameStats fields populated from the Circuit Hacker
      // stats: easy duration 120 - 42s remaining = 78s elapsed.
      stats: {
        secondsRemaining: 42,
        timeElapsed: 78,
        gameCompleted: true,
      },
    })
    // Detached clone per call: a debug caller cannot mutate the cached
    // result the app reads, nested stats included.
    const first = handle?.getResult?.()
    expect(handle?.getResult?.()).not.toBe(first)
    expect(handle?.getResult?.()?.stats).not.toBe(first?.stats)
    if (first?.stats) {
      first.stats.secondsRemaining = 999
    }
    expect(handle?.getResult?.()?.stats).toMatchObject({
      secondsRemaining: 42,
      timeElapsed: 78,
      gameCompleted: true,
    })
  })

  it('getResult() populates the shared stats fields for a failed run', async () => {
    const { callbacks } = await renderStarted()
    const handle = (window as WindowWithCircuitHackerGame).circuitHackerGame
    act(() => {
      callbacks.onEnd(manualStats, {
        title: 'GAME OVER',
        reason: 'manual',
        runToken: 1,
      })
    })
    // Medium duration 180 - 0s remaining = 180s elapsed, not completed.
    expect(handle?.getResult?.()).toMatchObject({
      score: 0,
      stats: {
        secondsRemaining: 0,
        timeElapsed: 180,
        gameCompleted: false,
      },
    })
  })

  it('ignores late save-status outcomes after disposal (gate refs cleared in cleanup)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { callbacks, view } = await renderStarted()

    act(() => {
      callbacks.onEnd(fakeStats, {
        title: 'CIRCUIT POWERED!',
        saveStatus: 'pending',
        runToken: 1,
      })
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')

    // Wrap the (about-to-be-disposed) bundle's onEnd so the gate decision
    // is directly observable.
    const bundle = createHandleSessionMock.mock.results[0]?.value as {
      handlers: { onEnd: Mock }
    }
    bundle.handlers.onEnd = vi.fn(bundle.handlers.onEnd)

    view.unmount()
    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithCircuitHackerGame).circuitHackerGame
    ).toBeUndefined()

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
})
