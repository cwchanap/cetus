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
import { installDialogStubs } from '@/test/dialog-stubs'

const { initMemoryMatrixGameFrameworkMock, recordsClient } = vi.hoisted(() => ({
  initMemoryMatrixGameFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
}))

vi.mock('@/lib/games/memory-matrix/initFramework', () => ({
  initMemoryMatrixGameFramework: initMemoryMatrixGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import MemoryMatrixScreen from './MemoryMatrixScreen'

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to the
// island and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Memory-Matrix-projected fields the island's projector reads.
      matchedPairs: 0,
      totalPairs: 24,
      accuracy: 0,
      matchesFound: 0,
      totalAttempts: 0,
    } as BaseGameState
  }

  update(): void {}

  render(): void {}

  gameWon = false
  timeElapsed = 12
  timeExpired = false

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: this.timeElapsed,
      gameCompleted: this.state.isGameOver,
      matchesFound: 2,
      totalAttempts: 4,
      accuracy: 50,
      gameWon: this.gameWon,
      timeExpired: this.timeExpired,
    } as BaseGameStats
  }

  cleanup(): void {}
}

type WindowWithMemoryMatrixGame = Window & {
  memoryMatrixGame?: { cleanup: () => void }
}

function mutateState(
  game: StubGame,
  patch: Partial<{
    timeRemaining: number
    matchedPairs: number
    totalPairs: number
    accuracy: number
    matchesFound: number
    totalAttempts: number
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
  const view = render(<MemoryMatrixScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initMemoryMatrixGameFrameworkMock).toHaveBeenCalledTimes(1)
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

describe('MemoryMatrixScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.MEMORY_MATRIX, {
      duration: 60,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initMemoryMatrixGameFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      cleanup: cleanupMock,
      getState: () => stubGame.getState(),
      endGame: () => stubGame.end(),
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the shell board host and publishes the debug handle', async () => {
    const { container } = render(<MemoryMatrixScreen signedIn={false} />)

    // The shell host keeps the ref and the frozen e2e board id.
    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'memory-matrix-container')
    expect(container.querySelector('#memory-board')).not.toBeNull()

    await waitFor(() => {
      expect(initMemoryMatrixGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initMemoryMatrixGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as WindowWithMemoryMatrixGame).memoryMatrixGame
    ).toBeDefined()
  })

  it('sizes the 4/3 board with a 640px cap and no fixed 640×480 style', () => {
    const { container } = render(<MemoryMatrixScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host') as HTMLElement
    // boardAspect={4 / 3} + boardMaxPx={640} ride the host's CSS vars.
    expect(host.style.getPropertyValue('--std-board-aspect')).toBe(
      '1.3333333333333333'
    )
    expect(host.style.getPropertyValue('--std-board-max')).toBe('640px')

    // The fixed 640×480 inline style is gone: the card grid sizes fluidly
    // with inline-size container queries and tighter narrow-viewport gaps.
    const board = container.querySelector('#memory-board') as HTMLElement
    expect(board.getAttribute('style')).toBeNull()
    expect(board.className).toContain('[container-type:inline-size]')
    expect(board.className).toContain('gap-1')
    expect(board.className).toContain('sm:gap-2')
    expect(board.className).toContain('p-1')
    expect(board.className).toContain('sm:p-2')
    expect(board.className).not.toContain('border-cetus-hairline')
    expect(
      board.className.includes('grid-cols-8') &&
        board.className.includes('grid-rows-6')
    ).toBe(true)
  })

  it('renders the desktop hint row for the board (HPA-1292 visual parity)', async () => {
    const { container } = await renderStarted()

    // Desktop-only row (the shell hides .std-hint behind the phone media
    // query); the wording matches the sibling screens' click-or-tap hints.
    const hint = container.querySelector('.std-hint')
    expect(hint).not.toBeNull()
    expect(hint?.textContent).toBe('Click or tap cards to flip')
  })

  it('renders the 4-stat HUD in order (Score, Time, Pairs, Accuracy) with the 60s timer bar', async () => {
    const { container } = await renderStarted()

    const labels = Array.from(
      container.querySelectorAll('.std-stat-label')
    ).map(el => el.textContent)
    expect(labels).toEqual(['Score', 'Time', 'Pairs', 'Accuracy'])
    expect(container.querySelector('#memory-matrix-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#memory-matrix-time')?.textContent).toBe(
      '1:00'
    )
    expect(container.querySelector('#memory-matrix-pairs')?.textContent).toBe(
      '0/24'
    )
    expect(
      container.querySelector('#memory-matrix-accuracy')?.textContent
    ).toBe('0%')

    // 60s timer bar at full; live flips follow the projected state.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
    // Partial timer: 30s of 60 renders the halfway bar.
    mutateState(stubGame, { timeRemaining: 30 })
    await waitFor(() => {
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '50'
      )
    })
    mutateState(stubGame, {
      matchedPairs: 3,
      accuracy: 62.5,
      totalAttempts: 8,
    })
    await waitFor(() => {
      expect(container.querySelector('#memory-matrix-pairs')?.textContent).toBe(
        '3/24'
      )
      expect(
        container.querySelector('#memory-matrix-accuracy')?.textContent
      ).toBe('62.5%')
    })
  })

  it('keeps the legacy End run tool for live runs only', async () => {
    await renderReady()

    // Idle: no End run tool.
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(boardHost()).toHaveFocus()
    })
    const endRun = screen.getByRole('button', { name: 'End run' })
    expect(endRun).toBeEnabled()

    const endSpy = vi.spyOn(stubGame, 'end')
    fireEvent.click(endRun)
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(endSpy).toHaveBeenCalledTimes(1)

    // Results → Play again re-arms the Start sheet; the tool is gone.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Play again' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
  })

  it('shows the Restart tool during a live run and reset returns to Start', async () => {
    await renderReady()
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()
  })

  it('Help copy: the time bonus is victory-only, not per match (M3)', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.getByText(/Win bonus: \+5 per second left/)
    ).toBeInTheDocument()
    expect(screen.queryByText(/Per match.*Time bonus/)).toBeNull()
    // The rules no longer imply a per-match speed bonus.
    expect(screen.queryByText(/Faster matches score more/)).toBeNull()
  })

  it('opens the Results sheet with Pairs found, Accuracy, and Attempts', async () => {
    await renderStarted()

    stubGame.addScore(450, 'match')
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // M2: a manual end with time remaining is a NEUTRAL completion, not
    // the timeout headline.
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Run complete' })
    ).toBeInTheDocument()
    const results = within(sheetDialog())
    expect(results.getByText('Pairs found')).toBeInTheDocument()
    expect(results.getByText('2/24')).toBeInTheDocument()
    expect(results.getByText('Accuracy')).toBeInTheDocument()
    expect(results.getByText('50%')).toBeInTheDocument()
    expect(results.getByText('Attempts')).toBeInTheDocument()
    expect(results.getByText('4')).toBeInTheDocument()
  })

  it("reserves the Time's up Results heading for an expired timer", async () => {
    await renderStarted()

    stubGame.timeElapsed = 60
    stubGame.timeExpired = true
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: "Time's up" })
    ).toBeInTheDocument()
  })

  it('keeps the Help sheet to the three legacy sections', async () => {
    await renderReady()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })

    const headings = Array.from(
      sheetDialog().querySelectorAll('h3, h4, summary')
    ).map(el => el.textContent)
    expect(headings).toEqual(['Rules', 'Scoring', 'Controls'])
    // The legacy scoring table copy carries over.
    expect(sheetDialog().textContent).toContain('+100')
    expect(sheetDialog().textContent).toContain('+5 per second left')
    // Controls must describe the real card keyboard support (the renderer
    // binds Enter and Space on the focusable cards) — never claim none.
    expect(sheetDialog().textContent).toContain('Enter or Space')
    expect(sheetDialog().textContent).not.toContain('no keyboard controls')
  })

  it('opens Help and Records from a live run; Back and backdrop return to the board', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
  })

  it('opens the Victory Results sheet when the run was won', async () => {
    await renderStarted()
    stubGame.gameWon = true
    stubGame.addScore(500, 'match')
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Victory' })
    ).toBeInTheDocument()
  })

  it('shows a retryable init error and recovers', async () => {
    initMemoryMatrixGameFrameworkMock.mockRejectedValueOnce(
      new Error('init failed')
    )
    render(<MemoryMatrixScreen signedIn={false} />)

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not load the game.'
      )
    })
    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(initMemoryMatrixGameFrameworkMock).toHaveBeenCalledTimes(2)
  })

  it('shows a retryable Start error and recovers', async () => {
    await renderReady()
    vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      throw new Error('start failed')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not start the run.'
      )
    })
    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = await renderReady()

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithMemoryMatrixGame).memoryMatrixGame
    ).toBeUndefined()
    // Session adapter (six events + state-change) and the shared
    // forwarder's end listener are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('state-change')).toBe(0)
  })

  it('the Records tool opens Records from a live run and Back returns to the board', async () => {
    await renderStarted()
    // Nonpausable: no Pause tool exists; the clock keeps running.
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()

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

  // The mocked initializer fails at mount — the Start sheet surfaces
  // the fatal error with a Retry that re-runs initialization.
  it('surfaces a fatal init error on the Start sheet; Retry re-runs initialization', async () => {
    initMemoryMatrixGameFrameworkMock.mockResolvedValueOnce(undefined)
    render(<MemoryMatrixScreen signedIn={false} />)

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not load the game.'
      )
    })
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(
      within(sheetDialog()).getByRole('button', { name: 'Start' })
    ).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(initMemoryMatrixGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // A thrown start keeps the Start sheet open with the start-error
  // message; Retry (the once-mock consumed) restarts the run.
  it('a thrown start keeps the Start sheet with a start-error Retry', async () => {
    await renderReady()

    vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      throw new Error('start failed')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // Idle sheets never carry the time warning — the note is rendered
  // only while a run is live.
  it('Help and Records from the Start sheet show no time-keeps-running note', async () => {
    await renderReady()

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

  // A won run takes the Victory headline (both the sheet title and
  // the outcome arm read gameWon).
  it('a won run opens Results with the Victory headline', async () => {
    await renderStarted()

    vi.spyOn(stubGame, 'getGameStats').mockReturnValue({
      finalScore: 900,
      timeElapsed: 40,
      gameCompleted: true,
      matchesFound: 24,
      totalAttempts: 30,
      accuracy: 80,
      gameWon: true,
    } as BaseGameStats)
    stubGame.addScore(900, 'win')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Victory' })
    ).toBeInTheDocument()
  })

  // An expiry with no win says the timer ran out (title + outcome
  // arms), not the neutral completion.
  it('a run that expires with no win opens Results with the timeout headlines', async () => {
    await renderStarted()

    stubGame.timeExpired = true
    mutateState(stubGame, { timeRemaining: 0 })
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: "Time's up" })
    ).toBeInTheDocument()
  })

  // A finished run whose stats payload is absent (bare end, no
  // provisional stats) takes the neutral Results headline.
  it('a finished run without result stats opens Results with the neutral headline', async () => {
    await renderStarted()

    vi.spyOn(stubGame, 'getGameStats').mockReturnValue(
      undefined as unknown as BaseGameStats
    )
    stubGame.addScore(300, 'run')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Run complete' })
    ).toBeInTheDocument()
  })
})
