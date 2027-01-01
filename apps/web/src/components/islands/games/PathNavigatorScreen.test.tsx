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
import { installDialogStubs } from '@/test/dialog-stubs'

const { initPathNavigatorGameFrameworkMock, movePlayerMock, recordsClient } =
  vi.hoisted(() => ({
    initPathNavigatorGameFrameworkMock: vi.fn(),
    movePlayerMock: vi.fn(),
    recordsClient: {
      getBestScore: vi.fn(),
      getLeaderboard: vi.fn(),
    },
  }))

vi.mock('@/lib/games/path-navigator/initFramework', () => ({
  initPathNavigatorGameFramework: initPathNavigatorGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import PathNavigatorScreen, { REPEAT_MS } from './PathNavigatorScreen'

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
      // Path Navigator-projected fields the island's projector reads.
      currentLevel: 1,
    } as BaseGameState
  }

  update(): void {}

  render(): void {}

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 27,
      gameCompleted: this.state.isGameOver,
      levelsCompleted: 2,
      totalTime: 41.4,
      averageTimePerLevel: 20.7,
      pathViolations: 0,
      perfectLevels: 2,
      timeBonusTotal: 45,
    } as BaseGameStats
  }

  cleanup(): void {}
}

type WindowWithPathNavigatorGame = Window & {
  pathNavigatorGame?: { cleanup: () => void }
}

function mutateState(game: StubGame, level: number): void {
  const state = (
    game as unknown as {
      state: Record<string, unknown>
    }
  ).state
  const emit = (
    game as unknown as {
      emit: (type: string, data?: unknown) => void
    }
  ).emit.bind(game)
  // Real ordering in completeLevel: addScore fires score-update while
  // currentLevel still holds the previous level; the transition lands and
  // a state-change notification refreshes the session projection.
  emit('score-update', { score: game.getState().score })
  state.currentLevel = level
  // The real state always carries the fixed total (PathNavigatorState.
  // totalLevels); the stub mirrors it so the HUD renders `n/4`.
  state.totalLevels = 4
  emit('state-change', { state: game.getState() })
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

async function renderStarted(signedIn = false) {
  const view = render(<PathNavigatorScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
  })
  return view
}

describe('PathNavigatorScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let endGameMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.PATH_NAVIGATOR, {
      duration: 60,
      pausable: true,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    endGameMock = vi.fn(() => stubGame.end())
    initPathNavigatorGameFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      cleanup: cleanupMock,
      restart: () => stubGame.reset(),
      getState: () => stubGame.getState(),
      endGame: endGameMock,
      movePlayer: movePlayerMock,
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    vi.useRealTimers()
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the shell board host and publishes the debug handle', async () => {
    const { container } = render(<PathNavigatorScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'path-navigator-container')

    await waitFor(() => {
      expect(initPathNavigatorGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initPathNavigatorGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as WindowWithPathNavigatorGame).pathNavigatorGame
    ).toBeDefined()
  })

  it('sizes the board for the 4:3 Pixi canvas and keeps no legacy chrome ids', () => {
    const { container } = render(<PathNavigatorScreen signedIn={false} />)

    // boardAspect={4 / 3} + boardMaxPx={800} ride the host's CSS vars.
    const host = container.querySelector('.std-board-host')
    expect(host?.getAttribute('style')).toContain('--std-board-max: 800px')
    expect(host?.getAttribute('style')).toContain(
      '--std-board-aspect: 1.3333333333333333'
    )

    // Retired GameScreen chrome has no shell replacement ids. (The shell
    // keeps its own stable #start-btn / #final-score ids.)
    for (const id of [
      'score',
      'time-remaining',
      'level',
      'levels-completed',
      'total-time',
      'end-btn',
      'pause-btn',
      'reset-btn',
      'game-over-overlay',
      'play-again-btn',
    ]) {
      expect(container.querySelector(`#${id}`)).toBeNull()
    }
  })

  it('shows the HUD 3 items in order (Score first) plus the timer bar', () => {
    const { container } = render(<PathNavigatorScreen signedIn={false} />)

    const hudLabels = Array.from(
      container.querySelectorAll('.std-hud .std-stat-label')
    ).map(el => el.textContent)
    expect(hudLabels).toEqual(['Score', 'Time', 'Level'])
    expect(container.querySelector('#path-navigator-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#path-navigator-time')?.textContent).toBe(
      '60s'
    )
    expect(container.querySelector('#path-navigator-level')?.textContent).toBe(
      '1/4'
    )
    // 60s of the 60s duration = a full timer bar.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('projects level progress into the HUD Level counter', async () => {
    const { container } = await renderStarted()

    mutateState(stubGame, 3)

    await waitFor(() => {
      expect(
        container.querySelector('#path-navigator-level')?.textContent
      ).toBe('3/4')
    })
  })

  it('renders the DirectionPad dock with std-dock-touch-only, disabled while idle', () => {
    const { container } = render(<PathNavigatorScreen signedIn={false} />)

    const dock = container.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    expect(dock).toHaveClass('std-dock-touch-only')
    expect(dock?.querySelector('[role="group"]')).toHaveAttribute(
      'aria-label',
      'Direction pad'
    )
    const padButtons = within(dock as HTMLElement).getAllByRole('button')
    expect(padButtons).toHaveLength(4)
    for (const button of padButtons) {
      expect(button).toBeDisabled()
    }
  })

  it('enables the dock only while running with no sheet', async () => {
    const { container } = await renderStarted()

    const dock = container.querySelector('.std-dock') as HTMLElement
    for (const button of within(dock).getAllByRole('button')) {
      expect(button).toBeEnabled()
    }

    // Opening a sheet (Pause) disables the pad again and releases any hold.
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    for (const button of within(dock).getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
  })

  it('steps once on press and repeats while held (80ms interval)', async () => {
    const { container } = await renderStarted()

    // Freeze the clock AFTER the run started so the hold-repeat interval
    // becomes a faked, manually advanced timer.
    vi.useFakeTimers()
    try {
      const dock = container.querySelector('.std-dock') as HTMLElement
      const up = within(dock).getByRole('button', { name: 'Up' })

      // Press: exactly one immediate step.
      fireEvent.pointerDown(up)
      expect(movePlayerMock).toHaveBeenCalledTimes(1)
      expect(movePlayerMock).toHaveBeenCalledWith('up')

      // Holding: three more repeats, same direction.
      act(() => {
        vi.advanceTimersByTime(REPEAT_MS * 3)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(4)
      expect(movePlayerMock).toHaveBeenNthCalledWith(2, 'up')
      expect(movePlayerMock).toHaveBeenNthCalledWith(4, 'up')

      // Release: no further steps.
      fireEvent.pointerUp(up)
      const callsAtRelease = movePlayerMock.mock.calls.length
      act(() => {
        vi.advanceTimersByTime(REPEAT_MS * 5)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(callsAtRelease)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops the hold when a step completes the level', async () => {
    const { container } = await renderStarted()

    vi.useFakeTimers()
    try {
      const dock = container.querySelector('.std-dock') as HTMLElement
      const right = within(dock).getByRole('button', { name: 'Right' })
      let steps = 0
      movePlayerMock.mockImplementation(() => {
        steps += 1
        if (steps === 2) {
          mutateState(stubGame, 2)
        }
      })

      fireEvent.pointerDown(right)
      expect(movePlayerMock).toHaveBeenCalledTimes(1)

      // The first repeat completes the level; the transition must retire
      // this hold instead of steering the next level from its start point.
      act(() => {
        vi.advanceTimersByTime(REPEAT_MS)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(2)

      act(() => {
        vi.advanceTimersByTime(REPEAT_MS * 3)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the hold interval on unmount mid-hold', async () => {
    const { container, unmount } = await renderStarted()

    vi.useFakeTimers()
    try {
      const up = within(
        container.querySelector('.std-dock') as HTMLElement
      ).getByRole('button', { name: 'Up' })
      fireEvent.pointerDown(up)
      expect(movePlayerMock).toHaveBeenCalledTimes(1)

      unmount()

      const callsAtUnmount = movePlayerMock.mock.calls.length
      act(() => {
        vi.advanceTimersByTime(REPEAT_MS * 5)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(callsAtUnmount)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the hold interval when the dock becomes disabled mid-hold', async () => {
    const { container } = await renderStarted()

    vi.useFakeTimers()
    try {
      const dock = container.querySelector('.std-dock') as HTMLElement
      const up = within(dock).getByRole('button', { name: 'Up' })
      fireEvent.pointerDown(up)
      expect(movePlayerMock).toHaveBeenCalledTimes(1)

      // Opening the Pause sheet disables the pad and must stop the repeats.
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
      // Flush the disable effect (no waitFor under fake timers — its polling
      // needs the clock we froze).
      await act(async () => {})
      expect(within(dock).getByRole('button', { name: 'Up' })).toBeDisabled()
      const callsAtDisable = movePlayerMock.mock.calls.length
      act(() => {
        vi.advanceTimersByTime(REPEAT_MS * 5)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(callsAtDisable)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a release only stops the repeat of the direction that owns the hold', async () => {
    const { container } = await renderStarted()

    vi.useFakeTimers()
    try {
      const dock = container.querySelector('.std-dock') as HTMLElement
      const right = within(dock).getByRole('button', { name: 'Right' })
      const up = within(dock).getByRole('button', { name: 'Up' })

      // Hold Right: immediate step + 2 repeats.
      fireEvent.pointerDown(right)
      act(() => {
        vi.advanceTimersByTime(REPEAT_MS * 2)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(3)
      expect(movePlayerMock).toHaveBeenNthCalledWith(3, 'right')

      // Pressing Up takes over the hold (a fresh press supersedes it).
      fireEvent.pointerDown(up)
      expect(movePlayerMock).toHaveBeenCalledTimes(4)
      expect(movePlayerMock).toHaveBeenNthCalledWith(4, 'up')

      // Releasing Right must NOT stop Up's repeat (R14: only the held
      // direction's release owns the interval).
      fireEvent.pointerUp(right)
      act(() => {
        vi.advanceTimersByTime(REPEAT_MS * 3)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(7)
      expect(movePlayerMock.mock.calls.slice(4).map(call => call[0])).toEqual([
        'up',
        'up',
        'up',
      ])

      // Releasing Up stops everything.
      fireEvent.pointerUp(up)
      const callsAtRelease = movePlayerMock.mock.calls.length
      act(() => {
        vi.advanceTimersByTime(REPEAT_MS * 5)
      })
      expect(movePlayerMock).toHaveBeenCalledTimes(callsAtRelease)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the Start sheet first and keeps Start disabled until ready', async () => {
    render(<PathNavigatorScreen signedIn={false} />)

    expect(sheetDialog().open).toBe(true)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Path Navigator' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
  })

  it('Help has exactly the Rules / Scoring / Controls sections and no stale mouse text', async () => {
    render(<PathNavigatorScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    // The Help tool and the Start sheet's own link are both live while the
    // sheet is open — use the sheet's button (the e2e path too).
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })

    const details = document.querySelectorAll('details')
    expect(details).toHaveLength(3)
    expect(details[0].querySelector('summary')).toHaveTextContent('Rules')
    expect(details[1].querySelector('summary')).toHaveTextContent('Scoring')
    // Scoring mirrors completeLevel(): (15 − level time) × the level's
    // multiplier, floored, minimum 0 — a level over 15 seconds earns no
    // bonus (not a negative one).
    expect(details[1].textContent).toContain('earns no bonus')
    expect(details[2].querySelector('summary')).toHaveTextContent('Controls')
    // Controls names the real inputs; the stale "mouse" text is gone.
    expect(details[2].textContent).toContain(
      'Arrow keys or the on-screen D-pad'
    )
    expect(sheetDialog().textContent).not.toContain('mouse')
  })

  it('live-run Help and Records auto-pause and Back resumes', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: GameID.PATH_NAVIGATOR,
      gameName: 'Path Navigator',
      leaderboard: [],
    })
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(stubGame.getState().isPaused).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(stubGame.getState().isPaused).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
  })

  it('the Pause sheet resumes through Resume', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(stubGame.getState().isPaused).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
  })

  it('Help opened from Pause returns to Pause without resuming', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(stubGame.getState().isPaused).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(stubGame.getState().isPaused).toBe(true)
  })

  it('shows a retryable init error and recovers', async () => {
    initPathNavigatorGameFrameworkMock.mockRejectedValueOnce(
      new Error('init failed')
    )
    render(<PathNavigatorScreen signedIn={false} />)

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
    expect(initPathNavigatorGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a retryable Start error when start throws and recovers', async () => {
    render(<PathNavigatorScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      throw new Error('start failed')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not start the run.'
      )
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')

    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })
  })

  it('ends through the Pause sheet and opens Results with the three stats', async () => {
    await renderStarted()

    stubGame.addScore(300, 'level_complete')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))

    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.querySelector('#final-score')?.textContent).toBe('300')
    // Terminal stats come from getGameStats (2 levels, 45 total bonus),
    // read as the sheet's stat rows in order; Time left comes off the
    // session snapshot at end, formatted like the HUD Time.
    const resultsSheet = within(sheetDialog())
    expect(resultsSheet.getByText('Levels cleared')).toBeInTheDocument()
    expect(resultsSheet.getByText('Time bonus')).toBeInTheDocument()
    expect(resultsSheet.getByText('Time left')).toBeInTheDocument()
    const values = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(dd => dd.textContent)
    expect(values[0]).toBe('2')
    expect(values[1]).toBe('45')
    expect(values[2]).toMatch(/^\d+s$/)
  })

  it('Play again returns to the Start sheet without auto-starting', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Play again' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().score).toBe(0)
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = render(<PathNavigatorScreen signedIn={false} />)
    await waitFor(() => {
      expect(initPathNavigatorGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithPathNavigatorGame).pathNavigatorGame
    ).toBeUndefined()
    // Session adapter (six events) and the shared forwarder's end listener
    // are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('state-change')).toBe(0)
  })

  it('the Records tool opens Records from a live run and Back resumes the run', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'Records' })
    ).toBeInTheDocument()
    // The tool auto-paused the live run (board origin).
    expect(stubGame.getState().isPaused).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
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

  it('the Pause tool pauses and Resume restarts the clock', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'Paused' })
    ).toBeInTheDocument()
    expect(stubGame.getState().isPaused).toBe(true)

    // The Pause sheet's own Help detour returns to Pause, still paused.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(stubGame.getState().isPaused).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
  })

  it("the Start sheet's How to play opens Help and Got it returns to Start", async () => {
    render(<PathNavigatorScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'How to play' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument()
  })

  // The mocked initializer fails at mount — the Start sheet surfaces
  // the fatal error with a Retry that re-runs initialization.
  it('surfaces a fatal init error on the Start sheet; Retry re-runs initialization', async () => {
    initPathNavigatorGameFrameworkMock.mockResolvedValueOnce(undefined)
    render(<PathNavigatorScreen signedIn={false} />)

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
    expect(initPathNavigatorGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // A thrown start keeps the Start sheet open with the start-error
  // message; Retry (the once-mock consumed) restarts the run.
  it('a thrown start keeps the Start sheet with a start-error Retry', async () => {
    render(<PathNavigatorScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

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
})
