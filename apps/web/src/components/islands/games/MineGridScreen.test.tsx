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
import {
  BaseGame,
  type BaseGameConfig,
  type BaseGameState,
  type BaseGameStats,
} from '@cetus/games'
import { GameID } from '@cetus/shared/games'
import type {
  MineGridCell,
  MineGridDifficulty,
} from '@cetus/games/mine-grid/types'
import { installDialogStubs } from '@/test/dialog-stubs'

const {
  initMineGridGameFrameworkMock,
  recordsClient,
  captureBestBaselineMock,
} = vi.hoisted(() => ({
  initMineGridGameFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
  captureBestBaselineMock: vi.fn(),
}))

vi.mock('@/lib/games/mine-grid/initFramework', () => ({
  initMineGridGameFramework: initMineGridGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

// Spy wrapper around the real captureBestBaseline: the shared records
// hook calls it when the island's Start handler invokes captureBaseline.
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

import MineGridScreen from './MineGridScreen'

const setActionModeMock = vi.fn()
const selectDifficultyMock = vi.fn()

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to the
// island and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  // Mirrors the real game's retained preset: newGame() updates
  // config.preset and every reset re-derives the state from it.
  currentDifficulty: MineGridDifficulty = 'medium'

  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Mine-Grid-projected fields the island's projector reads (real
      // MineGridState shape: 'playing' until the run ends). The ?? keeps
      // the first construction safe: the base constructor runs BEFORE the
      // currentDifficulty field initializer.
      difficulty: this.currentDifficulty ?? 'medium',
      result: 'playing',
      flagsPlaced: 0,
      revealedSafeCells: 0,
      board: [] as MineGridCell[][],
    } as BaseGameState
  }

  update(): void {}

  render(): void {}

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 8,
      gameCompleted: false,
      difficulty: 'easy',
      cleared: false,
      result: 'mine',
      revealedSafeCells: 1,
      totalSafeCells: 56,
      flagsPlaced: 0,
      incorrectFlagActions: 1,
    } as BaseGameStats
  }

  cleanup(): void {}

  // Counts EFFECTIVE starts only: BaseGame invokes this hook after its
  // active guard, so a double start that the guard swallowed never
  // reaches it (the S2 double-start test asserts on this counter).
  onGameStartCount = 0

  protected override onGameStart(): void {
    this.onGameStartCount += 1
  }
}

type WindowWithMineGridGame = Window & {
  mineGridGame?: {
    cleanup: () => void
    getResult?: () => {
      score: number
      saveStatus?: string
      stats?: { result?: string }
    } | null
  }
}

function makeBoard(cells: Partial<MineGridCell>[][]): MineGridCell[][] {
  return cells.map(row =>
    row.map(cell => ({
      hasMine: false,
      adjacentMines: 0,
      revealed: false,
      flagged: false,
      ...cell,
    }))
  )
}

function mutateState(
  game: StubGame,
  patch: Partial<{
    difficulty: MineGridDifficulty
    flagsPlaced: number
    revealedSafeCells: number
    timeRemaining: number
    board: MineGridCell[][]
  }>
): void {
  const state = (
    game as unknown as {
      state: Record<string, unknown>
    }
  ).state
  Object.assign(state, patch)
  // The DOM-renderer games announce HUD-only mutations through the shared
  // 'state-change' event (the session adapter refreshes on it).
  ;(
    game as unknown as {
      emit: (type: string, data?: unknown) => void
    }
  ).emit('state-change', { state: game.getState() })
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
  const view = render(<MineGridScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
  })
  // The session commits a tick after init resolves — wait, never assume.
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  return view
}

async function renderStarted(signedIn = false) {
  const view = await renderReady(signedIn)
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
    expect(boardHost()).toHaveFocus()
  })
  return view
}

describe('MineGridScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let submitScoreMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    captureBestBaselineMock.mockReset()
    restoreDialogStubs = installDialogStubs()
    submitScoreMock = vi.fn(async () => ({ success: true }))
    stubGame = new StubGame(GameID.MINE_GRID, {
      duration: 300,
      pausable: false,
      resettable: true,
      submitScore: submitScoreMock,
    })
    cleanupMock = vi.fn()
    setActionModeMock.mockClear()
    selectDifficultyMock.mockReset()
    initMineGridGameFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      getGame: () => stubGame,
      setActionMode: setActionModeMock,
      selectDifficulty: selectDifficultyMock,
      cleanup: cleanupMock,
      getState: () => stubGame.getState(),
      restart: () => stubGame.reset(),
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the shell board host and publishes the debug handle', async () => {
    const { container } = render(<MineGridScreen signedIn={false} />)

    // The shell's square host keeps the ref; the frozen grid host id and
    // its accessible grid name render with the board.
    const host = container.querySelector('.std-board-host')
    expect(host).not.toBeNull()
    const grid = container.querySelector('#mine-grid-board')
    expect(grid).not.toBeNull()
    expect(grid).toHaveAttribute('role', 'grid')
    expect(grid).toHaveAttribute('aria-label', 'Mine Grid board')

    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initMineGridGameFrameworkMock).toHaveBeenCalledWith(host)
    expect((window as WindowWithMineGridGame).mineGridGame).toBeDefined()
  })

  it('shows the Start sheet first: default Medium, controls disabled until ready', async () => {
    render(<MineGridScreen signedIn={false} />)

    const dialog = sheetDialog()
    expect(dialog.open).toBe(true)
    expect(dialog).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Mine Grid' })
    ).toBeInTheDocument()
    // Exactly three concise rules.
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    const medium = screen.getByRole('radio', { name: 'Medium · 10×10' })
    expect(medium).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Easy · 8×8' })).not.toBeChecked()
    // Disabled until the async mount resolves — an eager selection would
    // be silently lost.
    expect(medium).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.getByRole('radio', { name: 'Medium · 10×10' })).toBeEnabled()
  })

  it('surfaces fatal init errors with a Retry that re-runs initialization', async () => {
    initMineGridGameFrameworkMock.mockResolvedValue(undefined)
    render(<MineGridScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    initMineGridGameFrameworkMock.mockImplementation(
      async (container: HTMLElement) => {
        void container
        return {
          game: stubGame,
          renderer: {},
          cleanup: cleanupMock,
          restart: () => stubGame.reset(),
          getState: () => stubGame.getState(),
          setActionMode: setActionModeMock,
          selectDifficulty: selectDifficultyMock,
        }
      }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Start closes the dialog, focuses the board host and runs', async () => {
    const { container } = await renderStarted()

    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().gameStarted).toBe(true)
    expect(container.querySelector('.std-board-host')).toHaveFocus()
  })

  it('a rapid double click on Start is accepted ONCE (S2: one accepted start per attempt)', async () => {
    await renderReady()

    // Both clicks land on the still-mounted Start button inside one
    // batch (before the sheet-close commit) — the S2 re-entry guard must
    // accept only the first, so the just-started run is never reset and
    // started again.
    const start = screen.getByRole('button', { name: 'Start' })
    const clickOnce = () =>
      start.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    act(() => {
      clickOnce()
      clickOnce()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
    // S2: the re-entry guard accepted only the FIRST activation — the
    // second (pre-commit) click never reset+started the run again.
    expect(stubGame.onGameStartCount).toBe(1)
  })

  it('a thrown start keeps the Start sheet with a Retry that restarts cleanly', async () => {
    await renderReady()

    const gameInternals = stubGame as unknown as {
      state: BaseGameState
      emit: (type: string, data?: unknown) => void
    }
    vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      // Mimic the BaseGame.start hazard: the run is marked active BEFORE
      // the start-path callback that throws.
      gameInternals.state.isActive = true
      gameInternals.state.gameStarted = true
      gameInternals.emit('state-change', { state: stubGame.getState() })
      throw new Error('start failed')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

    // No `started` send: the Start sheet stays open with the recovery.
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()

    // Retry (the once-mock is consumed → the real start): running, sheet
    // closed, board focused.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(boardHost()).toHaveFocus()
  })

  it('a failed start resets a half-started run even when it emitted no event', async () => {
    await renderReady()

    const gameInternals = stubGame as unknown as { state: BaseGameState }
    const startSpy = vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      // BaseGame marks the run active BEFORE the throwing step (e.g. the
      // timer start) and this failure emits NO event — the session's
      // cached snapshot still reports idle, so recovery cannot probe it
      // and must reset unconditionally.
      gameInternals.state.isActive = true
      gameInternals.state.gameStarted = true
      throw new Error('timer start failed')
    })
    const resetSpy = vi.spyOn(stubGame, 'reset')

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

    expect(startSpy.mock.calls).toHaveLength(1)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    // The recovery reset runs immediately after the throwing start: once
    // for the attempt's leading reset, once for recovery. No half-started
    // run is left active behind the Start sheet.
    expect(resetSpy.mock.calls).toHaveLength(2)
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().gameStarted).toBe(false)

    // Retry: reset first (leading reset on each attempt), then a clean
    // start — running, sheet closed, board focused.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(resetSpy.mock.calls).toHaveLength(3)
    expect(stubGame.getState().isActive).toBe(true)
    // The session actually went running (dock enabled = running + open);
    // a surviving half-started run could never produce this.
    expect(screen.getByRole('button', { name: 'Flag' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(boardHost()).toHaveFocus()
  })

  it('a throwing reset on Retry keeps the error with Retry available; the next Retry completes', async () => {
    await renderReady()

    const gameInternals = stubGame as unknown as { state: BaseGameState }
    const startSpy = vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      gameInternals.state.isActive = true
      gameInternals.state.gameStarted = true
      throw new Error('start failed')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )

    // First Retry: the reset itself throws — the Start sheet must keep
    // the actionable error with Retry still available.
    vi.spyOn(stubGame, 'reset').mockImplementationOnce(() => {
      throw new Error('reset failed')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    // start was never re-reached: the reset throw short-circuits it.
    expect(startSpy.mock.calls).toHaveLength(1)

    // Second Retry (both once-mocks consumed): reset + start succeed.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(boardHost()).toHaveFocus()
  })

  it('selecting Hard while idle calls selectDifficulty and updates denominators + timer', async () => {
    const { container } = await renderReady()

    selectDifficultyMock.mockImplementation(
      (difficulty: MineGridDifficulty) => {
        // game.newGame updates the retained preset, then resets from it.
        stubGame.currentDifficulty = difficulty
        mutateState(stubGame, {
          difficulty,
          timeRemaining: 600,
        })
        return true
      }
    )

    fireEvent.click(screen.getByRole('radio', { name: 'Hard · 12×12' }))

    expect(selectDifficultyMock).toHaveBeenCalledTimes(1)
    expect(selectDifficultyMock).toHaveBeenCalledWith('hard')
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Hard · 12×12' })).toBeChecked()
    })
    // HUD denominators follow the hard preset (12×12, 24 mines, 120 safe).
    expect(container.querySelector('#mine-grid-flags')?.textContent).toBe(
      '0/24'
    )
    expect(container.querySelector('#mine-grid-safe')?.textContent).toBe(
      '0/120'
    )
    // Timer display and fraction: 600s remaining of the 600s duration.
    expect(container.querySelector('#mine-grid-time')?.textContent).toBe(
      '10:00'
    )
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('the difficulty option is unreachable and ignored while a run is live', async () => {
    await renderStarted()

    // The option lives only on the (closed) Start sheet while running;
    // nothing can reach selectDifficulty mid-run.
    expect(screen.queryByRole('radio', { name: 'Hard · 12×12' })).toBeNull()
    expect(selectDifficultyMock).not.toHaveBeenCalled()
  })

  it('the dock calls setActionMode and toggles aria-pressed', async () => {
    const { container } = await renderStarted()

    const flag = screen.getByRole('button', { name: 'Flag' })
    const reveal = screen.getByRole('button', { name: 'Reveal' })
    expect(reveal).toBeEnabled()
    expect(flag).toBeEnabled()

    fireEvent.click(flag)
    expect(setActionModeMock).toHaveBeenCalledWith('flag')
    expect(flag).toHaveAttribute('aria-pressed', 'true')
    expect(reveal).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(reveal)
    expect(setActionModeMock).toHaveBeenCalledWith('reveal')
    expect(reveal).toHaveAttribute('aria-pressed', 'true')
    expect(flag).toHaveAttribute('aria-pressed', 'false')
    expect(container.querySelector('.std-dock')).not.toBeNull()
  })

  it('the dock is disabled unless running and unobscured', async () => {
    render(<MineGridScreen signedIn={false} />)
    // Idle with the Start sheet open: disabled.
    expect(screen.getByRole('button', { name: 'Flag' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reveal' })).toBeDisabled()

    await renderStartedOnly()

    expect(screen.getByRole('button', { name: 'Flag' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Reveal' })).toBeEnabled()

    // Obscured by the Help sheet (Mine Grid never pauses): disabled.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(screen.getByRole('button', { name: 'Flag' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reveal' })).toBeDisabled()
  })

  /** Render + start without re-asserting dock state (shared helper). */
  async function renderStartedOnly() {
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
  }

  it('Help from the board does NOT pause and shows the time-keeps-running note', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(sheetDialog().open).toBe(true)
    })
    // Nonpausable: the run keeps running behind the sheet.
    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().isPaused).toBe(false)
    expect(screen.getByText('Time keeps running while this sheet is open.'))
    // Accordion: Rules expanded, Scoring and Controls collapsed.
    const details = document.querySelectorAll('details')
    expect(details).toHaveLength(3)
    expect(details[0].querySelector('summary')).toHaveTextContent('Rules')
    expect(details[0]).toHaveAttribute('open')

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      // Still running — never paused, so back needs no resume.
      expect(stubGame.getState().isActive).toBe(true)
    })
    expect(boardHost()).toHaveFocus()
  })

  it('Records from the board does not pause and shows the time-keeps-running note', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().isPaused).toBe(false)
    // Nonpausable: Records warns that the clock keeps going.
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
  })

  it('the Records time note appears only while a run is live (absent from Start and Results)', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    await renderReady()

    // From Start: no run is active — no time warning.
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

    // From Results: the run is over — no time warning either.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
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
    await renderReady()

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
    await stubGame.end()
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

  it('finishing opens Results with the outcome and the three stats incl. terminal correctFlags', async () => {
    const { container } = await renderStarted()

    stubGame.addScore(7, 'test')
    // Board state at the terminal position: two correctly flagged mines.
    mutateState(stubGame, {
      revealedSafeCells: 2,
      board: makeBoard([
        [{ hasMine: true, flagged: true }, { revealed: true }],
        [{ hasMine: true, flagged: true }, { revealed: true }],
      ]),
    })
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(sheetDialog().open).toBe(true)
    })
    // The outcome heading mapping is preserved (mine → Mine Detonated).
    expect(
      screen.getByRole('heading', { level: 2, name: 'Mine Detonated' })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('7')
    expect(screen.getByText('Safe cells')).toBeInTheDocument()
    expect(screen.getByText('Correct flags')).toBeInTheDocument()
    // Both projected stats read 2 (safe revealed, correct flags).
    expect(screen.getAllByText('2')).toHaveLength(2)
    expect(screen.getByText('Time left')).toBeInTheDocument()
    // Timer value is retained until reset.
    expect(container.textContent).toContain('05:00')
    expect(screen.queryByRole('button', { name: 'Play again' })).toBeEnabled()
  })

  it('Play again returns to Start: idle, not auto-started, mode Reveal, difficulty retained', async () => {
    await renderReady()
    selectDifficultyMock.mockImplementation(
      (difficulty: MineGridDifficulty) => {
        stubGame.currentDifficulty = difficulty
        mutateState(stubGame, { difficulty, timeRemaining: 600 })
        return true
      }
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Hard · 12×12' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Hard · 12×12' })).toBeChecked()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Flag' }))
    expect(screen.getByRole('button', { name: 'Flag' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    // Idle, never auto-started.
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().gameStarted).toBe(false)
    expect(stubGame.getState().isGameOver).toBe(false)
    // Difficulty tier retained through the reset.
    expect(screen.getByRole('radio', { name: 'Hard · 12×12' })).toBeChecked()
    // Action mode reset to Reveal.
    expect(screen.getByRole('button', { name: 'Reveal' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByRole('button', { name: 'Flag' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
  })

  it('has no Pause tool and no End run tool in any phase', async () => {
    await renderReady()
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'End Game' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'End Game' })).toBeNull()

    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'End Game' })).toBeNull()
  })

  it('wires exactly one end listener while mounted (single toast owner)', async () => {
    await renderReady()
    // The session adapter owns the only 'end' listener the island creates;
    // the toast forwarder is attached once inside the real initializer
    // (asserted there), never duplicated on the island side.
    expect(stubGame.listenerCount('end')).toBe(1)
  })

  it('getResult() returns null before finish and a detached clone after', async () => {
    await renderStarted()
    const handle = (window as WindowWithMineGridGame).mineGridGame
    expect(typeof handle?.getResult).toBe('function')
    expect(handle?.getResult?.()).toBeNull()

    stubGame.addScore(15, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(handle?.getResult?.()).toMatchObject({
      score: 15,
      saveStatus: 'saved',
    })
    // Detached clone per call: a debug caller gets a fresh object —
    // including nested stats — and cannot mutate the cached result the
    // app reads.
    const first = handle?.getResult?.()
    expect(handle?.getResult?.()).not.toBe(first)
    expect(first?.stats).not.toBe(handle?.getResult?.()?.stats)
    if (first?.stats) {
      first.stats.result = 'mutated'
    }
    expect(handle?.getResult?.()?.stats?.result).toBe('mine')
  })

  it('signed-in Start shows the known best and results render the record line', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    render(<MineGridScreen signedIn />)
    await waitFor(() => {
      expect(screen.getByText('Best · 120')).toBeInTheDocument()
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledWith('mine_grid')

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await waitFor(() => {
      expect(screen.getByText('Previous best')).toBeInTheDocument()
    })
    expect(document.querySelector('.std-record-value')?.textContent).toBe('120')
    expect(screen.queryByText('New best')).not.toBeInTheDocument()
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = await renderReady()

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect((window as WindowWithMineGridGame).mineGridGame).toBeUndefined()
    // Session adapter (six events + state-change) and the shared
    // forwarder's end listener are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('state-change')).toBe(0)
  })

  it('the Start sheet opens Help and Records; Back returns to Start', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    await renderReady()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    // From Start no timer runs — no time-keeps-running note (the live-run
    // note is covered by the Help-from-the-board test above).
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Got it' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
})
