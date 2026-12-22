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

const { initEvaderGameFrameworkMock, recordsClient } = vi.hoisted(() => ({
  initEvaderGameFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
}))

vi.mock('@/lib/games/evader/initFramework', () => ({
  initEvaderGameFramework: initEvaderGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import EvaderScreen from './EvaderScreen'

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
      // Evader state fields the island's projector reads.
      objects: [],
      player: { x: 0, y: 0 },
      coinsCollected: 0,
      bombsHit: 0,
      gameHistory: [],
      needsRedraw: false,
    } as BaseGameState
  }

  update(): void {}

  render(): void {}

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 33,
      gameCompleted: this.state.isGameOver,
      coinsCollected: 4,
      bombsHit: 2,
      longestSurvivalTime: 33,
    } as BaseGameStats
  }

  cleanup(): void {}

  // Touch input path the DirectionPad dock drives (the real EvaderGame
  // tracks held raw keys per source; the stub only needs the calls).
  pressKey(_key: string, _source: 'keyboard' | 'touch'): void {}

  releaseKey(_key: string, _source: 'keyboard' | 'touch'): void {}
}

type WindowWithEvaderGame = Window & {
  evaderGame?: { cleanup: () => void }
}

function mutateState(
  game: StubGame,
  patch: Partial<Pick<StubState, 'coinsCollected' | 'bombsHit'>>
): void {
  const state = (
    game as unknown as {
      state: Record<string, unknown>
    }
  ).state
  Object.assign(state, patch)
  // EvaderGame announces HUD-only mutations through the shared
  // 'state-change' event (the session adapter refreshes on it).
  ;(
    game as unknown as {
      emit: (type: string, data?: unknown) => void
    }
  ).emit('state-change', { state: game.getState() })
}

type StubState = {
  coinsCollected: number
  bombsHit: number
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

async function renderStarted() {
  const view = render(<EvaderScreen signedIn={false} />)
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
  })
  return view
}

describe('EvaderScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.EVADER, {
      duration: 60,
      pausable: true,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initEvaderGameFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      cleanup: cleanupMock,
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the shell board host and publishes the debug handle', async () => {
    const { container } = render(<EvaderScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'game-canvas-container')

    await waitFor(() => {
      expect(initEvaderGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initEvaderGameFrameworkMock).toHaveBeenCalledWith(host)
    expect((window as WindowWithEvaderGame).evaderGame).toBeDefined()
  })

  it('sizes the board for the wide Pixi canvas and keeps no legacy chrome ids', () => {
    const { container } = render(<EvaderScreen signedIn={false} />)

    // boardAspect={8 / 3} + boardMaxPx={800} ride the host's CSS vars.
    const host = container.querySelector('.std-board-host')
    expect(host?.getAttribute('style')).toContain('--std-board-max: 800px')
    expect(host?.getAttribute('style')).toContain(
      '--std-board-aspect: 2.6666666666666665'
    )

    // Retired GameScreen chrome has no shell replacement ids.
    for (const id of [
      'game-status',
      'game-error',
      'game-error-title',
      'game-error-message',
      'dpad',
      'score',
      'time-remaining',
      'coins-collected',
      'bombs-hit',
      'stop-btn',
      'final-coins',
      'final-bombs',
      'play-again-btn',
    ]) {
      expect(container.querySelector(`#${id}`)).toBeNull()
    }
  })

  it('shows the HUD 4 items in order (Score first) plus the timer bar', () => {
    const { container } = render(<EvaderScreen signedIn={false} />)

    const hudLabels = Array.from(
      container.querySelectorAll('.std-hud .std-stat-label')
    ).map(el => el.textContent)
    expect(hudLabels).toEqual(['Score', 'Time', 'Coins', 'Bombs'])
    expect(container.querySelector('#evader-score')?.textContent).toBe('0')
    expect(container.querySelector('#evader-time')?.textContent).toBe('60s')
    expect(container.querySelector('#evader-coins')?.textContent).toBe('0')
    expect(container.querySelector('#evader-bombs')?.textContent).toBe('0')
    // 60s of the 60s duration = a full timer bar.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('projects coin/bomb collisions into the HUD counters', async () => {
    const { container } = await renderStarted()

    mutateState(stubGame, { coinsCollected: 3, bombsHit: 1 })

    await waitFor(() => {
      expect(container.querySelector('#evader-coins')?.textContent).toBe('3')
      expect(container.querySelector('#evader-bombs')?.textContent).toBe('1')
    })
  })

  it('renders the DirectionPad dock with std-dock-touch-only, disabled while idle', () => {
    const { container } = render(<EvaderScreen signedIn={false} />)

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

  it('enables the dock only while running with no sheet and drives pressKey/releaseKey', async () => {
    const pressSpy = vi.spyOn(stubGame, 'pressKey')
    const releaseSpy = vi.spyOn(stubGame, 'releaseKey')
    const { container } = await renderStarted()

    const dock = container.querySelector('.std-dock') as HTMLElement
    const padButtons = within(dock).getAllByRole('button')
    for (const button of padButtons) {
      expect(button).toBeEnabled()
    }

    // Press/hold the up button → game.pressKey('ArrowUp', 'touch').
    const up = within(dock).getByRole('button', { name: 'Up' })
    fireEvent.pointerDown(up)
    expect(pressSpy).toHaveBeenCalledWith('ArrowUp', 'touch')

    // Release → game.releaseKey('ArrowUp', 'touch').
    fireEvent.pointerUp(up)
    expect(releaseSpy).toHaveBeenCalledWith('ArrowUp', 'touch')

    // Opening Pause while a direction is still held disables the pad and
    // releases that hold instead of leaving the input stuck.
    fireEvent.pointerDown(up)
    expect(pressSpy).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(within(dock).getByRole('button', { name: 'Up' })).toBeDisabled()
    expect(releaseSpy).toHaveBeenCalledTimes(2)
    expect(releaseSpy).toHaveBeenLastCalledWith('ArrowUp', 'touch')
  })

  it('shows the Start sheet first: three rules, Start disabled until ready', async () => {
    render(<EvaderScreen signedIn={false} />)

    expect(sheetDialog().open).toBe(true)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Evader' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
  })

  it('Help has exactly the Rules / Scoring / Controls sections', async () => {
    render(<EvaderScreen signedIn={false} />)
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
    expect(details[2].querySelector('summary')).toHaveTextContent('Controls')
  })

  it('Help from the toolbar and the Pause sheet round-trips without losing the run', async () => {
    await renderStarted()

    // The board tool auto-pauses a pausable live run; Back resumes it.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(stubGame.getState().isPaused).toBe(true)
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })

    // Pause-sheet Help returns to Pause, and Resume returns to the board.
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
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Resume' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
  })

  it('Records auto-pauses a live run and returns through Back or backdrop dismissal', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(stubGame.getState().isPaused).toBe(true)
    })
    fireEvent.click(within(sheetDialog()).getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(stubGame.getState().isPaused).toBe(true)
    })
    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
  })

  it('ends through the Pause sheet and opens Results with the three stats', async () => {
    await renderStarted()

    stubGame.addScore(200, 'coin')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))

    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // Ending from Pause with nearly the whole timer left is a manual end,
    // not a timer expiry.
    expect(
      screen.getByRole('heading', { level: 2, name: 'RUN ENDED' })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('200')
    // Terminal stats come from getGameStats (4 coins, 2 bombs → net 2),
    // read as the sheet's stat rows in order.
    const resultsSheet = within(sheetDialog())
    expect(resultsSheet.getByText('Coins')).toBeInTheDocument()
    expect(resultsSheet.getByText('Bombs hit')).toBeInTheDocument()
    expect(resultsSheet.getByText('Net coins')).toBeInTheDocument()
    const values = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(dd => dd.textContent)
    expect(values).toEqual(['4', '2', '2'])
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

  it('shows a retryable init error and recovers', async () => {
    initEvaderGameFrameworkMock.mockRejectedValueOnce(new Error('init failed'))
    render(<EvaderScreen signedIn={false} />)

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
    expect(initEvaderGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a retryable Start error when start throws and recovers', async () => {
    render(<EvaderScreen signedIn={false} />)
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

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = render(<EvaderScreen signedIn={false} />)
    await waitFor(() => {
      expect(initEvaderGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect((window as WindowWithEvaderGame).evaderGame).toBeUndefined()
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
    render(<EvaderScreen signedIn={false} />)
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
    initEvaderGameFrameworkMock.mockResolvedValueOnce(undefined)
    render(<EvaderScreen signedIn={false} />)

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
    expect(initEvaderGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // A thrown start keeps the Start sheet open with the start-error
  // message; Retry (the once-mock consumed) restarts the run.
  it('a thrown start keeps the Start sheet with a start-error Retry', async () => {
    render(<EvaderScreen signedIn={false} />)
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
