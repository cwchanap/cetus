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
import type {
  GravityFlipOutcome,
  GravityFlipState,
} from '@cetus/games/gravity-flip/types'
import { installDialogStubs } from '@/test/dialog-stubs'

const {
  initGravityFlipGameFrameworkMock,
  recordsClient,
  captureBestBaselineMock,
} = vi.hoisted(() => ({
  initGravityFlipGameFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
  captureBestBaselineMock: vi.fn(),
}))

vi.mock('@/lib/games/gravity-flip/initFramework', () => ({
  initGravityFlipGameFramework: initGravityFlipGameFrameworkMock,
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

import GravityFlipScreen from './GravityFlipScreen'

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to
// the island and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  stubStats: {
    outcome: GravityFlipOutcome
    distance: number
    starsCollected: number
    flips: number
  } = {
    outcome: 'collision',
    distance: 1234,
    starsCollected: 2,
    flips: 5,
  }

  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Gravity-Flip-projected fields the island's projector reads.
      outcome: 'playing',
      gravity: 'down',
      distance: 0,
      starsCollected: 0,
      flips: 0,
      worldSpeed: 220,
    } as BaseGameState
  }

  // The dock calls this directly; count flips without the physics loop.
  flipCallCount = 0

  flipGravity(): boolean {
    this.flipCallCount += 1
    return true
  }

  update(): void {}

  render(): void {}

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 33,
      gameCompleted: this.state.isGameOver,
      ...this.stubStats,
    } as BaseGameStats
  }

  cleanup(): void {}
}

type StubPatch = {
  gravity?: GravityFlipState['gravity']
  distance?: number
  starsCollected?: number
  flips?: number
}

function mutateState(game: StubGame, patch: StubPatch): void {
  const state = (
    game as unknown as {
      state: Record<string, unknown>
    }
  ).state
  Object.assign(state, patch)
  // GravityFlipGame announces HUD-only mutations through the shared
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

function dockButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('.std-dock button')
  if (!button) {
    throw new Error('dock flip button missing')
  }
  return button
}

async function renderReady(signedIn = false) {
  const view = render(<GravityFlipScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initGravityFlipGameFrameworkMock).toHaveBeenCalledTimes(1)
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

describe('GravityFlipScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    captureBestBaselineMock.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.GRAVITY_FLIP, {
      duration: 60,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initGravityFlipGameFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      getGame: () => stubGame,
      cleanup: cleanupMock,
      getState: () => stubGame.getState(),
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the shell board host and publishes the debug handle', async () => {
    const { container } = render(<GravityFlipScreen signedIn={false} />)

    // The shell host keeps the ref; the frozen e2e ids ride the board slot.
    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'gravity-flip-container')
    expect(container.querySelector('#gravity-flip-canvas')).not.toBeNull()
    expect(container.querySelector('#gravity-flip-status')).not.toBeNull()

    await waitFor(() => {
      expect(initGravityFlipGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initGravityFlipGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as Window & { gravityFlipGame?: unknown }).gravityFlipGame
    ).toBeDefined()
  })

  it('sizes the wide board with boardAspect 5/2 and an 800px cap', () => {
    const { container } = render(<GravityFlipScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host') as HTMLElement
    // boardAspect={5 / 2} + boardMaxPx={800} ride the host's CSS vars.
    expect(host.style.getPropertyValue('--std-board-aspect')).toBe('2.5')
    expect(host.style.getPropertyValue('--std-board-max')).toBe('800px')
  })

  it('renders the 4-stat HUD in order (Score, Time, Stars, Distance)', async () => {
    const { container } = await renderStarted()

    const labels = Array.from(
      container.querySelectorAll('.std-stat-label')
    ).map(el => el.textContent)
    expect(labels).toEqual(['Score', 'Time', 'Stars', 'Distance'])
    expect(container.querySelector('#gravity-flip-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#gravity-flip-time')?.textContent).toBe(
      '60s'
    )
    expect(container.querySelector('#gravity-flip-stars')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#gravity-flip-distance')?.textContent).toBe(
      '0'
    )

    // 60s timer bar at full.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )

    // Projected HUD fields follow the live state.
    mutateState(stubGame, {
      distance: 1234.6,
      starsCollected: 2,
      flips: 5,
    })
    await waitFor(() => {
      expect(
        container.querySelector('#gravity-flip-distance')?.textContent
      ).toBe('1234')
      expect(container.querySelector('#gravity-flip-stars')?.textContent).toBe(
        '2'
      )
    })
  })

  it('renders the always-visible Flip dock with hintLast order and the passthrough marker', async () => {
    const { container } = await renderStarted()

    const dock = container.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    // Always visible: no touch-only modifier.
    expect(dock).not.toHaveClass('std-dock-touch-only')
    const flip = dockButton(container)
    expect(flip).toBeEnabled()
    expect(flip.textContent).toBe('Flip gravity')
    expect(flip).toHaveAttribute('data-game-key-passthrough', '')

    // The accessible name carries the current gravity state.
    expect(flip).toHaveAttribute(
      'aria-label',
      'Flip gravity (pulling to the floor)'
    )
    mutateState(stubGame, { gravity: 'up' })
    await waitFor(() => {
      expect(flip).toHaveAttribute(
        'aria-label',
        'Flip gravity (pulling to the ceiling)'
      )
    })

    // hintLast: the desktop hint row renders AFTER the dock row.
    const rows = Array.from(
      container.querySelector('.std-stage')?.children ?? []
    ).map(el => el.className)
    expect(rows.indexOf('std-dock')).toBeGreaterThan(
      rows.indexOf('std-board-host')
    )
    expect(rows.indexOf('std-hint')).toBeGreaterThan(rows.indexOf('std-dock'))
  })

  it('dock Flip clicks call flipGravity and are disabled while idle or under a sheet', async () => {
    const flipGravity = vi.spyOn(stubGame, 'flipGravity')
    const { container } = await renderReady()

    // Idle: disabled.
    expect(dockButton(container)).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(dockButton(container)).toBeEnabled()

    fireEvent.click(dockButton(container))
    expect(flipGravity).toHaveBeenCalledTimes(1)

    // A sheet over the live run locks the dock again.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(dockButton(container)).toBeDisabled()
  })

  it('Space and Enter each activate a focused dock Flip exactly once — repeat and keyup cannot re-fire', async () => {
    const flipGravity = vi.spyOn(stubGame, 'flipGravity')
    const { container } = await renderStarted()
    const button = dockButton(container)

    button.focus()
    for (const key of [' ', 'Enter']) {
      // Firefox can synthesize a click on keyup even when the keydown
      // default was prevented — the button activates exactly once on
      // keydown, never on repeat or keyup, and cancelable keyups must
      // arrive default-prevented.
      fireEvent.keyDown(button, { key })
      expect(flipGravity).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(button, { key, repeat: true })
      expect(flipGravity).toHaveBeenCalledTimes(1)

      const up = fireEvent.keyUp(button, { key, cancelable: true })
      expect(up).toBe(false)
      expect(flipGravity).toHaveBeenCalledTimes(1)

      flipGravity.mockClear()
    }
  })

  it('unrelated keys never activate the dock Flip', async () => {
    const flipGravity = vi.spyOn(stubGame, 'flipGravity')
    const { container } = await renderStarted()
    const button = dockButton(container)

    fireEvent.keyDown(button, { key: 'ArrowLeft' })
    fireEvent.keyUp(button, { key: 'ArrowLeft' })

    expect(flipGravity).not.toHaveBeenCalled()
  })

  it('the End run tool ends a live run and opens Results', async () => {
    await renderReady()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // A manual stop reaches Results with outcome 'playing' (no collision).
    stubGame.stubStats.outcome = 'playing'
    fireEvent.click(screen.getByRole('button', { name: 'End run' }))

    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Run ended' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
  })

  it('opens the Results sheet with Distance, Stars, and Flips', async () => {
    await renderStarted()

    stubGame.addScore(900, 'distance')
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // The outcome is the dialog heading (GameSheet owns it).
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Gravity lost' })
    ).toBeInTheDocument()
    const results = within(sheetDialog())
    expect(results.getByText('Distance')).toBeInTheDocument()
    expect(results.getByText('1234')).toBeInTheDocument()
    expect(results.getByText('Stars')).toBeInTheDocument()
    expect(results.getByText('2')).toBeInTheDocument()
    expect(results.getByText('Flips')).toBeInTheDocument()
    expect(results.getByText('5')).toBeInTheDocument()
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
      gameId: GameID.GRAVITY_FLIP,
      gameName: 'Gravity Flip',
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
      gameId: GameID.GRAVITY_FLIP,
      gameName: 'Gravity Flip',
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
    initGravityFlipGameFrameworkMock.mockRejectedValueOnce(
      new Error('init failed')
    )
    render(<GravityFlipScreen signedIn={false} />)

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
    expect(initGravityFlipGameFrameworkMock).toHaveBeenCalledTimes(2)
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

  it('has no legacy flip button id', () => {
    const { container } = render(<GravityFlipScreen signedIn={false} />)

    // The bespoke initializer-wired flip button is gone; the Start sheet's
    // #start-btn is the shell's own control and stays.
    expect(container.querySelector('#flip-btn')).toBeNull()
    expect(container.querySelector('#reset-btn')).toBeNull()
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = await renderReady()

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as Window & { gravityFlipGame?: unknown }).gravityFlipGame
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
    render(<GravityFlipScreen signedIn={false} />)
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
    const dock = dockButton(container)
    const flipGravity = vi.spyOn(stubGame, 'flipGravity')

    expect(dock).toBeEnabled()
    fireEvent.keyDown(dock, { key: 'Enter', repeat: true })
    fireEvent.keyDown(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'Enter' })
    // The early returns kept the board untouched: still live, sheet closed.
    expect(sheetDialog().open).toBe(false)
    expect(flipGravity).not.toHaveBeenCalled()
  })

  // The mocked initializer fails at mount — the Start sheet surfaces
  // the fatal error with a Retry that re-runs initialization.
  it('surfaces a fatal init error on the Start sheet; Retry re-runs initialization', async () => {
    initGravityFlipGameFrameworkMock.mockResolvedValueOnce(undefined)
    render(<GravityFlipScreen signedIn={false} />)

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
    expect(initGravityFlipGameFrameworkMock).toHaveBeenCalledTimes(2)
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
