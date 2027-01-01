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
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'

const {
  initializeSatelliteSyncMock,
  createHandleSessionMock,
  recordsClient,
  captureBestBaselineMock,
  saveGameScoreMock,
} = vi.hoisted(() => ({
  initializeSatelliteSyncMock: vi.fn(),
  // Spy wrapper around the real handle-session factory so tests can
  // observe whether the island's result gate forwards an outcome to the
  // bundle.
  createHandleSessionMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
  captureBestBaselineMock: vi.fn(),
  // jsdom never issues a real POST: the real initializer (integrated
  // tests only) submits through this mock, every other test stubs init.
  saveGameScoreMock: vi.fn(async () => {}),
}))

vi.mock('@/lib/games/satellite-sync/init', () => ({
  initializeSatelliteSync: initializeSatelliteSyncMock,
}))

// The REAL initializer (mounted by the integrated tests via
// vi.importActual) loads PixiJS through this module — jsdom gets the same
// fake renderer init.test.ts uses. Every other test stubs init itself and
// never loads this module.
vi.mock('pixi.js', () => {
  const mockApp = {
    canvas: document.createElement('canvas'),
    screen: { width: 520, height: 520 },
    init: vi.fn().mockResolvedValue(undefined),
    stage: { addChild: vi.fn() },
    destroy: vi.fn(),
  }
  return {
    Application: vi.fn(function () {
      return mockApp
    }),
    Graphics: vi.fn(function (this: unknown) {
      return {
        clear: vi.fn(),
        circle: vi.fn().mockReturnThis(),
        moveTo: vi.fn().mockReturnThis(),
        lineTo: vi.fn().mockReturnThis(),
        stroke: vi.fn().mockReturnThis(),
        fill: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      }
    }),
  }
})

vi.mock('@/lib/services/scoreService', () => ({
  submitScore: vi
    .fn()
    .mockResolvedValue({ success: true, newAchievements: [] }),
  saveGameScore: saveGameScoreMock,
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
// hook calls it when a run actually starts.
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

import SatelliteSyncScreen from './SatelliteSyncScreen'
import { installDialogStubs } from '@/test/dialog-stubs'
import type {
  SatelliteSyncHandle,
  SatelliteSyncRunOutcome,
} from '@/lib/games/satellite-sync/init'

interface SatelliteSyncCallbacks {
  onGameStart: () => void
  onTimeUpdate: (seconds: number) => void
  onScoreUpdate: (score: number) => void
  onLock: (info: { combo: number; multiplier: number }) => void
  onComboReset: () => void
  onLevelClear: (levelNumber: number) => void
  onFail: (levelNumber: number, finalScore: number) => void
  onWin: (finalScore: number) => void
  onRunEnded?: (outcome: SatelliteSyncRunOutcome) => void
}

type WindowWithSatelliteSyncGame = Window & {
  satelliteSyncGame?: { cleanup: () => void }
}
type WindowWithToasts = Window & {
  showAchievementAward?: Mock
  showChallengeComplete?: Mock
}

function outcome(
  overrides: Partial<SatelliteSyncRunOutcome> = {}
): SatelliteSyncRunOutcome {
  return {
    completed: true,
    score: 850,
    runToken: 1,
    resultStats: { targetsLocked: 3, bestCombo: 2, levelReached: 2 },
    ...overrides,
  }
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

function snapshotResult(): { saveStatus?: string } | null {
  const bundle = createHandleSessionMock.mock.results[0]?.value as
    { session: { getCachedSnapshot(): { result: unknown } } } | undefined
  return (bundle?.session.getCachedSnapshot().result ?? null) as {
    saveStatus?: string
  } | null
}

function snapshotResultNull(): void {
  const bundle = createHandleSessionMock.mock.results[0]?.value as
    { session: { getCachedSnapshot(): { result: unknown } } } | undefined
  expect(bundle?.session.getCachedSnapshot().result ?? null).toBeNull()
}

async function renderReady(signedIn = false) {
  const view = render(<SatelliteSyncScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initializeSatelliteSyncMock).toHaveBeenCalledTimes(1)
  })
  const [host, callbacks] = initializeSatelliteSyncMock.mock.calls[0]
  // The session commits a tick after init resolves — wait, never assume.
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  return {
    view,
    container: view.container,
    host: host as HTMLElement,
    callbacks: callbacks as SatelliteSyncCallbacks,
  }
}

/** Start clicked + the initializer's actual-start callback delivered. */
async function renderStarted(signedIn = false) {
  const ctx = await renderReady(signedIn)
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  // The stub start() resolves without driving the game; the real
  // initializer reports the actual start through onGameStart.
  act(() => {
    ctx.callbacks.onGameStart()
  })
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
    expect(boardHost()).toHaveFocus()
  })
  return ctx
}

describe('SatelliteSyncScreen (standard game shell, handle pattern)', () => {
  let fakeHandle: {
    start: Mock
    stop: Mock
    cleanup: Mock
    getGame: () => null
  }
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    captureBestBaselineMock.mockReset()
    restoreDialogStubs = installDialogStubs()
    fakeHandle = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      cleanup: vi.fn(),
      getGame: () => null,
    }
    initializeSatelliteSyncMock.mockResolvedValue(fakeHandle)
    // Toast spies: the island must never install a second toast path.
    ;(window as WindowWithToasts).showAchievementAward = vi.fn()
    ;(window as WindowWithToasts).showChallengeComplete = vi.fn()
  })

  afterEach(() => {
    delete (window as WindowWithToasts).showAchievementAward
    delete (window as WindowWithToasts).showChallengeComplete
    restoreDialogStubs()
    cleanup()
  })

  it('mounts the initializer on the shell board host, keeps #game-canvas-container and publishes the debug handle', async () => {
    const { host } = await renderReady()

    // The frozen e2e host id the initializer resolves lives INSIDE the
    // shell's square host; the initializer mounts onto it directly.
    expect(host.id).toBe('game-canvas-container')
    expect(boardHost()).toContainElement(host)
    expect(initializeSatelliteSyncMock.mock.calls[0][0]).toBe(host)
    expect((window as WindowWithSatelliteSyncGame).satelliteSyncGame).toBe(
      fakeHandle
    )
  })

  it('shows the Start sheet first with no start option, and the square board capped at 520px', async () => {
    const { container } = await renderReady()

    const dialog = sheetDialog()
    expect(dialog.open).toBe(true)
    expect(dialog).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Satellite Sync' })
    ).toBeInTheDocument()
    // Exactly three concise rules; no Start option (no dock, no segments).
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.queryByRole('radio')).toBeNull()

    // boardAspect={1} + boardMaxPx={520} (spec row).
    const board = container.querySelector<HTMLElement>('#game-board')
    expect(board?.style.getPropertyValue('--std-board-aspect')).toBe('1')
    expect(board?.style.getPropertyValue('--std-board-max')).toBe('520px')
  })

  it('renders the four HUD items in order Score/Time/Level/Combo with the idle level-1 projection', async () => {
    const { container } = await renderReady()

    const labels = Array.from(
      container.querySelectorAll('.std-hud-row .std-stat-label')
    ).map(el => el.textContent)
    expect(labels).toEqual(['Score', 'Time', 'Level', 'Combo'])
    expect(document.querySelector('#satellite-sync-score')?.textContent).toBe(
      '0'
    )
    expect(document.querySelector('#satellite-sync-time')?.textContent).toBe(
      '60s'
    )
    expect(document.querySelector('#satellite-sync-level')?.textContent).toBe(
      '1'
    )
    expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
      '×1'
    )
    // Level 1 budget (60s): the timer bar starts full.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('divides the timer bar by the ACTIVE level budget (level 1 → 60, level 2 → 55)', async () => {
    const { container, callbacks } = await renderStarted()

    // Level 1 (60s): half gone → 50%.
    act(() => {
      callbacks.onTimeUpdate(30)
    })
    await waitFor(() => {
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '50'
      )
    })

    // Level 1 cleared → the projection follows level 2's 55s budget.
    act(() => {
      callbacks.onLevelClear(1)
      callbacks.onTimeUpdate(55)
    })
    await waitFor(() => {
      expect(document.querySelector('#satellite-sync-level')?.textContent).toBe(
        '2'
      )
    })
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
    // 28/55 ≈ 51% — a stale 60s denominator would read 47%.
    act(() => {
      callbacks.onTimeUpdate(28)
    })
    await waitFor(() => {
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '51'
      )
    })
    expect(document.querySelector('#satellite-sync-time')?.textContent).toBe(
      '28s'
    )
  })

  it('starts through the handle with a pending guard: double click starts once, dialog closes, board focused', async () => {
    let resolveStart: () => void = () => {}
    fakeHandle.start.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          resolveStart = resolve
        })
    )
    const { container } = await renderReady()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(fakeHandle.start).toHaveBeenCalledTimes(1)
    })

    // The actual start closes the sheet and focuses the board host.
    act(() => {
      resolveStart()
      ;(
        initializeSatelliteSyncMock.mock.calls[0][1] as SatelliteSyncCallbacks
      ).onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(boardHost()).toHaveFocus()
    })
    // No legacy pre-start prompt or button pair survives.
    expect(container.querySelector('#game-status')).toBeNull()
    expect(container.querySelector('#game-error')).toBeNull()
  })

  it('the End run tool exists only while running, calls the existing stop and returns to the Start sheet with zero POSTs', async () => {
    await renderStarted()

    const endRun = screen.getByRole('button', { name: 'End run' })
    expect(endRun).toBeInTheDocument()
    expect(endRun).toHaveAttribute('data-game-key-passthrough', '')
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()

    fireEvent.click(endRun)
    expect(fakeHandle.stop).toHaveBeenCalledTimes(1)
    // The initializer fires NO outcome on a manual stop: the island drives
    // the idle transition, the Start sheet reopens and nothing is pending.
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    expect(snapshotResultNull())
    expect(saveGameScoreMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
  })

  it('Help shows the three sections; the nonpausable note appears only while a run is live', async () => {
    // From the idle Start sheet: no warning.
    await renderReady()
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).toBeNull()
    for (const section of ['Rules', 'Scoring', 'Controls']) {
      expect(screen.getByText(section)).toBeInTheDocument()
    }
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    // From the board while running: the clock keeps going — warn.
    const callbacks = initializeSatelliteSyncMock.mock
      .calls[0][1] as SatelliteSyncCallbacks
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Start' })
    )
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    // The board keeps playing behind the sheet: the run was never paused.
    act(() => {
      callbacks.onScoreUpdate(150)
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(document.querySelector('#satellite-sync-score')?.textContent).toBe(
      '150'
    )
  })

  it('Records carries the nonpausable note only while a run is live', async () => {
    await renderStarted(true)
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'satellite_sync',
      gameName: 'Satellite Sync',
      viewerAuthenticated: true,
      leaderboard: [],
    })

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    fireEvent.click(within(sheetDialog()).getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
  })

  it('eligible runs settle pending → saved in Results; the record line refreshes once settled', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 700 })
    const { callbacks } = await renderReady(true)
    await waitFor(() => {
      expect(screen.getByText('Best · 700')).toBeInTheDocument()
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledWith('satellite_sync')

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    // Baseline captured at actual start.
    expect(captureBestBaselineMock).toHaveBeenCalledTimes(1)
    // First outcome of the live run: pending published immediately.
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'pending' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'MISSION COMPLETE!' })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('850')
    // Exactly the three brief stats, in order.
    const statValues = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(el => el.textContent)
    expect(statValues).toEqual(['3', '2', '2'])
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Saving score…'
    )

    // The real save settled: the SAME finished run replaced in place.
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'saved' }))
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    expect(sheetDialog().open).toBe(true)
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Score saved'
    )
  })

  it('a zero-point finish shows local Results with NO save line and never pending', async () => {
    const { callbacks } = await renderStarted()

    act(() => {
      callbacks.onRunEnded?.(
        outcome({ completed: false, score: 0, saveStatus: undefined })
      )
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      screen.getByRole('heading', { level: 2, name: "TIME'S UP!" })
    ).toBeInTheDocument()
    expect(document.querySelector('.std-save-status')).toBeNull()
    expect(snapshotResult()?.saveStatus).toBeUndefined()
    expect(saveGameScoreMock).not.toHaveBeenCalled()
  })

  it('a save settling after Play again never reopens Results (run gates)', async () => {
    const { callbacks } = await renderStarted()
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'pending' }))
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
    // The idle projection reset to the level-1 opening values.
    expect(document.querySelector('#satellite-sync-time')?.textContent).toBe(
      '60s'
    )
    expect(document.querySelector('#satellite-sync-level')?.textContent).toBe(
      '1'
    )
    expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
      '×1'
    )

    // The save lands afterwards: tagged with the old run token and the UI
    // no longer displays that run — it must NOT reopen Results or restore
    // the finished result.
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'saved' }))
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(snapshotResultNull())
    expect(document.querySelector('#final-score')).toBeNull()
  })

  it('a superseded save settlement still refreshes records after Play again', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 700 })
    const { callbacks } = await renderStarted(true)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(1)
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'pending' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    // Returning to Start tracks the pending save and refreshes once; the
    // late settlement below must refresh again through the records bridge
    // even though the session/UI drop the stale outcome.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'saved', runToken: 1 }))
    })
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
  })

  it("rejects a superseded run's late outcome as the new run's first result", async () => {
    const { callbacks } = await renderStarted()
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'pending', runToken: 1 }))
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))

    // A new run starts (onGameStart) and the OLD run's save lands before
    // the new run finishes: the old result must never return.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'saved', runToken: 1 }))
    })
    expect(screen.getByRole('button', { name: 'End run' })).toBeInTheDocument()

    // The new run's own outcome (newer token) is accepted.
    act(() => {
      callbacks.onRunEnded?.(
        outcome({ saveStatus: 'pending', runToken: 2, completed: false })
      )
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Saving score…'
    )
  })

  it('a guest finishing an eligible run sees the sign-in prompt and the island never POSTs', async () => {
    const { callbacks } = await renderReady(false)
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'unconfirmed' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // The shell's sign-in prompt (no private-best fetch for guests, and
    // the island itself never submits — persistence lives in the
    // initializer).
    expect(screen.getByText('Sign in to save your scores')).toBeInTheDocument()
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()
    expect(saveGameScoreMock).not.toHaveBeenCalled()
  })

  it('Results "Play again" returns to Start idle with no auto-start and the projection reset', async () => {
    const { callbacks } = await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    act(() => {
      callbacks.onScoreUpdate(850)
      callbacks.onLock({ combo: 2, multiplier: 1.5 })
    })
    expect(document.querySelector('#satellite-sync-score')?.textContent).toBe(
      '850'
    )
    expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
      '×1.5'
    )
    act(() => {
      callbacks.onLevelClear(1)
      callbacks.onRunEnded?.(outcome({ saveStatus: 'pending' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.querySelector('#satellite-sync-level')?.textContent).toBe(
      '2'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(fakeHandle.start).toHaveBeenCalledTimes(1)
    expect(document.querySelector('#satellite-sync-score')?.textContent).toBe(
      '0'
    )
    expect(document.querySelector('#satellite-sync-level')?.textContent).toBe(
      '1'
    )
    expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
      '×1'
    )
  })

  it('projects the HUD from lock/level callbacks and keeps identical locks stable', async () => {
    const { callbacks } = await renderStarted()

    act(() => {
      callbacks.onLock({ combo: 1, multiplier: 1 })
    })
    expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
      '×1'
    )
    act(() => {
      callbacks.onLock({ combo: 2, multiplier: 1.5 })
      callbacks.onLock({ combo: 2, multiplier: 1.5 })
    })
    expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
      '×1.5'
    )
    act(() => {
      callbacks.onComboReset()
    })
    await waitFor(() => {
      expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
        '×1'
      )
    })
    act(() => {
      callbacks.onLevelClear(1)
    })
    await waitFor(() => {
      expect(document.querySelector('#satellite-sync-level')?.textContent).toBe(
        '2'
      )
    })
  })

  it('resets the projected combo on both terminal callbacks', async () => {
    const { callbacks } = await renderStarted()

    act(() => {
      callbacks.onLock({ combo: 2, multiplier: 1.5 })
    })
    expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
      '×1.5'
    )
    act(() => {
      callbacks.onFail(1, 100)
    })
    await waitFor(() => {
      expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
        '×1'
      )
    })

    act(() => {
      callbacks.onLock({ combo: 2, multiplier: 1.5 })
      callbacks.onWin(100)
    })
    await waitFor(() => {
      expect(document.querySelector('#satellite-sync-combo')?.textContent).toBe(
        '×1'
      )
    })
  })

  it('surfaces fatal init errors with a Retry that re-runs initialization', async () => {
    initializeSatelliteSyncMock.mockRejectedValueOnce(
      new Error('chunk load failed')
    )
    render(<SatelliteSyncScreen signedIn={false} />)

    await waitFor(() => {
      expect(screen.getByText(/Could not load the game/)).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(initializeSatelliteSyncMock).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
  })

  it('a rejected start keeps the Start sheet with a Retry that restarts cleanly', async () => {
    fakeHandle.start.mockRejectedValueOnce(new Error('boom'))
    await renderReady()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(screen.getByText(/Could not start the run/)).toBeInTheDocument()
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(fakeHandle.start).toHaveBeenCalledTimes(2)
    })
  })

  it('never toasts from the display result (the initializer stays the single notification path)', async () => {
    const { callbacks } = await renderStarted()
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'saved' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    const achievementToast = (window as WindowWithToasts)
      .showAchievementAward as Mock
    const challengeToast = (window as WindowWithToasts)
      .showChallengeComplete as Mock
    expect(achievementToast).not.toHaveBeenCalled()
    expect(challengeToast).not.toHaveBeenCalled()
  })

  it('cleans up the handle and deletes the debug handle on unmount', async () => {
    const { view } = await renderReady()
    expect(
      (window as WindowWithSatelliteSyncGame).satelliteSyncGame
    ).toBeDefined()

    view.unmount()

    expect(fakeHandle.cleanup).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithSatelliteSyncGame).satelliteSyncGame
    ).toBeUndefined()
  })

  it('does not initialize when unmounted while the chunk import is in flight', async () => {
    let resolveInit!: (handle: typeof fakeHandle) => void
    initializeSatelliteSyncMock.mockReturnValue(
      new Promise<typeof fakeHandle>(resolve => {
        resolveInit = resolve
      })
    )
    const view = render(<SatelliteSyncScreen signedIn={false} />)
    // Unmount before the mount's dynamic import resolves: the disposed
    // guard must stop it from initializing a detached board.
    view.unmount()
    resolveInit(fakeHandle)
    await act(async () => {})
    expect(initializeSatelliteSyncMock).not.toHaveBeenCalled()
    expect(
      (window as WindowWithSatelliteSyncGame).satelliteSyncGame
    ).toBeUndefined()
  })

  describe('with the REAL initializer (integrated)', () => {
    type WindowWithRealSatelliteHandle = Window & {
      satelliteSyncGame?: SatelliteSyncHandle
    }

    async function installRealInitializer(): Promise<() => void> {
      const actual = await vi.importActual<
        typeof import('@/lib/games/satellite-sync/init')
      >('@/lib/games/satellite-sync/init')
      initializeSatelliteSyncMock.mockImplementation(
        actual.initializeSatelliteSync
      )
      return () => {
        initializeSatelliteSyncMock.mockReset()
      }
    }

    async function startRealRun() {
      const view = render(<SatelliteSyncScreen signedIn={false} />)
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
      })
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await waitFor(() => {
        expect(sheetDialog().open).toBe(false)
      })
      const handle = (window as WindowWithRealSatelliteHandle).satelliteSyncGame
      if (!handle) {
        throw new Error('debug handle missing')
      }
      const game = handle.getGame()
      if (!game) {
        throw new Error('real game missing')
      }
      expect(game.getState().status).toBe('playing')
      return { view, handle, game }
    }

    function teardownRealRun(
      view: { unmount(): void } | undefined,
      restore: () => void
    ): void {
      view?.unmount()
      ;(window as WindowWithRealSatelliteHandle).satelliteSyncGame?.cleanup()
      restore()
    }

    it('creates the canvas at start sized to the shell host (width 100% / height auto)', async () => {
      const restore = await installRealInitializer()
      let view: { unmount(): void } | undefined
      try {
        const started = await startRealRun()
        view = started.view

        const canvas = document.querySelector(
          '#game-canvas-container canvas'
        ) as HTMLCanvasElement | null
        expect(canvas).not.toBeNull()
        expect(canvas?.style.width).toBe('100%')
        expect(canvas?.style.height).toBe('auto')
      } finally {
        teardownRealRun(view, restore)
      }
    })

    it('target-lock keys are inert while a sheet is open and play once it closes (modal keyboard guard)', async () => {
      const restore = await installRealInitializer()
      let view: { unmount(): void } | undefined
      try {
        const started = await startRealRun()
        view = started.view
        const game = started.game

        // Pre-aim satellite 0 at target 0 so q selects it with a live
        // snap candidate — Enter would lock the target.
        game.update(0)
        game.aimAtTarget('sat-0', 'target-0')

        // Open Help over the live run: an open dialog owns the keyboard.
        fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
        await waitFor(() => {
          expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
        })
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
        })
        expect(game.getState().targets[0].locked).toBe(false)

        // Close Help: the same keys play again.
        fireEvent.click(
          within(sheetDialog()).getByRole('button', { name: 'Got it' })
        )
        await waitFor(() => {
          expect(sheetDialog().open).toBe(false)
        })
        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
        })
        expect(game.getState().targets[0].locked).toBe(true)
        expect(game.getState().score).toBeGreaterThan(0)
      } finally {
        teardownRealRun(view, restore)
      }
    })

    it('the End run tool returns to the Start sheet and the real stop path never submits', async () => {
      const restore = await installRealInitializer()
      let view: { unmount(): void } | undefined
      try {
        const started = await startRealRun()
        view = started.view
        const game = started.game

        // Score the run first so a submit-on-stop bug cannot hide behind
        // a zero score.
        game.update(0)
        game.beginAim('sat-0')
        game.aimAtTarget('sat-0', 'target-0')
        game.endAim('sat-0')
        expect(game.getState().score).toBeGreaterThan(0)

        fireEvent.click(screen.getByRole('button', { name: 'End run' }))
        await waitFor(() => {
          expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
          expect(sheetDialog().open).toBe(true)
        })
        expect(snapshotResultNull())
        expect(saveGameScoreMock).not.toHaveBeenCalled()
      } finally {
        teardownRealRun(view, restore)
      }
    })
  })
  it('the Records tool opens Records from a live run and Back resumes the loop', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'Records' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(boardHost()).toHaveFocus()
    })
  })

  it('the Help tool opens Help from a live run; Got it returns, Esc dismisses', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'How to play' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // Live-run sheets are dismissible: Esc (dialog cancel) → back to board.
    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    fireEvent(sheetDialog(), new Event('cancel', { cancelable: true }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
  })
})
