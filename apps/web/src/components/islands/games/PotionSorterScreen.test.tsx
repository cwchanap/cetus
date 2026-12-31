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
import {
  createPotionSorterConfig,
  PotionSorterGame,
} from '@cetus/games/potion-sorter/PotionSorterGame'
import { POTION_SORTER_PRESETS } from '@cetus/games/potion-sorter/levels'
import type {
  PotionSorterDifficulty,
  PotionTube,
} from '@cetus/games/potion-sorter/types'
import { installDialogStubs } from '@/test/dialog-stubs'

const {
  initPotionSorterGameFrameworkMock,
  recordsClient,
  captureBestBaselineMock,
} = vi.hoisted(() => ({
  initPotionSorterGameFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
  captureBestBaselineMock: vi.fn(),
}))

vi.mock('@/lib/games/potion-sorter/initFramework', () => ({
  initPotionSorterGameFramework: initPotionSorterGameFrameworkMock,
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

import PotionSorterScreen from './PotionSorterScreen'

// A dead-end board: two mismatched tubes, no empty tube — hasLegalMove is
// false while the run is still playable.
const DEAD_END_TUBES: PotionTube[] = [['cyan'], ['magenta']]

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to the
// island and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  // Mirrors the real game's retained preset: newGame() updates the
  // difficulty and every reset re-derives the state from it.
  currentDifficulty: PotionSorterDifficulty = 'medium'

  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Potion-Sorter-projected fields the island's projector reads (real
      // PotionSorterState shape: 'playing' until the run ends). The ??
      // keeps the first construction safe: the base constructor runs
      // BEFORE the currentDifficulty field initializer.
      difficulty: this.currentDifficulty ?? 'medium',
      tubes: POTION_SORTER_PRESETS.medium.initialTubes.map(tube => [...tube]),
      selectedTubeIndex: null,
      movesMade: 0,
      undosUsed: 0,
      result: 'playing',
    } as BaseGameState
  }

  // Mirrors the portable handle the dock/Start option call: rejects live
  // runs, retains the preset, announces through the shared state-change.
  newGame(difficulty: PotionSorterDifficulty): boolean {
    if (this.state.isActive) {
      return false
    }
    this.currentDifficulty = difficulty
    ;(
      this.state as unknown as { difficulty: PotionSorterDifficulty }
    ).difficulty = difficulty
    this.emit('state-change', { state: this.getState() })
    return true
  }

  update(): void {}

  render(): void {}

  // The dock calls this directly (Mine Grid stub keeps the same shape:
  // enough contract for the island, no puzzle machinery).
  undoCallCount = 0

  undo(): boolean {
    this.undoCallCount += 1
    return true
  }

  // Settable per test: the screen reads stats.result for the Results
  // headline (Solved / Timeout / Game Over).
  statsResult: 'solved' | 'timeout' = 'solved'

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 8,
      gameCompleted: this.state.isGameOver,
      difficulty: 'easy',
      solved: true,
      result: this.statsResult,
      movesMade: 10,
      undosUsed: 1,
    } as BaseGameStats
  }

  cleanup(): void {}
}

type WindowWithPotionSorterGame = Window & {
  potionSorterGame?: {
    cleanup: () => void
    getResult?: () => unknown
    getGame?: () => StubGame
  }
}

type StubPatch = {
  difficulty?: PotionSorterDifficulty
  movesMade?: number
  undosUsed?: number
  timeRemaining?: number
  tubes?: PotionTube[]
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

// The REAL portable game for the Start-contract legs: the mocked
// initializer hands it to the island exactly like production (the portable
// render() is a no-op, so no renderer machinery is needed). A StubGame
// proves nothing here — its newGame() swaps a difficulty field without
// touching the configured duration, so a wrong preset could pass.
function makeRealGame(): PotionSorterGame {
  return new PotionSorterGame(
    {
      ...createPotionSorterConfig('medium'),
      submitScore: vi.fn(async () => ({ success: true })),
    },
    {}
  )
}

function mountRealGame(game: PotionSorterGame, cleanup: () => void): void {
  initPotionSorterGameFrameworkMock.mockImplementation(async () => ({
    game,
    renderer: {},
    getGame: () => game,
    getState: () => game.getState(),
    cleanup,
  }))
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
  const view = render(<PotionSorterScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initPotionSorterGameFrameworkMock).toHaveBeenCalledTimes(1)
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

describe('PotionSorterScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    captureBestBaselineMock.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.POTION_SORTER, {
      duration: POTION_SORTER_PRESETS.medium.duration,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initPotionSorterGameFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      getGame: () => stubGame,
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
    const { container } = render(<PotionSorterScreen signedIn={false} />)

    // The shell host keeps the ref; the frozen e2e ids ride the board slot.
    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'potion-sorter-container')
    expect(container.querySelector('#potion-sorter-board')).not.toBeNull()
    expect(container.querySelector('#potion-sorter-status')).not.toBeNull()

    await waitFor(() => {
      expect(initPotionSorterGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initPotionSorterGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as WindowWithPotionSorterGame).potionSorterGame
    ).toBeDefined()
  })

  it('renders the 4-stat HUD in order (Score, Time, Moves, Undos)', async () => {
    const { container } = await renderStarted()

    const labels = Array.from(
      container.querySelectorAll('.std-stat-label')
    ).map(el => el.textContent)
    expect(labels).toEqual(['Score', 'Time', 'Moves', 'Undos'])
    // Score first and big; time formatted from the active medium preset.
    expect(container.querySelector('#potion-sorter-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#potion-sorter-time')?.textContent).toBe(
      '05:00'
    )
    expect(container.querySelector('#potion-sorter-moves')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#potion-sorter-undos')?.textContent).toBe(
      '0'
    )
  })

  it('drives the timer bar with the ACTIVE preset duration (180 → 300 → 480)', async () => {
    const { container } = await renderReady()

    const timerValue = () =>
      container.querySelector('.std-tbar')?.getAttribute('aria-valuenow')

    // 90s remaining: Easy 90/180 = 50%.
    mutateState(stubGame, { difficulty: 'easy', timeRemaining: 90 })
    await waitFor(() => {
      expect(timerValue()).toBe('50')
    })

    // Same 90s over the 300s medium preset → 30%.
    fireEvent.click(screen.getByRole('radio', { name: /Medium/ }))
    await waitFor(() => {
      expect(timerValue()).toBe('30')
    })

    // Same 90s over the 480s hard preset → 18.75% → rounded 19%.
    fireEvent.click(screen.getByRole('radio', { name: /Hard/ }))
    await waitFor(() => {
      expect(timerValue()).toBe('19')
    })
  })

  it('starts the selected difficulty through the Start sheet (newGame on the handle)', async () => {
    await renderReady()

    const newGame = vi.spyOn(stubGame, 'newGame')
    fireEvent.click(screen.getByRole('radio', { name: /Easy/ }))
    await waitFor(() => {
      expect(newGame).toHaveBeenCalledWith('easy')
    })
    expect(screen.getByRole('radio', { name: /Easy/ })).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })
    // The run keeps the selected preset (stub retains the difficulty).
    expect(
      (stubGame.getState() as unknown as { difficulty: PotionSorterDifficulty })
        .difficulty
    ).toBe('easy')
    expect(boardHost()).toHaveFocus()
  })

  it('shows exactly Easy / Medium / Hard options — the per-preset clock lives in Help (R17)', async () => {
    await renderReady()

    // Exact accessible names: no `· 180s`-style suffixes.
    expect(screen.getByRole('radio', { name: 'Easy' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Hard' })).toBeInTheDocument()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    // The durations sentence moved here from the option labels.
    expect(
      within(sheetDialog()).getByText(
        /The clock is 180 seconds on Easy, 300 on Medium, and 480 on Hard\./
      )
    ).toBeInTheDocument()
  })

  it('Start-contract leg 1: default Start runs the REAL default preset (medium, 300s on the clock)', async () => {
    const realGame = makeRealGame()
    mountRealGame(realGame, cleanupMock)
    const { container } = await renderReady()
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeChecked()

    // Freeze the clock BEFORE the Start click so the real GameTimer's 1s
    // interval becomes a faked, manually advanced timer (SignalSwitch
    // precedent) — the run is genuinely RUNNING, and every number below
    // comes from the real game's own countdown.
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(sheetDialog().open).toBe(false)
      expect(realGame.getState().isActive).toBe(true)

      // Right after start the real state carries the default preset and
      // the full default clock (300s, not an injected stub value).
      expect(realGame.getState().difficulty).toBe('medium')
      expect(realGame.getState().timeRemaining).toBe(300)
      expect(container.querySelector('#potion-sorter-time')?.textContent).toBe(
        '05:00'
      )
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '100'
      )

      // 90s of real timer later: 210/300 = 70% — the HUD denominator is
      // the ACTIVE 300s preset (a 480s denominator would read 44).
      act(() => {
        vi.advanceTimersByTime(90_000)
      })
      expect(realGame.getState().timeRemaining).toBe(210)
      expect(container.querySelector('#potion-sorter-time')?.textContent).toBe(
        '03:30'
      )
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '70'
      )
    } finally {
      // Kills the faked timer interval before real timers return.
      realGame.destroy()
      vi.useRealTimers()
    }
  })

  it('Start-contract leg 2: selecting Hard then Start runs the REAL hard preset (480s on the clock)', async () => {
    const realGame = makeRealGame()
    mountRealGame(realGame, cleanupMock)
    const { container } = await renderReady()

    // Selecting Hard retunes the REAL game while idle: newGame('hard')
    // swaps the configured duration AND the puzzle preset.
    fireEvent.click(screen.getByRole('radio', { name: 'Hard' }))
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Hard' })).toBeChecked()
    })
    expect(realGame.getState().difficulty).toBe('hard')
    expect(realGame.getState().timeRemaining).toBe(480)

    vi.useFakeTimers()
    try {
      // Start starts the ALREADY-SELECTED preset (R16: no second newGame).
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(sheetDialog().open).toBe(false)
      expect(realGame.getState().isActive).toBe(true)

      // Right after start the run carries the selected hard preset and
      // the full 480s clock — a newGame that ignored its argument would
      // still read medium/300 here.
      expect(realGame.getState().difficulty).toBe('hard')
      expect(realGame.getState().timeRemaining).toBe(480)
      expect(container.querySelector('#potion-sorter-time')?.textContent).toBe(
        '08:00'
      )
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '100'
      )

      // 90s in: 390/480 = 81% — the denominator is the ACTIVE 480s preset
      // (a 300s denominator would read 70).
      act(() => {
        vi.advanceTimersByTime(90_000)
      })
      expect(realGame.getState().timeRemaining).toBe(390)
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '81'
      )
    } finally {
      realGame.destroy()
      vi.useRealTimers()
    }
  })

  it('Start-contract leg 3: Play again keeps the REAL hard preset for the replay (480s on the clock)', async () => {
    const realGame = makeRealGame()
    mountRealGame(realGame, cleanupMock)
    const { container } = await renderReady()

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
      expect(realGame.getState().timeRemaining).toBe(480)

      // Finish the run through the real game; Results arrives via the
      // real finished transition.
      await act(async () => {
        await realGame.end()
      })
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')

      // Play again resets to the Start sheet — the retained preset
      // survives (config.preset is still hard, so the idle reset
      // re-derives difficulty hard and a full 480s clock).
      fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
      await act(async () => {})
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByRole('radio', { name: 'Hard' })).toBeChecked()
      expect(realGame.getState().difficulty).toBe('hard')
      expect(realGame.getState().timeRemaining).toBe(480)
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '100'
      )

      // And the replay starts the retained hard preset with the full
      // clock.
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(realGame.getState().isActive).toBe(true)
      expect(realGame.getState().difficulty).toBe('hard')
      expect(realGame.getState().timeRemaining).toBe(480)
      expect(container.querySelector('#potion-sorter-time')?.textContent).toBe(
        '08:00'
      )
      act(() => {
        vi.advanceTimersByTime(90_000)
      })
      expect(realGame.getState().timeRemaining).toBe(390)
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '81'
      )
    } finally {
      realGame.destroy()
      vi.useRealTimers()
    }
  })

  it('renders the always-visible Undo dock with hintLast order and the dead-end signal', async () => {
    const { container } = await renderStarted()

    const dock = container.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    // Always visible: no touch-only modifier.
    expect(dock).not.toHaveClass('std-dock-touch-only')
    const undo = dockButtons(container)[0]
    expect(undo).toBeDisabled()
    expect(undo.textContent).toBe('Undo')
    expect(undo).toHaveAttribute('data-game-key-passthrough', '')
    expect(undo.dataset.deadEnd).toBe('false')

    // hintLast: the desktop hint row renders AFTER the dock row.
    const rows = Array.from(
      container.querySelector('.std-stage')?.children ?? []
    ).map(el => el.className)
    expect(rows.indexOf('std-dock')).toBeGreaterThan(
      rows.indexOf('std-board-host')
    )
    expect(rows.indexOf('std-hint')).toBeGreaterThan(rows.indexOf('std-dock'))

    // The dead-end signal rides the projected state: a playable board with
    // no legal pour flags the button, restoring the board clears it.
    mutateState(stubGame, { tubes: DEAD_END_TUBES, movesMade: 1 })
    await waitFor(() => {
      expect(dockButtons(container)[0].dataset.deadEnd).toBe('true')
    })
    expect(dockButtons(container)[0]).toHaveAttribute(
      'aria-label',
      'Undo last pour — dead end detected'
    )

    mutateState(stubGame, {
      tubes: POTION_SORTER_PRESETS.medium.initialTubes.map(tube => [...tube]),
    })
    await waitFor(() => {
      expect(dockButtons(container)[0].dataset.deadEnd).toBe('false')
    })
  })

  it('dock Undo clicks call undo() and announce the parity status', async () => {
    const undo = vi.spyOn(stubGame, 'undo')
    const { container } = await renderStarted()
    mutateState(stubGame, { movesMade: 1 })
    await waitFor(() => {
      expect(dockButtons(container)[0]).toBeEnabled()
    })

    fireEvent.click(dockButtons(container)[0])

    expect(undo).toHaveBeenCalledTimes(1)
    expect(container.querySelector('#potion-sorter-status')?.textContent).toBe(
      'Last pour undone.'
    )
  })

  it('dock Undo is disabled while idle and while a sheet covers the run', async () => {
    const { container } = await renderReady()

    // Idle: disabled.
    expect(dockButtons(container)[0]).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(dockButtons(container)[0]).toBeDisabled()

    mutateState(stubGame, { movesMade: 1 })
    await waitFor(() => {
      expect(dockButtons(container)[0]).toBeEnabled()
    })

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(dockButtons(container)[0]).toBeDisabled()
  })

  it('tracks real undo availability across a pour and undo', async () => {
    const realGame = makeRealGame()
    mountRealGame(realGame, cleanupMock)
    try {
      const { container } = await renderStarted()
      expect(dockButtons(container)[0]).toBeDisabled()

      // Medium tube 0's top cyan layer can pour into empty tube 5.
      act(() => {
        realGame.activateTube(0)
        realGame.activateTube(5)
      })
      await waitFor(() => {
        expect(dockButtons(container)[0]).toBeEnabled()
      })

      act(() => {
        realGame.undo()
      })
      await waitFor(() => {
        expect(dockButtons(container)[0]).toBeDisabled()
      })
    } finally {
      realGame.destroy()
    }
  })

  it('Space and Enter each activate a focused dock Undo exactly once — repeat and keyup cannot re-fire', async () => {
    const undo = vi.spyOn(stubGame, 'undo')
    const { container } = await renderStarted()
    mutateState(stubGame, { movesMade: 1 })
    await waitFor(() => {
      expect(dockButtons(container)[0]).toBeEnabled()
    })
    const button = dockButtons(container)[0]

    button.focus()
    for (const key of [' ', 'Enter']) {
      // Firefox can synthesize a click on keyup even when the keydown
      // default was prevented — the button activates exactly once on
      // keydown, never on repeat or keyup, and cancelable keyups must
      // arrive default-prevented.
      fireEvent.keyDown(button, { key })
      expect(undo).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(button, { key, repeat: true })
      expect(undo).toHaveBeenCalledTimes(1)

      const up = fireEvent.keyUp(button, { key, cancelable: true })
      expect(up).toBe(false)
      expect(undo).toHaveBeenCalledTimes(1)

      undo.mockClear()
    }
  })

  it('unrelated keys never activate the dock Undo', async () => {
    const undo = vi.spyOn(stubGame, 'undo')
    const { container } = await renderStarted()
    mutateState(stubGame, { movesMade: 1 })
    await waitFor(() => {
      expect(dockButtons(container)[0]).toBeEnabled()
    })
    const button = dockButtons(container)[0]

    fireEvent.keyDown(button, { key: 'ArrowLeft' })
    fireEvent.keyUp(button, { key: 'ArrowLeft' })

    expect(undo).not.toHaveBeenCalled()
  })

  it('the End run tool ends a live run and opens Results', async () => {
    await renderReady()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'End run' }))

    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
  })

  it('opens the Results sheet with Moves, Undos, and Time left', async () => {
    await renderStarted()

    stubGame.addScore(2500, 'solve')
    mutateState(stubGame, { timeRemaining: 95 })
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    const results = within(sheetDialog())
    expect(results.getByText('Moves')).toBeInTheDocument()
    expect(results.getByText('10')).toBeInTheDocument()
    expect(results.getByText('Undos')).toBeInTheDocument()
    expect(results.getByText('1')).toBeInTheDocument()
    expect(results.getByText('Time left')).toBeInTheDocument()
    expect(results.getByText('01:35')).toBeInTheDocument()
  })

  it('labels a timeout result as Timeout', async () => {
    await renderStarted()

    stubGame.statsResult = 'timeout'
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // The stats' result drives the headline: a run the clock ran out on
    // reads Timeout, not Solved.
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Timeout' })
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
  })

  it('live-run Help and Records keep time running and return to the board', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: GameID.POTION_SORTER,
      gameName: 'Potion Sorter',
      leaderboard: [],
    })
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    expect(stubGame.getState().isActive).toBe(true)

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
    expect(stubGame.getState().isActive).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
  })

  it("the Start sheet's Records opens the Records sheet and Back returns to Start", async () => {
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: GameID.POTION_SORTER,
      gameName: 'Potion Sorter',
      leaderboard: [],
    })
    await renderReady()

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
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument()
  })

  it('shows a retryable init error and recovers', async () => {
    initPotionSorterGameFrameworkMock.mockRejectedValueOnce(
      new Error('init failed')
    )
    render(<PotionSorterScreen signedIn={false} />)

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
    expect(initPotionSorterGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a retryable Start error when start throws and recovers', async () => {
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
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')

    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })
  })

  it('has no legacy difficulty/undo chrome ids', () => {
    const { container } = render(<PotionSorterScreen signedIn={false} />)

    for (const id of [
      'easy-btn',
      'medium-btn',
      'hard-btn',
      'undo-btn',
      'difficulty',
      'moves',
      'undos',
      'game-over-overlay',
    ]) {
      expect(container.querySelector(`#${id}`)).toBeNull()
    }
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = await renderReady()

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithPotionSorterGame).potionSorterGame
    ).toBeUndefined()
    // Session adapter (six events + state-change) and the shared
    // forwarder's end listener are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('state-change')).toBe(0)
  })

  // I1: the nonpausable screens' only restart path — the title-row
  // Restart tool (the shell's R25 keyboard contract), live-only, wired to
  // the reset lifecycle (discards the attempt, no score submission).
  it('Restart tool: live-only, absent on Results, click restarts the run', async () => {
    render(<PotionSorterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    // Idle (Start sheet): no Restart tool.
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    // Live: present; click → reset lifecycle, the Start sheet reopens.
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()

    // Results: absent there too.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()
  })

  it('the Records tool opens Records from a live run and Back returns to the board', async () => {
    await renderStarted()
    // Nonpausable: no Pause tool; Restart is the only run-reset path.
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
  it('dock buttons own their keyboard activation: repeats and foreign keys are no-ops', async () => {
    const { container } = await renderStarted()
    mutateState(stubGame, { movesMade: 1 })
    await waitFor(() => {
      expect(dockButtons(container)[0]).toBeEnabled()
    })
    const dock = dockButtons(container)[0]

    fireEvent.keyDown(dock, { key: 'Enter', repeat: true })
    fireEvent.keyDown(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'Enter' })
    // The early returns kept the board untouched: still live, sheet closed.
    expect(sheetDialog().open).toBe(false)
    expect(stubGame.undoCallCount).toBe(0)
  })

  // The mocked initializer fails at mount — the Start sheet surfaces
  // the fatal error with a Retry that re-runs initialization.
  it('surfaces a fatal init error on the Start sheet; Retry re-runs initialization', async () => {
    initPotionSorterGameFrameworkMock.mockResolvedValueOnce(undefined)
    render(<PotionSorterScreen signedIn={false} />)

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
    expect(initPotionSorterGameFrameworkMock).toHaveBeenCalledTimes(2)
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
})
