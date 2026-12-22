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
  createEvent,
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
  ASTEROID_DRIFT_RULES,
  type AsteroidDriftDirection,
  type AsteroidDriftOutcome,
} from '@cetus/games/asteroid-drift/types'
import { installDialogStubs } from '@/test/dialog-stubs'

const { initAsteroidDriftGameFrameworkMock, recordsClient } = vi.hoisted(
  () => ({
    initAsteroidDriftGameFrameworkMock: vi.fn(),
    recordsClient: {
      getBestScore: vi.fn(),
      getLeaderboard: vi.fn(),
    },
  })
)

vi.mock('@/lib/games/asteroid-drift/initFramework', () => ({
  initAsteroidDriftGameFramework: initAsteroidDriftGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import AsteroidDriftScreen from './AsteroidDriftScreen'

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to
// the island and the session adapter drives it for real. The dock input
// methods are spies: the DirectionPad calls them directly.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  stubStats = {
    outcome: 'collision' as AsteroidDriftOutcome,
    survivalSeconds: 12,
    orbsCollected: 2,
    maxSpeed: 291,
  }

  pressDirection = vi.fn<(direction: AsteroidDriftDirection) => void>()
  releaseDirection = vi.fn<(direction: AsteroidDriftDirection) => void>()

  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Asteroid Drift-projected fields the island's projector reads.
      outcome: 'playing',
      orbsCollected: 0,
      player: {
        x: ASTEROID_DRIFT_RULES.canvasWidth / 2,
        y: ASTEROID_DRIFT_RULES.canvasHeight / 2,
        velocityX: 0,
        velocityY: 0,
        radius: ASTEROID_DRIFT_RULES.playerRadius,
      },
    } as BaseGameState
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

type WindowWithAsteroidDriftGame = Window & {
  asteroidDriftGame?: { cleanup: () => void }
}

type StubPatch = {
  orbsCollected?: number
  velocityX?: number
  velocityY?: number
}

function mutateState(game: StubGame, patch: StubPatch): void {
  const state = (
    game as unknown as {
      state: Record<string, unknown>
    }
  ).state
  if (patch.velocityX !== undefined) {
    ;(state.player as Record<string, unknown>).velocityX = patch.velocityX
  }
  if (patch.velocityY !== undefined) {
    ;(state.player as Record<string, unknown>).velocityY = patch.velocityY
  }
  if (patch.orbsCollected !== undefined) {
    state.orbsCollected = patch.orbsCollected
  }
  // AsteroidDriftGame announces HUD-only mutations through the shared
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

async function renderStarted() {
  render(<AsteroidDriftScreen signedIn={false} />)
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
  })
}

function thrustButton(direction: string): HTMLButtonElement {
  return screen.getByRole('button', { name: `Thrust ${direction}` })
}

describe('AsteroidDriftScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.ASTEROID_DRIFT, {
      duration: ASTEROID_DRIFT_RULES.duration,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initAsteroidDriftGameFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      getGame: () => stubGame,
      getState: () => stubGame.getState(),
      cleanup: cleanupMock,
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    restoreDialogStubs()
  })

  it('mounts the initializer on the shell board host and publishes the debug handle', async () => {
    const { container } = render(<AsteroidDriftScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'asteroid-drift-container')
    // The frozen e2e selectors ride the board slot inside the host; the
    // legacy #asteroid-drift-dpad markup is gone (the dock is the shell's
    // shared DirectionPad now).
    expect(container.querySelector('#asteroid-drift-canvas')).not.toBeNull()
    expect(container.querySelector('#asteroid-drift-status')).not.toBeNull()
    expect(container.querySelector('#asteroid-drift-dpad')).toBeNull()

    await waitFor(() => {
      expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as WindowWithAsteroidDriftGame).asteroidDriftGame
    ).toBeDefined()
  })

  it('sizes the board for the wide Pixi canvas (5/3 aspect, 800px max)', () => {
    const { container } = render(<AsteroidDriftScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host?.getAttribute('style')).toContain('--std-board-max: 800px')
    expect(host?.getAttribute('style')).toContain(
      '--std-board-aspect: 1.6666666666666667'
    )
  })

  it('shows the HUD 4 items in order (Score first) plus the timer bar', () => {
    const { container } = render(<AsteroidDriftScreen signedIn={false} />)

    const hudLabels = Array.from(
      container.querySelectorAll('.std-hud .std-stat-label')
    ).map(el => el.textContent)
    expect(hudLabels).toEqual(['Score', 'Time', 'Orbs', 'Speed'])
    expect(container.querySelector('#asteroid-drift-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#asteroid-drift-time')?.textContent).toBe(
      `${ASTEROID_DRIFT_RULES.duration}s`
    )
    expect(container.querySelector('#asteroid-drift-orbs')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#asteroid-drift-speed')?.textContent).toBe(
      '0'
    )
    // 90s of the 90s duration = a full timer bar.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('projects orbs and ship speed into the HUD', async () => {
    const { container } = render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    mutateState(stubGame, { orbsCollected: 3, velocityX: 90, velocityY: 60 })

    await waitFor(() => {
      expect(container.querySelector('#asteroid-drift-orbs')?.textContent).toBe(
        '3'
      )
      // Same hypot/round as the legacy syncHud: hypot(90, 60) = 108.16…
      expect(
        container.querySelector('#asteroid-drift-speed')?.textContent
      ).toBe('108')
    })
  })

  it('renders the touch-only DirectionPad dock, disabled unless running and unobscured', async () => {
    const { container } = render(<AsteroidDriftScreen signedIn={false} />)

    const dock = container.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    // Touch-only: hidden on fine-pointer viewports.
    expect(dock).toHaveClass('std-dock-touch-only')
    // Idle: everything disabled.
    for (const direction of ['up', 'left', 'down', 'right']) {
      expect(thrustButton(direction)).toBeDisabled()
    }

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    for (const direction of ['up', 'left', 'down', 'right']) {
      expect(thrustButton(direction)).toBeEnabled()
    }

    // Obscured by the Help sheet: disabled again.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(thrustButton('left')).toBeDisabled()
  })

  it('dock holds dispatch pressDirection/releaseDirection on the game', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    const up = thrustButton('up')
    fireEvent.pointerDown(up, { pointerId: 1 })
    expect(stubGame.pressDirection).toHaveBeenCalledWith('up', 'touch')
    expect(stubGame.releaseDirection).not.toHaveBeenCalled()
    fireEvent.pointerUp(up, { pointerId: 1 })
    expect(stubGame.releaseDirection).toHaveBeenCalledWith('up', 'touch')

    // Every direction maps through the same layout the keyboard path uses:
    // each dock button dispatches its own exact direction on press AND on
    // release (strings identical to the keyboard map in initFramework).
    let pointerId = 1
    for (const direction of ['up', 'down', 'left', 'right'] as const) {
      const button = thrustButton(direction)
      fireEvent.pointerDown(button, { pointerId })
      expect(stubGame.pressDirection).toHaveBeenLastCalledWith(
        direction,
        'touch'
      )
      fireEvent.pointerUp(button, { pointerId })
      expect(stubGame.releaseDirection).toHaveBeenLastCalledWith(
        direction,
        'touch'
      )
      pointerId += 1
    }
    // One press + one release per dock button beyond the held 'up' probe.
    expect(stubGame.pressDirection).toHaveBeenCalledTimes(5)
    expect(stubGame.releaseDirection).toHaveBeenCalledTimes(5)
  })

  it('Space activates a focused dock button exactly once — keyup cannot re-fire', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    const up = thrustButton('up')
    up.focus()
    // Firefox can synthesize a Space click on keyup even when the keydown
    // default was prevented — the button's keyup guard must keep the
    // activation at exactly one.
    fireEvent.keyDown(up, { key: ' ' })
    expect(stubGame.pressDirection).toHaveBeenCalledTimes(1)
    expect(stubGame.pressDirection).toHaveBeenCalledWith('up', 'touch')
    fireEvent.keyUp(up, { key: ' ' })
    expect(stubGame.releaseDirection).toHaveBeenCalledTimes(1)
    expect(stubGame.pressDirection).toHaveBeenCalledTimes(1)

    // jsdom does not synthesize Firefox's keyup click, so the guard's
    // preventDefault itself is pinned: a cancelable keyup for Space and
    // Enter must arrive default-prevented on the dock buttons.
    for (const key of [' ', 'Enter']) {
      const up2 = createEvent.keyUp(up, { key, cancelable: true })
      fireEvent(up, up2)
      expect(up2.defaultPrevented).toBe(true)
    }
  })

  it('shows the Start sheet first: three rules, Start disabled until ready', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)

    expect(sheetDialog().open).toBe(true)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Asteroid Drift' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
  })

  it('Help has exactly the Rules / Scoring / Controls sections', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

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

  it('Start-sheet Help and Records round-trip without a run', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    render(<AsteroidDriftScreen signedIn={false} />)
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
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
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
    fireEvent.click(within(sheetDialog()).getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    // Non-mandatory sheets also honor GameSheet's backdrop dismissal.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
  })

  it('live-run Help and Records warn that time keeps running and dismiss back to the board', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    expect(stubGame.getState().isActive).toBe(true)
    fireEvent.click(sheetDialog())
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

    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
  })

  it('shows a retryable init error and recovers', async () => {
    initAsteroidDriftGameFrameworkMock.mockRejectedValueOnce(
      new Error('init failed')
    )
    render(<AsteroidDriftScreen signedIn={false} />)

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
    expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a retryable Start error when start throws and recovers', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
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

  it('the End run tool ends a live run and opens Results', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    stubGame.stubStats.outcome = 'playing'
    fireEvent.click(screen.getByRole('button', { name: 'End run' }))

    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'DRIFT ENDED' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
  })

  it('opens Results with SHIP LOST and the three stats (incl. Top speed) on collision', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    stubGame.addScore(150, 'survival')
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'SHIP LOST' })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('150')
    const values = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(dd => dd.textContent)
    expect(values).toEqual(['12s', '2', '291'])
  })

  it('renders DRIFT COMPLETE and DRIFT ENDED from survived/expired outcomes', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    stubGame.stubStats = {
      outcome: 'survived',
      survivalSeconds: ASTEROID_DRIFT_RULES.duration,
      orbsCollected: 5,
      maxSpeed: 300,
    }
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(
        within(sheetDialog()).getByRole('heading', {
          name: 'DRIFT COMPLETE',
        })
      ).toBeInTheDocument()
    })
    expect(
      Array.from(sheetDialog().querySelectorAll('.std-rows dd')).map(
        dd => dd.textContent
      )
    ).toEqual([`${ASTEROID_DRIFT_RULES.duration}s`, '5', '300'])

    stubGame.stubStats = {
      outcome: 'expired',
      survivalSeconds: 3,
      orbsCollected: 0,
      maxSpeed: 40,
    }
    await stubGame.start()
    await stubGame.end()

    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: 'DRIFT ENDED' })
      ).toBeInTheDocument()
    })
  })

  it('Play again returns to the Start sheet without auto-starting', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    await stubGame.end()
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
    const { unmount } = render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithAsteroidDriftGame).asteroidDriftGame
    ).toBeUndefined()
    // Session adapter (six events) and the shared forwarder's end listener
    // are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('state-change')).toBe(0)
  })

  // I1: the nonpausable screens' only restart path — the title-row
  // Restart tool (the shell's R25 keyboard contract), live-only, wired to
  // the reset lifecycle (discards the attempt, no score submission).
  it('Restart tool: live-only, absent on Results, click restarts the run', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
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

  // The mocked initializer fails at mount — the Start sheet surfaces
  // the fatal error with a Retry that re-runs initialization.
  it('surfaces a fatal init error on the Start sheet; Retry re-runs initialization', async () => {
    initAsteroidDriftGameFrameworkMock.mockResolvedValueOnce(undefined)
    render(<AsteroidDriftScreen signedIn={false} />)

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not load the game.'
      )
    })
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(
      within(sheetDialog()).getByRole('button', { name: 'Start' })
    ).toBeDisabled()

    // The queued failure is consumed: Retry resolves the normal handle.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(initAsteroidDriftGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // A thrown start keeps the Start sheet open with the start-error
  // message; Retry (the once-mock consumed) restarts the run.
  it('a thrown start keeps the Start sheet with a start-error Retry', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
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

  // Idle sheets never carry the time warning — the note is rendered
  // only while a run is live.
  it('Help and Records from the Start sheet show no time-keeps-running note', async () => {
    render(<AsteroidDriftScreen signedIn={false} />)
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

  // A game-driven pause (this screen renders no Pause tool of its own)
  // still opens the shell's shared Pause sheet; dismissing it resumes.
  it('a game-driven pause opens the shell Pause sheet; dismissing resumes', async () => {
    const pausableGame = new StubGame(GameID.ASTEROID_DRIFT, {
      duration: ASTEROID_DRIFT_RULES.duration,
      pausable: true,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    initAsteroidDriftGameFrameworkMock.mockResolvedValue({
      game: pausableGame,
      renderer: {},
      getGame: () => pausableGame,
      getState: () => pausableGame.getState(),
      cleanup: cleanupMock,
    })
    render(<AsteroidDriftScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()

    pausableGame.pause()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(sheetDialog().open).toBe(true)
    })
    expect(pausableGame.getState().isPaused).toBe(true)

    fireEvent(sheetDialog(), new Event('cancel', { cancelable: true }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(pausableGame.getState().isPaused).toBe(false)
    })
    expect(pausableGame.getState().isActive).toBe(true)

    pausableGame.destroy()
  })
})
