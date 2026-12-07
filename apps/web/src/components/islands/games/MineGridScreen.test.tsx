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
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  BaseGame,
  type BaseGameConfig,
  type BaseGameState,
  type BaseGameStats,
} from '@cetus/games'
import { GameID } from '@cetus/shared/games'
import type {
  MineGridDifficulty,
  MineGridStats,
} from '@cetus/games/mine-grid/types'

const { initMineGridGameFrameworkMock } = vi.hoisted(() => ({
  initMineGridGameFrameworkMock: vi.fn(),
}))

const setActionModeMock = vi.fn()
const selectDifficultyMock = vi.fn()

vi.mock('@/lib/games/mine-grid/initFramework', () => ({
  initMineGridGameFramework: initMineGridGameFrameworkMock,
}))

import MineGridScreen from './MineGridScreen'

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
      // Mine-Grid-projected fields the island's projector reads.
      difficulty: 'medium',
      flagsPlaced: 0,
      revealedSafeCells: 0,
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
}

type WindowWithMineGridGame = Window & {
  mineGridGame?: { cleanup: () => void }
}

function mutateState(
  game: StubGame,
  patch: Partial<{
    difficulty: MineGridDifficulty
    flagsPlaced: number
    revealedSafeCells: number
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

describe('MineGridScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock

  beforeEach(() => {
    vi.clearAllMocks()
    stubGame = new StubGame(GameID.MINE_GRID, {
      duration: 300,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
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
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
  })

  it('mounts the initializer on the ref host element and publishes the debug handle', async () => {
    const { container } = render(<MineGridScreen />)

    // SSR/host markup keeps the frozen e2e selectors.
    const host = container.querySelector('#mine-grid-container')
    expect(host).not.toBeNull()
    expect(container.querySelector('#mine-grid-board')).not.toBeNull()
    for (const id of [
      'easy-btn',
      'medium-btn',
      'hard-btn',
      'reveal-mode-btn',
      'flag-mode-btn',
    ]) {
      expect(container.querySelector(`#${id}`)).not.toBeNull()
    }
    // The difficulty AND mode buttons start disabled: the initializer
    // mounts only after its async mount, and an eager pre-init selection
    // would desync React from the initializer's Reveal default. React
    // enables them as soon as the initializer handle has resolved.
    for (const id of [
      'easy-btn',
      'medium-btn',
      'hard-btn',
      'reveal-mode-btn',
      'flag-mode-btn',
    ]) {
      expect(container.querySelector(`#${id}`)).toBeDisabled()
    }

    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initMineGridGameFrameworkMock).toHaveBeenCalledWith(host)
    expect((window as WindowWithMineGridGame).mineGridGame).toBeDefined()
    await waitFor(() => {
      expect(container.querySelector('#easy-btn')).toBeEnabled()
      expect(container.querySelector('#reveal-mode-btn')).toBeEnabled()
      expect(container.querySelector('#flag-mode-btn')).toBeEnabled()
    })
  })

  it('renders the idle HUD projection byte-equal to the legacy spans', async () => {
    const { container } = render(<MineGridScreen />)

    expect(container.querySelector('#score')?.textContent).toBe('0')
    expect(container.querySelector('#time-remaining')?.textContent).toBe('300')
    expect(container.querySelector('#difficulty')?.textContent).toBe('Medium')
    expect(container.querySelector('#flags')?.textContent).toBe('0')
    expect(container.querySelector('#safe-progress')?.textContent).toBe(
      '0 / 85'
    )
  })

  it('starts the run through session actions; no end/pause buttons exist', async () => {
    const { container } = render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))

    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
      expect(container.querySelector('#start-btn')).toHaveStyle({
        display: 'none',
      })
    })
    expect(screen.getByRole('button', { name: 'Reset' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'End Game' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
  })

  it('selects difficulty through the handle; React owns aria-pressed', async () => {
    const { container } = render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    selectDifficultyMock.mockImplementation(
      (difficulty: MineGridDifficulty) => {
        mutateState(stubGame, { difficulty })
        return true
      }
    )

    fireEvent.click(container.querySelector('#easy-btn') as HTMLButtonElement)

    expect(selectDifficultyMock).toHaveBeenCalledWith('easy')
    await waitFor(() => {
      expect(container.querySelector('#difficulty')?.textContent).toBe('Easy')
    })
    expect(container.querySelector('#easy-btn')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(container.querySelector('#medium-btn')).toHaveAttribute(
      'aria-pressed',
      'false'
    )
  })

  it('disables the difficulty buttons while a run is live', async () => {
    const { container } = render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(container.querySelector('#easy-btn')).toBeEnabled()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })

    for (const id of ['easy-btn', 'medium-btn', 'hard-btn']) {
      expect(container.querySelector(`#${id}`)).toBeDisabled()
    }
  })

  it('switches the action mode through the handle; React owns aria-pressed', async () => {
    const { container } = render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(
      container.querySelector('#flag-mode-btn') as HTMLButtonElement
    )
    expect(setActionModeMock).toHaveBeenCalledWith('flag')
    expect(container.querySelector('#flag-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(container.querySelector('#reveal-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'false'
    )

    fireEvent.click(
      container.querySelector('#reveal-mode-btn') as HTMLButtonElement
    )
    expect(setActionModeMock).toHaveBeenCalledWith('reveal')
    expect(container.querySelector('#reveal-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(container.querySelector('#flag-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'false'
    )
  })

  it('ignores mode clicks before initialization', () => {
    const { container } = render(<MineGridScreen />)

    // Disabled pre-init (see the mount test); fireEvent still reaches a
    // disabled button's handler, so the switchActionMode guard is what
    // keeps this a real no-op instead of a stale selection.
    fireEvent.click(
      container.querySelector('#flag-mode-btn') as HTMLButtonElement
    )

    expect(setActionModeMock).not.toHaveBeenCalled()
    expect(container.querySelector('#flag-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    expect(container.querySelector('#reveal-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('restores Reveal mode when the session returns to idle', async () => {
    const { container } = render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(
      container.querySelector('#flag-mode-btn') as HTMLButtonElement
    )
    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    await waitFor(() => {
      expect(stubGame.getState().gameStarted).toBe(false)
    })

    expect(container.querySelector('#reveal-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(container.querySelector('#flag-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'false'
    )
  })

  it('restores Reveal on replay through Start without an idle render', async () => {
    const { container } = render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(
      container.querySelector('#flag-mode-btn') as HTMLButtonElement
    )
    expect(container.querySelector('#flag-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    stubGame.end()
    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(true)
    })

    // Replay: start() clears the finished run and starts synchronously,
    // so React jumps finished → running without committing the idle
    // snapshot — the explicit replay reset (not the idle effect) must
    // mirror the initializer's Reveal restore.
    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
      expect(stubGame.getState().isGameOver).toBe(false)
    })
    expect(container.querySelector('#flag-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    expect(container.querySelector('#reveal-mode-btn')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('projects difficulty/flag/safe mutations into the stats spans', async () => {
    const { container } = render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    mutateState(stubGame, {
      difficulty: 'easy',
      flagsPlaced: 3,
      revealedSafeCells: 5,
    })

    await waitFor(() => {
      expect(container.querySelector('#difficulty')?.textContent).toBe('Easy')
    })
    expect(container.querySelector('#flags')?.textContent).toBe('3')
    expect(container.querySelector('#safe-progress')?.textContent).toBe(
      '5 / 56'
    )
  })

  it('opens the overlay with the structured result stats after ending', async () => {
    render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    stubGame.end()

    const overlay = document.querySelector('#game-over-overlay')
    await waitFor(() => {
      expect(overlay).not.toHaveClass('hidden')
    })
    expect(document.querySelector('#game-over-title')?.textContent).toBe(
      'MINE DETONATED'
    )
    expect(document.querySelector('#final-score')?.textContent).toBe('0')
    expect(document.querySelector('#final-outcome')?.textContent).toBe(
      'Mine Detonated'
    )
    expect(document.querySelector('#final-difficulty')?.textContent).toBe(
      'Easy'
    )
    expect(document.querySelector('#final-time')?.textContent).toBe('00:08')
    expect(document.querySelector('#final-incorrect-flags')?.textContent).toBe(
      '1'
    )
  })

  it('replays from the overlay play-again button through one session reset', async () => {
    render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    stubGame.end()
    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(true)
    })

    const resetSpy = vi.spyOn(stubGame, 'reset')
    fireEvent.click(
      document.querySelector('#play-again-btn') as HTMLButtonElement
    )

    // One reset per click: restart()+actions.reset() used to reset twice.
    expect(resetSpy).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(false)
      expect(stubGame.getState().isActive).toBe(false)
    })
    await waitFor(() => {
      expect(document.querySelector('#game-over-overlay')).toHaveClass('hidden')
    })
  })

  it('resets through the Reset button', async () => {
    render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start Game' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })

    const resetSpy = vi.spyOn(stubGame, 'reset')
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))

    // One reset per click: restart()+actions.reset() used to reset twice.
    expect(resetSpy).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(false)
      expect(stubGame.getState().gameStarted).toBe(false)
    })
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = render(<MineGridScreen />)
    await waitFor(() => {
      expect(initMineGridGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect((window as WindowWithMineGridGame).mineGridGame).toBeUndefined()
    // Session adapter (six events + state-change) and the shared
    // forwarder's end listener are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('state-change')).toBe(0)
  })
})
