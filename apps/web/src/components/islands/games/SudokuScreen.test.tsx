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
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  BaseGame,
  type BaseGameConfig,
  type BaseGameState,
  type BaseGameStats,
} from '@cetus/games'
import { GameID } from '@cetus/shared/games'
import {
  DEFAULT_SUDOKU_CONFIG,
  SudokuGame,
} from '@cetus/games/sudoku/SudokuGame'
import type { SudokuState } from '@cetus/games/sudoku/frameworkTypes'
import type { SudokuCell } from '@cetus/games/sudoku/types'
import { installDialogStubs } from '@/test/dialog-stubs'
import { appRoot } from '@/test/app-root'

const { initSudokuGameFrameworkMock, recordsClient } = vi.hoisted(() => ({
  initSudokuGameFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
}))

vi.mock('@/lib/games/sudoku/initFramework', () => ({
  initSudokuGameFramework: initSudokuGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import SudokuScreen from './SudokuScreen'

function emptyGrid(): SudokuCell[][] {
  return Array.from({ length: 9 }, () =>
    Array.from({ length: 9 }, () => ({
      value: null,
      isGiven: false,
      isHighlighted: false,
      isConflicting: false,
    }))
  )
}

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to
// the island and the session adapter drives it for real. Sudoku-projected
// fields ride the real SudokuState shape; the pad methods record calls so
// the dock mapping stays assertable.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  statsIsComplete = false
  placedNumbers: number[] = []
  clearCallCount = 0
  // Mirrors the real game's retained difficulty: newGame() updates the
  // config and every reset re-derives the state from it.
  currentDifficulty: SudokuState['difficulty'] = 'medium'

  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      grid: { cells: emptyGrid(), selectedCell: null },
      // The ?? keeps the first construction safe: the base constructor
      // runs BEFORE the field initializer.
      difficulty: this.currentDifficulty ?? 'medium',
      mistakes: 0,
      isComplete: false,
      needsRedraw: true,
    } as BaseGameState
  }

  // Mirrors the portable handle the Start option calls: rejects live
  // runs, retains the difficulty, announces through the shared
  // state-change (the real newGame() resets through the same event).
  newGame(difficulty: SudokuState['difficulty']): void {
    if (this.state.isActive) {
      return
    }
    this.currentDifficulty = difficulty
    ;(
      this.state as unknown as { difficulty: SudokuState['difficulty'] }
    ).difficulty = difficulty
    ;(
      this as unknown as {
        emit: (type: string, data?: unknown) => void
      }
    ).emit('state-change', { state: this.getState() })
  }

  update(): void {}

  render(): void {}

  placeNumber(digit: number): void {
    this.placedNumbers.push(digit)
  }

  clearSelectedCell(): void {
    this.clearCallCount += 1
  }

  // The paused-aware accessor the island's projector consumes (the real
  // SudokuGame derives it from its timer; the stub mirrors it from state).
  getElapsedTime(): number {
    return Math.max(
      0,
      DEFAULT_SUDOKU_CONFIG.duration - this.state.timeRemaining
    )
  }

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 95,
      gameCompleted: this.statsIsComplete,
      difficulty: 'easy',
      mistakes: 0,
      isComplete: this.statsIsComplete,
      cellsFilled: 3,
    } as BaseGameStats
  }

  cleanup(): void {}
}

type WindowWithSudokuGame = Window & {
  sudokuGame?: {
    cleanup: () => void
    getResult?: () => unknown
  }
}

type StubPatch = {
  difficulty?: SudokuState['difficulty']
  timeRemaining?: number
}

function mutateState(game: StubGame, patch: StubPatch): void {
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

/** Fill the first `count` cells so the Filled HUD stat has a source. */
function fillCells(game: StubGame, count: number): void {
  const state = (game as unknown as { state: SudokuState }).state
  state.grid.cells = emptyGrid()
  for (let index = 0; index < count; index += 1) {
    state.grid.cells[Math.floor(index / 9)][index % 9].value = (index % 9) + 1
  }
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

function dockButtons(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>('.std-dock button')
  )
}

async function renderReady(signedIn = false) {
  const view = render(<SudokuScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initSudokuGameFrameworkMock).toHaveBeenCalledTimes(1)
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

describe('SudokuScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.SUDOKU, {
      duration: DEFAULT_SUDOKU_CONFIG.duration,
      pausable: true,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initSudokuGameFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      cleanup: cleanupMock,
      getState: () => stubGame.getState(),
      restart: () => stubGame.reset(),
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
    const { container } = render(<SudokuScreen signedIn={false} />)

    // The shell's square host keeps the ref and the frozen e2e id; the
    // renderer mounts the 81-cell grid into it.
    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'sudoku-container')

    await waitFor(() => {
      expect(initSudokuGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initSudokuGameFrameworkMock).toHaveBeenCalledWith(host)
    expect((window as WindowWithSudokuGame).sudokuGame).toBeDefined()
  })

  it('renders the 3-stat HUD in order (Score, Time, Filled) with the elapsed clock and no timer bar', async () => {
    const { container } = await renderStarted()

    const labels = Array.from(
      container.querySelectorAll('.std-stat-label')
    ).map(el => el.textContent)
    expect(labels).toEqual(['Score', 'Time', 'Filled'])
    expect(container.querySelector('#sudoku-score')?.textContent).toBe('0')
    // Elapsed clock starts at zero — Sudoku has no countdown.
    expect(container.querySelector('#sudoku-time')?.textContent).toBe('00:00')
    expect(container.querySelector('#sudoku-filled')?.textContent).toBe('0/81')
    // Spec decision 2: elapsed clock only — the countdown timer bar never
    // renders for Sudoku.
    expect(container.querySelector('.std-tbar')).toBeNull()
  })

  it('projects elapsed time and filled cells into the HUD', async () => {
    const { container } = await renderStarted()

    mutateState(stubGame, {
      timeRemaining: DEFAULT_SUDOKU_CONFIG.duration - 95,
    })
    await waitFor(() => {
      expect(container.querySelector('#sudoku-time')?.textContent).toBe('01:35')
    })

    fillCells(stubGame, 12)
    await waitFor(() => {
      expect(container.querySelector('#sudoku-filled')?.textContent).toBe(
        '12/81'
      )
    })
  })

  it('shows the Start sheet first: default Medium, controls disabled until ready', async () => {
    render(<SudokuScreen signedIn={false} />)

    const dialog = sheetDialog()
    expect(dialog.open).toBe(true)
    expect(dialog).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Sudoku' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Exact accessible names: plain difficulty labels, no speculative clue counts.
    const medium = screen.getByRole('radio', { name: 'Medium' })
    expect(medium).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Easy' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Hard' })).not.toBeChecked()
    // Disabled until the async mount resolves — an eager selection would
    // be silently lost.
    expect(medium).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeEnabled()
  })

  it('renders the touch-only 1-9 + Clear dock with the passthrough marker', async () => {
    const { container } = await renderStarted()

    const dock = container.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    // Touch-only: the wrapper carries the visibility modifier.
    expect(dock).toHaveClass('std-dock-touch-only')

    const buttons = dockButtons(container)
    expect(buttons).toHaveLength(10)
    expect(buttons.map(button => button.textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      'Clear',
    ])
    // Accessible names carry the action, not just the digit.
    expect(screen.getByRole('button', { name: 'Enter 5' })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Clear cell' })
    ).toBeInTheDocument()
    for (const button of buttons) {
      expect(button).toHaveAttribute('data-game-key-passthrough', '')
      expect(button).toBeEnabled()
    }
  })

  it('maps every digit button to placeNumber and Clear to clearSelectedCell', async () => {
    await renderStarted()

    for (const digit of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      fireEvent.click(screen.getByRole('button', { name: `Enter ${digit}` }))
    }
    expect(stubGame.placedNumbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])

    fireEvent.click(screen.getByRole('button', { name: 'Clear cell' }))
    expect(stubGame.clearCallCount).toBe(1)
  })

  it('the dock is disabled while idle and while a sheet covers the run', async () => {
    const { container } = await renderReady()

    // Idle with the Start sheet open: disabled.
    for (const button of dockButtons(container)) {
      expect(button).toBeDisabled()
    }

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    for (const button of dockButtons(container)) {
      expect(button).toBeEnabled()
    }

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    for (const button of dockButtons(container)) {
      expect(button).toBeDisabled()
    }
  })

  it('Space and Enter each activate a focused pad button exactly once — repeat and keyup cannot re-fire', async () => {
    await renderStarted()
    const button = screen.getByRole('button', { name: 'Enter 5' })
    button.focus()

    for (const key of [' ', 'Enter']) {
      // Firefox can synthesize a click on keyup even when the keydown
      // default was prevented — the button activates exactly once on
      // keydown, never on repeat or keyup, and cancelable keyups must
      // arrive default-prevented.
      fireEvent.keyDown(button, { key })
      expect(stubGame.placedNumbers).toEqual([5])

      fireEvent.keyDown(button, { key, repeat: true })
      expect(stubGame.placedNumbers).toEqual([5])

      const up = fireEvent.keyUp(button, { key, cancelable: true })
      expect(up).toBe(false)
      expect(stubGame.placedNumbers).toEqual([5])

      stubGame.placedNumbers = []
    }

    // Other keys leave the pad alone and keep their default behavior.
    const down = fireEvent.keyDown(button, { key: 'a', cancelable: true })
    expect(down).toBe(true)
    const up = fireEvent.keyUp(button, { key: 'a', cancelable: true })
    expect(up).toBe(true)
    expect(stubGame.placedNumbers).toEqual([])
  })

  it('selecting Hard while idle retunes the idle game (R16: onChange only)', async () => {
    await renderReady()

    const newGame = vi.spyOn(stubGame, 'newGame')
    fireEvent.click(screen.getByRole('radio', { name: 'Hard' }))

    expect(newGame).toHaveBeenCalledTimes(1)
    expect(newGame).toHaveBeenCalledWith('hard')
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Hard' })).toBeChecked()
    })
    expect((stubGame.getState() as unknown as SudokuState).difficulty).toBe(
      'hard'
    )
  })

  it('Start-contract leg 1: default Start runs the REAL default difficulty and the elapsed clock ticks', async () => {
    const realGame = makeRealGame()
    mountRealGame(realGame, cleanupMock)
    await renderReady()
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeChecked()

    // Freeze the clock BEFORE the Start click so the real GameTimer's 1s
    // interval becomes a faked, manually advanced timer (Potion Sorter
    // precedent) — the run is genuinely RUNNING.
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(sheetDialog().open).toBe(false)
      expect(realGame.getState().isActive).toBe(true)
      expect(realGame.getState().difficulty).toBe('medium')

      // 90s of real timer later: the elapsed HUD clock reads 01:30 —
      // derived from the timer's own time-update events.
      act(() => {
        vi.advanceTimersByTime(90_000)
      })
      expect(document.querySelector('#sudoku-time')?.textContent).toBe('01:30')
    } finally {
      // Kills the faked timer interval before real timers return.
      realGame.destroy()
      vi.useRealTimers()
    }
  }, 30_000)

  it('shows the synced elapsed HUD clock at fractional-second pauses and at finish (real timer)', async () => {
    const realGame = makeRealGame()
    mountRealGame(realGame, cleanupMock)
    await renderReady()

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(sheetDialog().open).toBe(false)

      const hudTime = () => document.querySelector('#sudoku-time')?.textContent

      // 0.9s in: no whole second has passed and no 1s tick has fired.
      act(() => {
        vi.advanceTimersByTime(900)
      })
      expect(hudTime()).toBe('00:00')

      // Pause at 0.9s — still 00:00.
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
      await act(async () => {})
      expect(hudTime()).toBe('00:00')

      // Resume, run 0.2s more (true elapsed 1.1s, the restarted tick has
      // not fired) and pause again: the HUD must read the game's own
      // paused-aware clock (00:01), not the stale last-tick value (00:00).
      fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
      await act(async () => {})
      act(() => {
        vi.advanceTimersByTime(200)
      })
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
      await act(async () => {})
      expect(hudTime()).toBe('00:01')

      // End the paused run: the HUD clock stays at the finished elapsed.
      fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
      await act(async () => {})
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(
        within(sheetDialog()).getByRole('heading', { name: 'Game Over' })
      ).toBeInTheDocument()
      expect(hudTime()).toBe('00:01')
    } finally {
      realGame.destroy()
      vi.useRealTimers()
    }
  }, 30_000)

  it('Start-contract leg 2: selecting Hard then Start runs the REAL hard preset', async () => {
    const realGame = makeRealGame()
    mountRealGame(realGame, cleanupMock)
    await renderReady()

    // Selecting Hard retunes the REAL game while idle: newGame('hard')
    // swaps the configured difficulty AND regenerates the idle board.
    fireEvent.click(screen.getByRole('radio', { name: 'Hard' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Hard' })).toBeChecked()
    })
    expect(realGame.getState().difficulty).toBe('hard')

    vi.useFakeTimers()
    try {
      // Start starts the ALREADY-SELECTED preset (R16: no second newGame).
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(sheetDialog().open).toBe(false)
      expect(realGame.getState().isActive).toBe(true)
      expect(realGame.getState().difficulty).toBe('hard')
    } finally {
      realGame.destroy()
      vi.useRealTimers()
    }
  }, 30_000)

  it('Start-contract leg 3: Play again keeps the REAL hard preset for the replay', async () => {
    const realGame = makeRealGame()
    mountRealGame(realGame, cleanupMock)
    await renderReady()

    fireEvent.click(screen.getByRole('radio', { name: 'Hard' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Hard' })).toBeChecked()
    })

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(realGame.getState().isActive).toBe(true)
      expect(realGame.getState().difficulty).toBe('hard')

      // Finish the run through the real game; Results arrives via the
      // real finished transition.
      await act(async () => {
        await realGame.end()
      })
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')

      // Play again resets to the Start sheet — the retained preset
      // survives (config.difficulty is still hard).
      fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
      await act(async () => {})
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByRole('radio', { name: 'Hard' })).toBeChecked()
      expect(realGame.getState().difficulty).toBe('hard')

      // And the replay starts the retained hard preset.
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(realGame.getState().isActive).toBe(true)
      expect(realGame.getState().difficulty).toBe('hard')
    } finally {
      realGame.destroy()
      vi.useRealTimers()
    }
  }, 30_000)

  it('opens the Results sheet with Solved in, Difficulty, and Score (solved run)', async () => {
    await renderStarted()

    stubGame.addScore(120, 'placement')
    stubGame.statsIsComplete = true
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', {
        name: 'Puzzle solved!',
      })
    ).toBeInTheDocument()
    const results = within(sheetDialog())
    // The mandated duplication: Score appears both as the big score line
    // and as the third stat row (spec row: Solved in, Difficulty, Score).
    const statRows = Array.from(
      sheetDialog().querySelectorAll('.std-rows dt')
    ).map(el => el.textContent)
    expect(statRows).toEqual(['Solved in', 'Difficulty', 'Score'])
    expect(results.getByText('01:35')).toBeInTheDocument()
    expect(results.getByText('Easy')).toBeInTheDocument()
    expect(sheetDialog().querySelector('#final-score')?.textContent).toBe('120')
    const statValues = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(el => el.textContent)
    expect(statValues).toEqual(['01:35', 'Easy', '120'])
  })

  it('opens the Results sheet for an unfinished run with Unsolved in place of the time', async () => {
    await renderStarted()

    stubGame.addScore(40, 'placement')
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Game Over' })
    ).toBeInTheDocument()
    // The run did not complete: "Solved in" must not show elapsed time.
    const statValues = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(el => el.textContent)
    expect(statValues).toEqual(['Unsolved', 'Easy', '40'])
    expect(sheetDialog().querySelector('#final-score')?.textContent).toBe('40')
  })

  it('keeps the Help sheet to the three legacy sections with keyboard and pad controls', async () => {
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
    // Controls must list the keyboard keys AND the touch pad.
    expect(
      within(sheetDialog()).getByText(
        /on touch, use the 1-9 and Clear pad under the board/
      )
    ).toBeInTheDocument()
  })

  it('keeps the P-reconciled pause flow through the Pause tool and pause sheet', async () => {
    await renderStarted()

    // Pausable game: the Pause tool renders while running.
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(sheetDialog().open).toBe(true)
      expect(stubGame.getState().isPaused).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
    expect(boardHost()).toHaveFocus()
  })

  it('keeps the fluid square board and drops the legacy chrome', () => {
    const { container } = render(<SudokuScreen signedIn={false} />)

    // boardAspect 1 + boardMaxPx 450 own the size; no fixed 450px island
    // container remains.
    const source = readFileSync(
      resolve(appRoot, 'src/components/islands/games/SudokuScreen.tsx'),
      'utf-8'
    )
    expect(source).toContain('boardAspect={1}')
    expect(source).toContain('boardMaxPx={450}')
    expect(source).not.toContain('width: 450')
    expect(source).not.toContain('height: 450')

    for (const id of [
      'easy-btn',
      'medium-btn',
      'hard-btn',
      'difficulty',
      'game-time',
      'game-over-overlay',
      'final-time',
      'final-difficulty',
      'restart-btn',
    ]) {
      expect(container.querySelector(`#${id}`)).toBeNull()
    }
  })

  it('opens Help and Records; Back and backdrop dismiss optional sheets', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    await renderReady()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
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
      within(sheetDialog()).getByRole('heading', { name: 'Records' })
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
  })

  it('keeps the Pause sheet Help action wired to the Help sheet', async () => {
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
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'How to play' })
    ).toBeInTheDocument()
  })

  it('shows a retryable init error and recovers', async () => {
    initSudokuGameFrameworkMock.mockRejectedValueOnce(new Error('init failed'))
    render(<SudokuScreen signedIn={false} />)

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
    expect(initSudokuGameFrameworkMock).toHaveBeenCalledTimes(2)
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
    expect((window as WindowWithSudokuGame).sudokuGame).toBeUndefined()
    // Session adapter (six events + state-change) and the shared
    // forwarder's end listener are gone.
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

  it('dock buttons own their keyboard activation: repeats and foreign keys are no-ops', async () => {
    const { container } = await renderStarted()
    const dock = dockButtons(container)[0]

    expect(dock).toBeEnabled()
    fireEvent.keyDown(dock, { key: 'Enter', repeat: true })
    fireEvent.keyDown(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'Enter' })
    // The early returns kept the board untouched: still live, sheet closed.
    expect(sheetDialog().open).toBe(false)
    expect(stubGame.placedNumbers).toEqual([])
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
    render(<SudokuScreen signedIn={false} />)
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
})

// --- Real-game helpers (R16 Start contract, Potion Sorter precedent) ---

// The REAL portable game for the Start-contract legs: the mocked
// initializer hands it to the island exactly like production (the portable
// render() is a no-op, so no renderer machinery is needed). A StubGame
// proves nothing here — its newGame() would swap a difficulty field
// without touching the configured game.
function makeRealGame(): SudokuGame {
  return new SudokuGame(
    {
      ...DEFAULT_SUDOKU_CONFIG,
      submitScore: vi.fn(async () => ({ success: true })),
    },
    {}
  )
}

function mountRealGame(game: SudokuGame, cleanup: () => void): void {
  initSudokuGameFrameworkMock.mockImplementation(async () => ({
    game,
    renderer: {},
    cleanup,
    getState: () => game.getState(),
    restart: () => game.reset(),
    endGame: () => game.end(),
  }))
}
