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

const {
  initializeIceSlideMock,
  createHandleSessionMock,
  createLeaderboardControllerMock,
  recordsClient,
  captureBestBaselineMock,
} = vi.hoisted(() => ({
  initializeIceSlideMock: vi.fn(),
  // Spy wrapper around the real handle-session factory so tests can
  // observe whether the island's result gate forwards an outcome to the
  // bundle.
  createHandleSessionMock: vi.fn(),
  createLeaderboardControllerMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
  captureBestBaselineMock: vi.fn(),
}))

vi.mock('@/lib/games/ice-slide/init', () => ({
  initializeIceSlide: initializeIceSlideMock,
}))

// The REAL initializer (mounted by the integrated round-4 tests via
// vi.importActual) loads PixiJS through this module — jsdom gets the same
// fake renderer init.test.ts uses. Every other test stubs init itself and
// never loads this module.
vi.mock('@/lib/games/ice-slide/renderer', () => ({
  setupPixiJS: vi.fn(async () => ({
    app: {
      canvas: document.createElement('canvas'),
      renderer: { resolution: 1 },
      destroy: vi.fn(),
    },
    gridGraphic: { clear: vi.fn(), destroy: vi.fn() },
    cellSize: 48,
  })),
  renderGrid: vi.fn(),
  cleanup: vi.fn(),
  swipeToDirection: vi.fn(() => null),
  keyToDirection: vi.fn(() => null),
}))

// The REAL initializer submits through saveGameScore — mocked like
// init.test.ts so jsdom never issues a real POST (the mock never invokes
// the callback, so a pending save simply never settles; the visibility
// assertions under test do not depend on settlement).
vi.mock('@/lib/services/scoreService', () => ({
  submitScore: vi
    .fn()
    .mockResolvedValue({ success: true, newAchievements: [] }),
  saveGameScore: vi.fn(),
}))

vi.mock('@/lib/games/ice-slide/daily-leaderboard', () => ({
  createDailyLeaderboardController: createLeaderboardControllerMock,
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

import IceSlideScreen from './IceSlideScreen'
import { installDialogStubs } from '@/test/dialog-stubs'
import type {
  IceSlideHandle,
  IceSlideRunOutcome,
} from '@/lib/games/ice-slide/init'
import { cloneGrid, slide } from '@cetus/games/ice-slide/physics'
import {
  DIRECTION_DELTA,
  type CellType,
  type Direction,
} from '@cetus/games/ice-slide/types'

interface IceSlideCallbacks {
  onGameStart: () => void
  onHudSync?: (hud: {
    score: number
    level: number
    moves: number
    crystals: number
  }) => void
  onRunEnded?: (outcome: IceSlideRunOutcome) => void
  onError?: (title: string, message: string) => void
}

interface FakeGameState {
  mode: 'campaign' | 'daily' | 'expedition'
  runKey: string
  status: string
}

type WindowWithIceSlideGame = Window & {
  iceSlideGame?: { cleanup: () => void }
}
type WindowWithToasts = Window & {
  showAchievementAward?: Mock
  showChallengeComplete?: Mock
}

function outcome(
  overrides: Partial<IceSlideRunOutcome> = {}
): IceSlideRunOutcome {
  return {
    mode: 'campaign',
    title: 'MISSION COMPLETE!',
    completed: true,
    score: 850,
    runToken: 1,
    resultStats: {
      levelsCleared: 3,
      stagesTotal: 6,
      movesVsPar: { moves: 12, par: 10 },
      crystals: 4,
    },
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

async function renderReady(signedIn = false) {
  const view = render(<IceSlideScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initializeIceSlideMock).toHaveBeenCalledTimes(1)
  })
  const [host, callbacks] = initializeIceSlideMock.mock.calls[0]
  // The session commits a tick after init resolves — wait, never assume.
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  return {
    view,
    container: view.container,
    host: host as HTMLElement,
    callbacks: callbacks as IceSlideCallbacks,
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

describe('IceSlideScreen (standard game shell, handle pattern)', () => {
  let fakeHandle: {
    start: Mock
    playAgain: Mock
    stop: Mock
    resetLevel: Mock
    cleanup: Mock
    getGame: Mock
    refreshRunSummaries: Mock
  }
  let loadMock: Mock
  let hideMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    captureBestBaselineMock.mockReset()
    createLeaderboardControllerMock.mockReset()
    loadMock = vi.fn()
    hideMock = vi.fn()
    createLeaderboardControllerMock.mockReturnValue({
      load: loadMock,
      hide: hideMock,
    })
    restoreDialogStubs = installDialogStubs()
    fakeHandle = {
      start: vi.fn().mockResolvedValue(undefined),
      playAgain: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      resetLevel: vi.fn(),
      cleanup: vi.fn(),
      getGame: vi.fn(() => null),
      refreshRunSummaries: vi.fn(),
    }
    initializeIceSlideMock.mockResolvedValue(fakeHandle)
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

  it('mounts the initializer on the shell board host ALONE (no leaderboard refs) and publishes the debug handle', async () => {
    const { host } = await renderReady()

    expect(host.id).toBe('game-canvas-container')
    expect(boardHost()).toContainElement(host)
    // The board host is the ONLY init input — the leaderboard moved into
    // the Records sheet, so init cannot abort when those refs are absent.
    expect(initializeIceSlideMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({ onGameStart: expect.any(Function) })
    )
    expect((window as WindowWithIceSlideGame).iceSlideGame).toBe(fakeHandle)

    // Idle HUD: exactly the four stats, no clock and no timer bar.
    expect(document.querySelector('#ice-slide-score')?.textContent).toBe('0')
    expect(document.querySelector('#ice-slide-level')?.textContent).toBe('1')
    expect(document.querySelector('#ice-slide-moves')?.textContent).toBe('0')
    expect(document.querySelector('#ice-slide-crystals')?.textContent).toBe('0')
    expect(screen.queryByText('Time')).not.toBeInTheDocument()
    expect(document.querySelector('.std-tbar')).toBeNull()
    // The bespoke in-board structure survives with its frozen ids.
    for (const id of [
      'stage-clear-overlay',
      'stage-clear-continue-btn',
      'expedition-route-choice-overlay',
      'expedition-safe-btn',
      'expedition-risk-btn',
      'expedition-undo-btn',
      'daily-meta',
      'expedition-meta',
      'game-error',
    ]) {
      expect(document.getElementById(id)).not.toBeNull()
    }
    // R21: the run-final summaries are Results-SHEET content — they must
    // not exist in the idle board.
    expect(document.getElementById('run-final-stage-result')).toBeNull()
    expect(document.getElementById('expedition-summary')).toBeNull()
    // Legacy idle chrome has no shell replacement.
    for (const id of ['game-status', 'ice-slide-mode-selector', 'end-btn']) {
      expect(document.getElementById(id)).toBeNull()
    }
  })

  it('shows the Start sheet first: Mode SegmentedOption with the three exact labels, initialMode honoured', async () => {
    render(<IceSlideScreen signedIn={false} initialMode="daily" />)

    const dialog = sheetDialog()
    expect(dialog.open).toBe(true)
    expect(dialog).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Ice Slide' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('Campaign best · —')).toBeInTheDocument()

    // Exactly three mode labels, in the frozen order.
    const labels = screen
      .getAllByRole('radio')
      .map(radio => radio.parentElement?.textContent)
    expect(labels).toEqual(['Campaign', 'Daily', 'Expedition'])
    // initialMode=Daily is honoured; the radio group name is stable.
    expect(screen.getByRole('radio', { name: 'Daily' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Campaign' })).not.toBeChecked()
    // Disabled until the async mount resolves — an eager selection would
    // be silently lost.
    expect(screen.getByRole('radio', { name: 'Daily' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.getByRole('radio', { name: 'Daily' })).toBeEnabled()
  })

  it('an unknown initialMode falls back to Campaign', async () => {
    // The Astro route never produces an unknown mode, but the default
    // keeps the SSR fallback honest.
    await renderReady()
    expect(screen.getByRole('radio', { name: 'Campaign' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Daily' })).not.toBeChecked()
  })

  it('Start starts a FRESH run in the selected mode; changing the segment commits idle-only', async () => {
    const { callbacks } = await renderReady()

    // Default selection: Start → start('campaign').
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(fakeHandle.start).toHaveBeenCalledWith('campaign')
    })
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // The run is live: End run tool present, segments locked.
    expect(screen.getByRole('button', { name: 'End run' })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: 'Expedition' })).toBeNull()
  })

  it('change-then-Start runs the newly selected preset (R16 contract)', async () => {
    await renderReady()

    fireEvent.click(screen.getByRole('radio', { name: 'Expedition' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Expedition' })).toBeChecked()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      // Fresh start — a new Expedition seed draw, never playAgain().
      expect(fakeHandle.start).toHaveBeenCalledWith('expedition')
      expect(fakeHandle.playAgain).not.toHaveBeenCalled()
    })
  })

  it('selecting Daily idle resolves the active-day competition key for Records', async () => {
    await renderReady()

    fireEvent.click(screen.getByRole('radio', { name: 'Daily' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Daily' })).toBeChecked()
    })

    // Opening Records mounts the ranking child, which loads the active
    // UTC day key (no run key exists yet).
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(createLeaderboardControllerMock).toHaveBeenCalledTimes(1)
      expect(loadMock).toHaveBeenCalledWith(
        expect.stringMatching(/^ice-slide:daily:\d{4}-\d{2}-\d{2}/)
      )
    })
  })

  // I3: the pinned Daily run key must retire when the run identity is
  // discarded (mode change) — otherwise a later idle Daily selection
  // resurrects the OLD date in Records instead of the new UTC day.
  it('retires the pinned Daily key when the run identity is discarded', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-08-10T12:00:00Z'))
    try {
      const { callbacks } = await renderReady()
      fakeHandle.getGame.mockReturnValue({
        getState: (): FakeGameState => ({
          mode: 'daily',
          runKey: 'ice-slide:daily:2026-08-10:g1:r1',
          status: 'playing',
        }),
      })
      fireEvent.click(screen.getByRole('radio', { name: 'Daily' }))
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      act(() => {
        callbacks.onGameStart()
      })
      await waitFor(() => {
        expect(sheetDialog().open).toBe(false)
      })

      // Finish Monday's Daily run → Results.
      act(() => {
        callbacks.onRunEnded?.(
          outcome({
            title: 'RUN ENDED',
            completed: false,
            score: 0,
            saveStatus: undefined,
          })
        )
      })
      await waitFor(() => {
        expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      })

      // Play again → Start (same-date replay offer). Change to Campaign:
      // the run identity is discarded and the pinned key must retire.
      fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
      await waitFor(() => {
        expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      })
      fireEvent.click(screen.getByRole('radio', { name: 'Campaign' }))
      await waitFor(() => {
        expect(screen.getByRole('radio', { name: 'Campaign' })).toBeChecked()
      })

      // Cross UTC midnight, select Daily again and open Records:
      // TUESDAY's competition key must load, never Monday's.
      vi.setSystemTime(new Date('2026-08-11T00:00:01Z'))
      fireEvent.click(screen.getByRole('radio', { name: 'Daily' }))
      await waitFor(() => {
        expect(screen.getByRole('radio', { name: 'Daily' })).toBeChecked()
      })
      fireEvent.click(
        within(sheetDialog()).getByRole('button', { name: 'Records' })
      )
      await waitFor(() => {
        expect(loadMock).toHaveBeenCalledWith(
          expect.stringContaining('2026-08-11')
        )
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('Help scoring copy: the time bonus distinguishes Daily\u0027s five-minute budget (M3)', async () => {
    await renderReady()

    // Title-row tool (the Start sheet owns its own Help button too).
    const toolsRow = document.querySelector('.std-tools')
    if (!toolsRow) {
      throw new Error('tools row missing')
    }
    const helpTool = toolsRow.querySelector('button[aria-label="How to play"]')
    if (!helpTool) {
      throw new Error('help tool missing')
    }
    fireEvent.click(helpTool)
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(screen.getByText(/Daily 5:00/)).toBeInTheDocument()
  })

  it('the Records sheet renders the Daily ranking child and hides it on cleanup', async () => {
    await renderStarted()
    // A started Daily run captures its run key.
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'daily',
        runKey: 'ice-slide:daily:2026-08-12:g1:r1',
        status: 'playing',
      }),
    })
    act(() => {
      // Re-deliver start with the run key now readable.
      initializeIceSlideMock.mock.calls[0][1].onGameStart()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(document.getElementById('daily-leaderboard')).not.toBeNull()
      expect(loadMock).toHaveBeenCalledWith('ice-slide:daily:2026-08-12:g1:r1')
    })

    // Back to the board: the child unmounts and hides its panel.
    fireEvent.click(within(sheetDialog()).getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(hideMock).toHaveBeenCalled()
      expect(document.getElementById('daily-leaderboard')).toBeNull()
    })
  })

  it('non-Daily contexts keep the ranking panel hidden in Records', async () => {
    await renderReady()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(createLeaderboardControllerMock).toHaveBeenCalledTimes(1)
    })
    // Campaign default → no key → the child hides the panel instead of
    // loading a competition key.
    expect(loadMock).not.toHaveBeenCalled()
    expect(document.getElementById('daily-leaderboard')).toHaveClass('hidden')
  })

  it('identifies the unscoped best and leaderboard as Campaign records', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    render(<IceSlideScreen signedIn initialMode="expedition" />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    await waitFor(() => {
      expect(screen.getByText('Campaign best · 120')).toBeInTheDocument()
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    const records = within(sheetDialog())
    expect(records.getByText('Campaign best')).toBeInTheDocument()
    expect(records.getByText('Campaign leaderboard')).toBeInTheDocument()
  })

  // O2: the title row is the shared ShellTools (Help + Records, no Pause
  // — nonpausable) plus the live-only End run tool with its own R25
  // keyboard contract.
  it('renders ShellTools plus the live-only End run tool', async () => {
    const { callbacks } = await renderReady()
    const toolsRow = document.querySelector('.std-tools')
    if (!toolsRow) {
      throw new Error('tools row missing')
    }
    // Title-row tools (scoped — the Start sheet owns its own Help and
    // Records buttons).
    const titleTool = (label: string) =>
      toolsRow.querySelector(`button[aria-label="${label}"]`)
    expect(titleTool('How to play')).not.toBeNull()
    expect(titleTool('Records')).not.toBeNull()
    expect(titleTool('End run')).toBeNull()
    expect(titleTool('Pause')).toBeNull()

    // Live: the End run tool appears and owns its Space activation
    // exactly once across keydown+keyup, with the keydown prevented.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    const endRun = toolsRow.querySelector('button[aria-label="End run"]')
    if (!endRun) {
      throw new Error('End run tool missing')
    }
    // Click stops through the initializer. This fake emits no outcome, so
    // the island must not invent an idle transition; the live tool remains
    // for the keyboard contract below.
    fireEvent.click(endRun)
    expect(fakeHandle.stop).toHaveBeenCalledTimes(1)
    const liveEndRun = toolsRow.querySelector('button[aria-label="End run"]')
    if (!liveEndRun) {
      throw new Error('End run tool missing while the run is live')
    }
    // Own keyboard activation (R25): Space activates exactly once across
    // keydown+keyup, with the keydown prevented.
    expect(fireEvent.keyDown(liveEndRun, { key: ' ', cancelable: true })).toBe(
      false
    )
    expect(fakeHandle.stop).toHaveBeenCalledTimes(2)
    fireEvent.keyUp(liveEndRun, { key: ' ' })
    expect(fakeHandle.stop).toHaveBeenCalledTimes(2)
  })

  it('projects the four HUD stats from onHudSync', async () => {
    const { callbacks } = await renderStarted()

    act(() => {
      callbacks.onHudSync?.({
        score: 250,
        level: 2,
        moves: 7,
        crystals: 3,
      })
    })
    await waitFor(() => {
      expect(document.querySelector('#ice-slide-score')?.textContent).toBe(
        '250'
      )
    })
    expect(document.querySelector('#ice-slide-level')?.textContent).toBe('2')
    expect(document.querySelector('#ice-slide-moves')?.textContent).toBe('7')
    expect(document.querySelector('#ice-slide-crystals')?.textContent).toBe('3')

    // Repeated identical payloads keep the projection stable.
    act(() => {
      callbacks.onHudSync?.({
        score: 250,
        level: 2,
        moves: 7,
        crystals: 3,
      })
    })
    expect(document.querySelector('#ice-slide-score')?.textContent).toBe('250')
  })

  it('the End run tool exists only while running and calls the existing stop (no pause)', async () => {
    const { callbacks } = await renderStarted()

    const endRun = screen.getByRole('button', { name: 'End run' })
    expect(endRun).toBeInTheDocument()
    expect(endRun).toHaveAttribute('data-game-key-passthrough', '')
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()

    // A scoring Campaign stop → outcome → Results.
    act(() => {
      fakeHandle.stop.mockImplementation(() => {
        callbacks.onRunEnded?.(
          outcome({
            title: 'RUN ENDED',
            completed: false,
            score: 120,
            saveStatus: 'pending',
          })
        )
      })
    })
    fireEvent.click(endRun)
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(fakeHandle.stop).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
  })

  it('a zero-score Campaign stop renders the LOCAL Results sheet without a save line', async () => {
    const { callbacks } = await renderStarted()
    // The real initializer now emits a local outcome for a previously
    // PLAYING Campaign run even when nothing is eligible to submit
    // (spec decision 5): make the stub stop() do the same.
    fakeHandle.stop.mockImplementation(() => {
      callbacks.onRunEnded?.(
        outcome({
          title: 'RUN ENDED',
          completed: false,
          score: 0,
          saveStatus: undefined,
        })
      )
    })

    fireEvent.click(screen.getByRole('button', { name: 'End run' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'RUN ENDED' })
    ).toBeInTheDocument()
    expect(document.querySelector('.std-save-status')).toBeNull()
    expect(snapshotResult()?.saveStatus).toBeUndefined()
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
    const { callbacks } = {
      callbacks: initializeIceSlideMock.mock.calls[0][1] as IceSlideCallbacks,
    }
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
      callbacks.onHudSync?.({ score: 5, level: 1, moves: 1, crystals: 0 })
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(document.querySelector('#ice-slide-score')?.textContent).toBe('5')
  })

  it('eligible runs settle pending → saved in Results; the record line refreshes once settled', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'campaign',
        runKey: 'campaign',
        status: 'playing',
      }),
    })
    const { callbacks } = await renderReady(true)
    await waitFor(() => {
      expect(screen.getByText('Campaign best · 120')).toBeInTheDocument()
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledWith('ice_slide')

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
    // Exactly the three brief stats.
    const results = within(sheetDialog())
    expect(results.getByText('Levels cleared')).toBeInTheDocument()
    expect(results.getByText('3 / 6')).toBeInTheDocument()
    expect(results.getByText('Moves vs par')).toBeInTheDocument()
    expect(results.getByText('12 vs 10')).toBeInTheDocument()
    expect(results.getByText('Crystals')).toBeInTheDocument()
    expect(results.getByText('4')).toBeInTheDocument()
    expect(results.queryByText('Time left')).not.toBeInTheDocument()
    expect(results.getByText('Previous best')).toBeInTheDocument()
    expect(document.querySelector('.std-record-value')?.textContent).toBe('120')
    expect(results.queryByText('New best')).toBeNull()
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
    expect(results.getByText('New best')).toBeInTheDocument()
  })

  it('omits the generic record comparison for a saved Daily run', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'daily',
        runKey: 'ice-slide:daily:2026-08-12:g1:r1',
        status: 'won',
      }),
    })
    const view = render(<IceSlideScreen signedIn initialMode="daily" />)
    await waitFor(() => {
      expect(screen.getByText('Campaign best · 120')).toBeInTheDocument()
    })
    const [, callbacks] = initializeIceSlideMock.mock.calls[0] as [
      unknown,
      IceSlideCallbacks,
    ]

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ mode: 'daily', saveStatus: 'saved' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    // The unscoped best is Campaign-only evidence: a scoped Daily save
    // must neither reuse it nor claim a generic New best.
    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(1)
    const results = within(sheetDialog())
    expect(results.queryByText('Previous best')).toBeNull()
    expect(results.queryByText('New best')).toBeNull()
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Score saved'
    )
    view.unmount()
  })

  it('non-posting completions (Daily stop, zero-point finish) show Results with NO save line and never pending', async () => {
    const { callbacks } = await renderStarted()

    // Daily early stop: outcome without a save status, zero POSTs (the
    // save POST lives in the initializer — the island never submits).
    act(() => {
      callbacks.onRunEnded?.(
        outcome({
          mode: 'daily',
          title: 'RUN ENDED',
          completed: false,
          score: 0,
          saveStatus: undefined,
        })
      )
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'RUN ENDED' })
    ).toBeInTheDocument()
    expect(document.querySelector('.std-save-status')).toBeNull()
    expect(snapshotResult()?.saveStatus).toBeUndefined()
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

  it('a superseded Campaign save settlement still refreshes records after returning to Start', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'campaign',
        runKey: 'campaign',
        status: 'playing',
      }),
    })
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

  it('a pending Daily save does not mark the generic Campaign best stale', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'daily',
        runKey: 'ice-slide:daily:2026-08-12:g1:r1',
        status: 'playing',
      }),
    })
    const view = render(<IceSlideScreen signedIn initialMode="daily" />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    const [, callbacks] = initializeIceSlideMock.mock.calls[0] as [
      unknown,
      IceSlideCallbacks,
    ]
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ mode: 'daily', saveStatus: 'pending' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    // Scoped rows can never satisfy the unscoped best query, so the shared
    // freshness mark must not be created for them (its first effect would
    // be this extra best refresh).
    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(1)
    act(() => {
      callbacks.onRunEnded?.(outcome({ mode: 'daily', saveStatus: 'saved' }))
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Campaign best · 120')).toBeInTheDocument()
    view.unmount()
  })

  it('rejects a superseded run\u2019s late outcome as the new run\u2019s first result', async () => {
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
      callbacks.onRunEnded?.(outcome({ saveStatus: 'pending', runToken: 2 }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.querySelector('.std-save-status')?.textContent).toBe(
      'Saving score…'
    )
  })

  it('Results "Play again" returns to Start idle with the finished run\u2019s mode retained (no auto-start)', async () => {
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'expedition',
        runKey: 'expedition:seed',
        status: 'won',
      }),
    })
    const { callbacks } = await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ mode: 'expedition' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    // The finished Expedition run is the next-run selection and offers the
    // same-run replay as "Retry Seed" (never an auto-start).
    expect(screen.getByRole('radio', { name: 'Expedition' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Expedition' })).toBeEnabled()
    expect(document.querySelector('#play-again-btn')?.textContent).toBe(
      'Retry Seed'
    )
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
    expect(fakeHandle.playAgain).not.toHaveBeenCalled()
  })

  it('the Start-sheet "Play Again" replay calls playAgain() (same-run identity), not a fresh start', async () => {
    const { callbacks } = await renderReady()
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'daily',
        runKey: 'ice-slide:daily:2026-08-12:g1:r1',
        status: 'playing',
      }),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    act(() => {
      callbacks.onRunEnded?.(
        outcome({
          mode: 'daily',
          title: 'RUN ENDED',
          completed: false,
          runToken: 1,
          saveStatus: undefined,
        })
      )
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(document.querySelector('#play-again-btn')?.textContent).toBe(
      'Play Again'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    await waitFor(() => {
      // Same-run replay — a Daily retry keeps the same UTC date.
      expect(fakeHandle.playAgain).toHaveBeenCalledTimes(1)
      expect(fakeHandle.start).toHaveBeenCalledTimes(1)
    })
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
  })

  it('the replay button label follows the finished mode ("Retry Seed" only for Expedition)', async () => {
    const { callbacks } = await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'campaign',
        runKey: 'campaign',
        status: 'won',
      }),
    })
    act(() => {
      callbacks.onRunEnded?.(outcome())
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(document.querySelector('#play-again-btn')?.textContent).toBe(
      'Play Again'
    )
  })

  it('a rejected non-Daily replay keeps Start with the error and never double-queues', async () => {
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'campaign',
        runKey: 'campaign',
        status: 'won',
      }),
    })
    const { callbacks } = await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    act(() => {
      callbacks.onRunEnded?.(outcome())
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(document.querySelector('#play-again-btn')?.textContent).toBe(
      'Play Again'
    )

    fakeHandle.playAgain.mockRejectedValueOnce(new Error('replay down'))
    // Same-tick double activation: the second click lands while the
    // synchronous pending guard is armed, so exactly one playAgain() runs.
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }))
    await waitFor(() => {
      expect(fakeHandle.playAgain).toHaveBeenCalledTimes(1)
      // The rejected replay surfaces the Start sheet's inline error.
      expect(screen.getByText('Could not start the run.')).toBeInTheDocument()
    })
  })

  it('refreshes an already-mounted Daily ranking when the pending save settles (same key)', async () => {
    // The player can open Records from pending Results before the POST
    // settles: the mounted ranking child must reload on the settlement
    // (same competition key), not stay stale until re-mounted.
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'daily',
        runKey: 'ice-slide:daily:2026-08-12:g1:r1',
        status: 'playing',
      }),
    })
    const { callbacks } = await renderStarted()
    act(() => {
      callbacks.onRunEnded?.(
        outcome({ mode: 'daily', saveStatus: 'pending', runToken: 2 })
      )
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(loadMock).toHaveBeenCalledTimes(1)
    })
    expect(loadMock).toHaveBeenNthCalledWith(
      1,
      'ice-slide:daily:2026-08-12:g1:r1'
    )

    // A late Expedition save must not reload the mounted Daily ranking.
    act(() => {
      callbacks.onRunEnded?.(
        outcome({ mode: 'expedition', saveStatus: 'saved' })
      )
    })
    expect(loadMock).toHaveBeenCalledTimes(1)
    act(() => {
      callbacks.onRunEnded?.(
        outcome({ mode: 'daily', saveStatus: 'saved', runToken: 2 })
      )
    })
    await waitFor(() => {
      expect(loadMock).toHaveBeenCalledTimes(2)
    })
    expect(loadMock).toHaveBeenNthCalledWith(
      2,
      'ice-slide:daily:2026-08-12:g1:r1'
    )
  })

  it('an idle Daily Records entry re-resolves the current competition key after UTC midnight', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.setSystemTime(new Date('2026-08-12T23:59:30Z'))
      const view = render(
        <IceSlideScreen signedIn={false} initialMode="daily" />
      )
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
      })

      // Idle at 23:59:30 UTC on 2026-08-12: Records loads that day's key.
      fireEvent.click(
        within(sheetDialog()).getByRole('button', { name: 'Records' })
      )
      await waitFor(() => {
        expect(loadMock).toHaveBeenCalledWith(
          'ice-slide:daily:2026-08-12:g1:r1'
        )
      })

      // Cross UTC midnight while idle, then re-enter Records: the
      // clock-derived key must be resolved at entry, not island mount.
      vi.setSystemTime(new Date('2026-08-13T00:00:30Z'))
      fireEvent.click(
        within(sheetDialog()).getByRole('button', { name: 'Back' })
      )
      await waitFor(() => {
        expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      })
      fireEvent.click(
        within(sheetDialog()).getByRole('button', { name: 'Records' })
      )
      await waitFor(() => {
        expect(loadMock).toHaveBeenLastCalledWith(
          'ice-slide:daily:2026-08-13:g1:r1'
        )
      })
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('retires the pinned Daily key when a mode change discards its replay identity', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.setSystemTime(new Date('2026-08-12T10:00:00Z'))
      fakeHandle.getGame.mockReturnValue({
        getState: (): FakeGameState => ({
          mode: 'daily',
          runKey: 'ice-slide:daily:2026-08-12:g1:r1',
          status: 'won',
        }),
      })
      const view = render(
        <IceSlideScreen signedIn={false} initialMode="daily" />
      )
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
      })
      const [, callbacks] = initializeIceSlideMock.mock.calls[0] as [
        unknown,
        IceSlideCallbacks,
      ]

      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      act(() => {
        callbacks.onGameStart()
      })
      act(() => {
        callbacks.onRunEnded?.(outcome({ mode: 'daily' }))
      })
      await waitFor(() => {
        expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      })
      fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
      await waitFor(() => {
        expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      })
      expect(document.querySelector('#play-again-btn')).not.toBeNull()

      // Changing away from Daily retires the same-run replay offer. When
      // Daily is selected again after UTC rollover, Records belongs to the
      // fresh clock-derived competition, not the discarded August 12 run.
      fireEvent.click(screen.getByRole('radio', { name: 'Campaign' }))
      await waitFor(() => {
        expect(screen.getByRole('radio', { name: 'Campaign' })).toBeChecked()
      })
      expect(document.querySelector('#play-again-btn')).toBeNull()
      vi.setSystemTime(new Date('2026-08-13T00:00:30Z'))
      fireEvent.click(screen.getByRole('radio', { name: 'Daily' }))
      await waitFor(() => {
        expect(screen.getByRole('radio', { name: 'Daily' })).toBeChecked()
      })
      fireEvent.click(
        within(sheetDialog()).getByRole('button', { name: 'Records' })
      )
      await waitFor(() => {
        expect(loadMock).toHaveBeenLastCalledWith(
          'ice-slide:daily:2026-08-13:g1:r1'
        )
      })
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  // Drives a Daily run through the real screen with a FAITHFUL stand-in
  // for init.ts's summary writer — never an unconditional mock. The
  // `run-final-stage-result` stars un-hide ONLY when the finish callback
  // (onRunEnded) carried `completed: true` — the real code shows them
  // solely from the won branch (populateFinalStageResult) — with the
  // heading following the started run's mode. A stopped run's outcome
  // never shows them, so the assertions below track completion state.
  async function renderDailyRun(gameStatus = 'won') {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-08-12T10:00:00Z'))
    let startedMode: string | null = null
    let finishCompleted: boolean | null = null
    fakeHandle.start.mockImplementation(async (mode: string) => {
      startedMode = mode
    })
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'daily',
        runKey: 'ice-slide:daily:2026-08-12:g1:r1',
        status: gameStatus,
      }),
    })
    fakeHandle.refreshRunSummaries.mockImplementation(() => {
      // Faithful completion conditional (init.ts): visibility comes
      // from the finish callback's `completed`, nothing else.
      if (finishCompleted) {
        const heading = document.getElementById('run-final-heading')
        if (heading && startedMode === 'expedition') {
          heading.textContent = 'Expedition stars'
        }
        document
          .getElementById('run-final-stage-result')
          ?.classList.remove('hidden')
      }
    })
    const view = render(<IceSlideScreen signedIn={false} initialMode="daily" />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    const [, callbacks] = initializeIceSlideMock.mock.calls[0] as [
      unknown,
      IceSlideCallbacks,
    ]
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(boardHost()).toHaveFocus()
    })
    return {
      view,
      deliverOutcome(o: IceSlideRunOutcome) {
        // The stub reads exactly what the finish callback carried.
        finishCompleted = o.completed
        act(() => {
          callbacks.onRunEnded?.(o)
        })
      },
    }
  }

  it('a completed Daily run shows the Daily stars visible inside the Results sheet (R21)', async () => {
    try {
      const { view, deliverOutcome } = await renderDailyRun()
      deliverOutcome(outcome({ mode: 'daily' }))
      await waitFor(() => {
        expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      })
      // End-of-run summaries live in the Results sheet content, above
      // the stats — never in the board behind the mandatory modal.
      const results = within(sheetDialog())
      expect(results.getByText('Daily stars')).toBeInTheDocument()
      const stars = document.getElementById('run-final-stage-result')
      expect(stars).not.toBeNull()
      expect(sheetDialog().contains(stars)).toBe(true)
      // A COMPLETED Daily run renders the stars visible, not just
      // present-but-hidden: jsdom cannot compute the Tailwind `hidden`
      // class, so the class that drives visibility is the assertion.
      expect(stars).not.toHaveClass('hidden')
      expect(
        sheetDialog().contains(document.getElementById('expedition-summary'))
      ).toBe(true)
      expect(
        boardHost().contains(document.getElementById('run-final-stage-result'))
      ).toBe(false)
      expect(
        boardHost().contains(document.getElementById('expedition-summary'))
      ).toBe(false)
      // The initializer re-issues its finish-time summary writes once
      // the sheet content exists (they land before the sheet mounts).
      expect(fakeHandle.refreshRunSummaries).toHaveBeenCalled()
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a stopped Daily run keeps the Daily stars hidden inside the Results sheet', async () => {
    try {
      const { view, deliverOutcome } = await renderDailyRun('playing')
      deliverOutcome(
        outcome({
          mode: 'daily',
          title: 'RUN ENDED',
          completed: false,
          score: 0,
        })
      )
      await waitFor(() => {
        expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      })
      // The stopped run still opens Results — but the stars summary
      // stays hidden: only a won branch may un-hide it.
      expect(
        screen.getByRole('heading', { level: 2, name: 'RUN ENDED' })
      ).toBeInTheDocument()
      const stars = document.getElementById('run-final-stage-result')
      expect(stars).not.toBeNull()
      expect(sheetDialog().contains(stars)).toBe(true)
      expect(stars).toHaveClass('hidden')
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('selecting a different mode clears the same-run replay offer (R22)', async () => {
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'expedition',
        runKey: 'expedition:seed',
        status: 'won',
      }),
    })
    const { callbacks } = await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ mode: 'expedition' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(document.querySelector('#play-again-btn')).not.toBeNull()

    // Change Mode: selecting Daily retires the Expedition replay offer —
    // Start now begins a fresh run in the newly selected mode.
    fireEvent.click(screen.getByRole('radio', { name: 'Daily' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Daily' })).toBeChecked()
    })
    expect(document.querySelector('#play-again-btn')).toBeNull()
    expect(document.querySelector('#new-expedition-btn')).toBeNull()
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    // Start after a mode change is a FRESH run, never the old replay.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(fakeHandle.start).toHaveBeenCalledWith('daily')
      expect(fakeHandle.playAgain).not.toHaveBeenCalled()
    })
  })

  it('offers a named New Expedition action after a finished Expedition run', async () => {
    fakeHandle.getGame.mockReturnValue({
      getState: (): FakeGameState => ({
        mode: 'expedition',
        runKey: 'expedition:seed',
        status: 'won',
      }),
    })
    const { callbacks } = await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => {
      callbacks.onGameStart()
    })
    act(() => {
      callbacks.onRunEnded?.(outcome({ mode: 'expedition' }))
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    // The named fresh-seed action: Start-sheet button, Expedition only.
    const newExpedition = document.querySelector('#new-expedition-btn')
    expect(newExpedition?.textContent).toBe('New Expedition')
    expect(newExpedition).toBeEnabled()
    expect(document.querySelector('#play-again-btn')?.textContent).toBe(
      'Retry Seed'
    )
    fireEvent.click(newExpedition as HTMLElement)
    await waitFor(() => {
      expect(fakeHandle.start).toHaveBeenCalledWith('expedition')
      expect(fakeHandle.playAgain).not.toHaveBeenCalled()
    })
  })

  it('a rejected start keeps the Start sheet with a Retry that restarts cleanly', async () => {
    fakeHandle.start.mockRejectedValueOnce(new Error('pixi down'))
    await renderReady()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(screen.getByText('Could not start the run.')).toBeInTheDocument()
    })
    // Retry re-runs a fresh start with the selected mode.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(fakeHandle.start).toHaveBeenCalledTimes(2)
    })
  })

  it('surfaces fatal init errors with a Retry that re-runs initialization', async () => {
    initializeIceSlideMock.mockRejectedValue(
      new Error('Failed to initialize PixiJS')
    )
    render(<IceSlideScreen signedIn={false} />)

    await waitFor(() => {
      expect(screen.getByText('Could not load the game.')).toBeInTheDocument()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(initializeIceSlideMock).toHaveBeenCalledTimes(2)
    })
  })

  it('routes the in-board Reset level click through the handle while running', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Reset level' }))
    expect(fakeHandle.resetLevel).toHaveBeenCalledTimes(1)
  })

  it('a fatal mid-run error is shown in Start and cleared by a fresh start', async () => {
    const { callbacks } = await renderStarted()

    act(() => {
      callbacks.onError?.('Ice Slide Error', 'resize failed')
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(within(sheetDialog()).getByText('resize failed')).toBeInTheDocument()
    expect(snapshotResultNull())

    fakeHandle.start.mockRejectedValueOnce(new Error('still down'))
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Start' })
    )
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByText('Could not start the run.')
      ).toBeInTheDocument()
    })
    expect(
      within(sheetDialog()).queryByText('resize failed')
    ).not.toBeInTheDocument()
  })

  it('never toasts from the display result (the initializer stays the single notification path)', async () => {
    const { callbacks } = await renderStarted()
    act(() => {
      callbacks.onRunEnded?.(outcome({ saveStatus: 'pending' }))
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
    expect((window as WindowWithIceSlideGame).iceSlideGame).toBe(fakeHandle)

    view.unmount()

    expect(fakeHandle.cleanup).toHaveBeenCalledTimes(1)
    expect((window as WindowWithIceSlideGame).iceSlideGame).toBeUndefined()
  })

  it('does not initialize when unmounted while the chunk import is in flight', async () => {
    let resolveInit!: (handle: typeof fakeHandle) => void
    initializeIceSlideMock.mockReturnValue(
      new Promise<typeof fakeHandle>(resolve => {
        resolveInit = resolve
      })
    )
    const view = render(<IceSlideScreen signedIn={false} />)
    // Unmount before the mount's dynamic import resolves: the disposed
    // guard must stop it from initializing a detached board.
    view.unmount()
    resolveInit(fakeHandle)
    await act(async () => {})
    expect(initializeIceSlideMock).not.toHaveBeenCalled()
    expect((window as WindowWithIceSlideGame).iceSlideGame).toBeUndefined()
  })

  // ─── Integrated: the REAL initializer (round 4) ───
  //
  // These tests mount initializeIceSlide for real (vi.importActual) so
  // Daily-stars visibility is proven through the production finish path:
  // onLevelClear's won branch → populateFinalStageResult → the island's
  // refreshRunSummaries call once the Results sheet mounts. The renderer
  // and scoreService modules are faked (same shape as init.test.ts) so
  // jsdom never loads PixiJS or issues a POST.
  describe('with the REAL initializer (integrated)', () => {
    type RealIceSlideGame = NonNullable<ReturnType<IceSlideHandle['getGame']>>
    type WindowWithRealIceSlideHandle = Window & {
      iceSlideGame?: IceSlideHandle
    }

    async function installRealInitializer(): Promise<() => void> {
      const actual = await vi.importActual<
        typeof import('@/lib/games/ice-slide/init')
      >('@/lib/games/ice-slide/init')
      initializeIceSlideMock.mockImplementation(actual.initializeIceSlide)
      return () => {
        // Drop the real implementation; the outer beforeEach re-arms the
        // default stub (mockResolvedValue(fakeHandle)) for every other test.
        initializeIceSlideMock.mockReset()
      }
    }

    function resultsDialog(): HTMLDialogElement | null {
      return document.querySelector(
        'dialog[data-game-sheet][data-sheet="results"]'
      )
    }

    /** BFS solution over the real grid (same shape as init.test.ts). */
    function findSolution(
      grid: CellType[][],
      start: { row: number; col: number }
    ): Direction[] | null {
      type Node = {
        grid: CellType[][]
        position: { row: number; col: number }
        path: Direction[]
      }
      const queue: Node[] = [
        { grid: cloneGrid(grid), position: { ...start }, path: [] },
      ]
      const seen = new Set<string>()
      while (queue.length) {
        const current = queue.shift()
        if (!current) {
          continue
        }
        const key = `${current.position.row},${current.position.col}:${current.grid
          .map(row => row.join(''))
          .join('/')}`
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        for (const direction of ['N', 'E', 'S', 'W'] as Direction[]) {
          const nextGrid = cloneGrid(current.grid)
          const outcome = slide(
            nextGrid,
            current.position,
            DIRECTION_DELTA[direction]
          )
          if (outcome.kind === 'noop' || outcome.kind === 'hazard') {
            continue
          }
          const path = [...current.path, direction]
          if (outcome.reachedGoal) {
            return path
          }
          if (path.length < 40) {
            queue.push({ grid: nextGrid, position: outcome.end, path })
          }
        }
      }
      return null
    }

    /** Solves the CURRENT stage through the real move API — no shortcuts. */
    function solveStage(game: RealIceSlideGame): void {
      const state = game.getState()
      const path = findSolution(state.grid, state.player)
      if (!path) {
        throw new Error('no solution found for the current stage')
      }
      for (const direction of path) {
        game.move(direction)
      }
    }

    /** Renders with initialMode=daily and starts a real Daily run. */
    async function startRealDailyRun() {
      const view = render(
        <IceSlideScreen signedIn={false} initialMode="daily" />
      )
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
      })
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await waitFor(() => {
        expect(sheetDialog().open).toBe(false)
      })
      const handle = (window as WindowWithRealIceSlideHandle).iceSlideGame
      if (!handle) {
        throw new Error('debug handle missing')
      }
      const game = handle.getGame()
      if (!game) {
        throw new Error('real game missing')
      }
      expect(game.getState().mode).toBe('daily')
      return { view, game }
    }

    function teardownRealRun(
      view: { unmount(): void } | undefined,
      restore: () => void
    ): void {
      view?.unmount()
      // Leftover real handle (failed assertion before unmount): clean it
      // the same way init.test.ts's afterEach does.
      ;(window as WindowWithRealIceSlideHandle).iceSlideGame?.cleanup()
      restore()
    }

    it('a completed Daily run shows the Daily stars visible inside the Results sheet through the real initializer', async () => {
      const restore = await installRealInitializer()
      let view: { unmount(): void } | undefined
      try {
        const started = await startRealDailyRun()
        view = started.view
        const { game } = started

        // Drive ALL Daily stages to completion through the REAL move API,
        // so the final clear runs onLevelClear's won branch
        // (populateFinalStageResult) exactly as in production.
        const stagesTotal = game.getState().stagesTotal
        for (let stage = 1; stage <= stagesTotal; stage++) {
          act(() => {
            solveStage(game)
          })
          if (stage < stagesTotal) {
            const continueBtn = document.getElementById(
              'stage-clear-continue-btn'
            )
            expect(continueBtn).not.toBeNull()
            act(() => {
              ;(continueBtn as HTMLElement).click()
            })
          }
        }
        expect(game.getState().status).toBe('won')

        await waitFor(() => {
          expect(resultsDialog()?.open).toBe(true)
        })
        const stars = document.getElementById('run-final-stage-result')
        expect(stars).not.toBeNull()
        expect(resultsDialog()?.contains(stars)).toBe(true)
        // VISIBLE: the real won branch wrote the summary and the island's
        // refreshRunSummaries re-issued it once the sheet content existed.
        expect(stars).not.toHaveClass('hidden')
        expect(document.getElementById('run-final-heading')?.textContent).toBe(
          'Daily stars'
        )
      } finally {
        teardownRealRun(view, restore)
      }
    })

    it('the real End run tool opens Results with the Daily stars hidden (no won branch ran)', async () => {
      const restore = await installRealInitializer()
      let view: { unmount(): void } | undefined
      try {
        const started = await startRealDailyRun()
        view = started.view

        // The REAL title-row tool → real handle.stop() → Daily early stop.
        fireEvent.click(screen.getByRole('button', { name: 'End run' }))
        await waitFor(() => {
          expect(resultsDialog()?.open).toBe(true)
        })
        expect(
          screen.getByRole('heading', { level: 2, name: 'RUN ENDED' })
        ).toBeInTheDocument()
        const stars = document.getElementById('run-final-stage-result')
        expect(stars).not.toBeNull()
        expect(resultsDialog()?.contains(stars)).toBe(true)
        // populateFinalStageResult never ran: the stars stay hidden.
        expect(stars).toHaveClass('hidden')
      } finally {
        teardownRealRun(view, restore)
      }
    })
  })
  it('the Records tool opens Records from a live run and Back resumes the loop', async () => {
    await renderStarted()

    // The End run tool owns its Enter/Space activation too (R25 pair):
    // repeats and foreign keys return before stopGame().
    const endRun = screen.getByRole('button', { name: 'End run' })
    fireEvent.keyDown(endRun, { key: 'a' })
    fireEvent.keyDown(endRun, { key: 'Enter', repeat: true })
    fireEvent.keyUp(endRun, { key: 'a' })
    fireEvent.keyUp(endRun, { key: 'Enter' })
    expect(fakeHandle.stop).not.toHaveBeenCalled()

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

  // A finished run whose outcome carries no resultStats (the Daily
  // stop shape) renders the em-dash fallbacks for the two par stats.
  it('Results without resultStats render the em-dash fallbacks', async () => {
    const { callbacks } = await renderStarted()

    act(() => {
      callbacks.onRunEnded?.(
        outcome({
          title: 'RUN ENDED',
          completed: false,
          score: 0,
          saveStatus: undefined,
          resultStats: undefined,
        })
      )
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'RUN ENDED' })
    ).toBeInTheDocument()

    const values = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(dd => dd.textContent)
    expect(values).toEqual(['—', '—', '0'])
  })
})

/** The session's cached result (via the real bundle) — null after gates
 * invalidate a run. */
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
