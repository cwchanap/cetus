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
import { SignalSwitchGame } from '@cetus/games/signal-switch/SignalSwitchGame'
import {
  SIGNAL_SWITCH_RULES,
  SIGNAL_SWITCH_SIGNAL_ORDER,
  createSignalSwitchConfig,
  type SignalSwitchSignal,
} from '@cetus/games/signal-switch/types'
import { installDialogStubs } from '@/test/dialog-stubs'
import { isGameKeyBlocked } from '@/lib/keyboard'

const { initSignalSwitchGameFrameworkMock, recordsClient } = vi.hoisted(() => ({
  initSignalSwitchGameFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
}))

vi.mock('@/lib/games/signal-switch/initFramework', () => ({
  initSignalSwitchGameFramework: initSignalSwitchGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import SignalSwitchScreen from './SignalSwitchScreen'

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to
// the island and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  stubStats = {
    outcome: 'systems-failed',
    safePasses: 2,
    crashes: 3,
    maxCombo: 2,
    integrityRemaining: 0,
  }

  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Signal Switch-projected fields the island's projector reads.
      outcome: 'playing',
      activeLaneCount: 2,
      gateSignals: ['cyan', 'cyan', 'cyan', 'cyan'],
      drones: [],
      integrity: 3,
      safePasses: 0,
      crashes: 0,
      combo: 0,
      maxCombo: 0,
      droneSpeed: 140,
      spawnInterval: 3.2,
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

  // Dock input path: the gate buttons call game.cycleGate directly — this
  // stub mirrors SignalSwitchGame.cycleGate's real contract: the shared
  // gateSignals array is mutated IN PLACE (cyan → magenta → amber) and a
  // state-change is emitted, so tests exercise the projector's content
  // compare against genuine in-place mutation.
  cycleGate(laneIndex: number): boolean {
    const gateSignals = (
      this.state as unknown as { gateSignals: SignalSwitchSignal[] }
    ).gateSignals
    const current = SIGNAL_SWITCH_SIGNAL_ORDER.indexOf(gateSignals[laneIndex])
    gateSignals[laneIndex] =
      SIGNAL_SWITCH_SIGNAL_ORDER[
        (current + 1) % SIGNAL_SWITCH_SIGNAL_ORDER.length
      ]
    this.emit('state-change', { state: this.getState() })
    return true
  }
}

type WindowWithSignalSwitchGame = Window & {
  signalSwitchGame?: { cleanup: () => void }
}

type StubPatch = {
  integrity?: number
  combo?: number
  activeLaneCount?: number
  gateSignals?: SignalSwitchSignal[]
}

function mutateState(game: StubGame, patch: StubPatch): void {
  const state = (
    game as unknown as {
      state: Record<string, unknown>
    }
  ).state
  Object.assign(state, patch)
  // SignalSwitchGame announces HUD-only mutations through the shared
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

function dockButtons(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      '.std-dock [data-signal-lane]'
    )
  )
}

async function renderStarted() {
  const view = render(<SignalSwitchScreen signedIn={false} />)
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
  })
  return view
}

// Mirrors initFramework's KEY_TO_LANE.
const KEY_TO_LANE: Record<string, number> = { '1': 0, '2': 1, '3': 2, '4': 3 }

describe('SignalSwitchScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  // Mirrors initFramework's document keydown routing (real isGameKeyBlocked
  // guard + KEY_TO_LANE): the mocked initializer installs it on mount so
  // tests exercise the true passthrough path from the real dock buttons.
  const documentKeyHandler: EventListener = event => {
    const keyboardEvent = event as KeyboardEvent
    if (
      keyboardEvent.repeat ||
      keyboardEvent.ctrlKey ||
      keyboardEvent.metaKey ||
      keyboardEvent.altKey ||
      isGameKeyBlocked(keyboardEvent)
    ) {
      return
    }
    const laneIndex = KEY_TO_LANE[keyboardEvent.key]
    if (laneIndex === undefined || !stubGame) {
      return
    }
    if (stubGame.cycleGate(laneIndex)) {
      keyboardEvent.preventDefault()
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.SIGNAL_SWITCH, {
      duration: SIGNAL_SWITCH_RULES.duration,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initSignalSwitchGameFrameworkMock.mockImplementation(async () => {
      document.addEventListener('keydown', documentKeyHandler)
      return {
        game: stubGame,
        renderer: {},
        getGame: () => stubGame,
        getState: () => stubGame.getState(),
        cleanup: cleanupMock,
      }
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    document.removeEventListener('keydown', documentKeyHandler)
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the shell board host and publishes the debug handle', async () => {
    const { container } = render(<SignalSwitchScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'signal-switch-container')
    // The frozen e2e selectors ride the board slot inside the host.
    expect(container.querySelector('#signal-switch-canvas')).not.toBeNull()
    expect(container.querySelector('#signal-switch-status')).not.toBeNull()

    await waitFor(() => {
      expect(initSignalSwitchGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initSignalSwitchGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as WindowWithSignalSwitchGame).signalSwitchGame
    ).toBeDefined()
  })

  it('sizes the board for the wide Pixi canvas (20/9 aspect, 800px max)', () => {
    const { container } = render(<SignalSwitchScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host?.getAttribute('style')).toContain('--std-board-max: 800px')
    expect(host?.getAttribute('style')).toContain(
      '--std-board-aspect: 2.2222222222222223'
    )
  })

  it('shows the HUD 4 items in order (Score first) plus the timer bar', () => {
    const { container } = render(<SignalSwitchScreen signedIn={false} />)

    const hudLabels = Array.from(
      container.querySelectorAll('.std-hud .std-stat-label')
    ).map(el => el.textContent)
    expect(hudLabels).toEqual(['Score', 'Time', 'Integrity', 'Combo'])
    expect(container.querySelector('#signal-switch-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#signal-switch-time')?.textContent).toBe(
      `${SIGNAL_SWITCH_RULES.duration}s`
    )
    expect(
      container.querySelector('#signal-switch-integrity')?.textContent
    ).toBe(
      `${SIGNAL_SWITCH_RULES.startingIntegrity}/${SIGNAL_SWITCH_RULES.startingIntegrity}`
    )
    expect(container.querySelector('#signal-switch-combo')?.textContent).toBe(
      '×0'
    )
    // 90s of the 90s duration = a full timer bar.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('projects integrity, combo, and lane unlocks into the HUD and dock state', async () => {
    const { container } = await renderStarted()

    mutateState(stubGame, { integrity: 2, combo: 3, activeLaneCount: 3 })

    await waitFor(() => {
      expect(
        container.querySelector('#signal-switch-integrity')?.textContent
      ).toBe(
        `${SIGNAL_SWITCH_RULES.startingIntegrity - 1}/${SIGNAL_SWITCH_RULES.startingIntegrity}`
      )
      expect(container.querySelector('#signal-switch-combo')?.textContent).toBe(
        '×3'
      )
    })
    const buttons = dockButtons(container)
    expect(buttons[2]).toBeEnabled()
    expect(buttons[3]).toBeDisabled()
  })

  it('renders the always-visible 4-gate dock with hintLast order (dock before hint)', () => {
    const { container } = render(<SignalSwitchScreen signedIn={false} />)

    const dock = container.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    // Always visible: no touch-only modifier.
    expect(dock).not.toHaveClass('std-dock-touch-only')
    const buttons = dockButtons(container)
    expect(buttons.map(button => button.textContent)).toEqual([
      expect.stringContaining('Lane 1'),
      expect.stringContaining('Lane 2'),
      expect.stringContaining('Lane 3'),
      expect.stringContaining('Lane 4'),
    ])
    // The gate's current signal is visible, not only encoded in the
    // aria-label: static idle gates all start Cyan Circle.
    for (const button of buttons) {
      expect(button).toHaveTextContent('●')
      expect(button).toHaveTextContent('Cyan')
    }

    // hintLast: the desktop hint row renders AFTER the dock row.
    const rows = Array.from(
      container.querySelector('.std-stage')?.children ?? []
    ).map(el => el.className)
    expect(rows.indexOf('std-dock')).toBeGreaterThan(
      rows.indexOf('std-board-host')
    )
    expect(rows.indexOf('std-hint')).toBeGreaterThan(rows.indexOf('std-dock'))
  })

  it('dock gates are disabled while idle or locked and every unlocked lane calls cycleGate', async () => {
    const cycleGate = vi.spyOn(stubGame, 'cycleGate')
    const { container } = render(<SignalSwitchScreen signedIn={false} />)

    // Idle: everything disabled (locked lanes never unlock while idle).
    for (const button of dockButtons(container)) {
      expect(button).toBeDisabled()
    }

    await renderStarted()
    // Running, 2 lanes online: Lane 1/2 enabled, Lane 3/4 still locked.
    const buttons = dockButtons(container)
    expect(buttons[0]).toBeEnabled()
    expect(buttons[1]).toBeEnabled()
    expect(buttons[2]).toBeDisabled()
    expect(buttons[3]).toBeDisabled()

    // Exercise EVERY enabled lane button → its index, including lanes as
    // they unlock, so an off-by-one on any button fails.
    fireEvent.click(buttons[0])
    fireEvent.click(buttons[1])
    mutateState(stubGame, { activeLaneCount: 3 })
    await waitFor(() => {
      expect(dockButtons(container)[2]).toBeEnabled()
    })
    fireEvent.click(dockButtons(container)[2])
    mutateState(stubGame, { activeLaneCount: 4 })
    await waitFor(() => {
      expect(dockButtons(container)[3]).toBeEnabled()
    })
    fireEvent.click(dockButtons(container)[3])

    expect(cycleGate.mock.calls.map(([lane]) => lane)).toEqual([0, 1, 2, 3])
  })

  it('gate buttons expose the current signal color and shape in their accessible names', async () => {
    // The REAL portable game, handed to the island through the mocked
    // initializer exactly like production (no renderer needed: render()
    // is a no-op).
    const realGame = new SignalSwitchGame(
      {
        ...createSignalSwitchConfig({ rng: () => 0 }),
        submitScore: vi.fn(async () => ({ success: true })),
      },
      {}
    )
    initSignalSwitchGameFrameworkMock.mockImplementation(async () => {
      document.addEventListener('keydown', documentKeyHandler)
      return {
        game: realGame,
        renderer: {},
        getGame: () => realGame,
        getState: () => realGame.getState(),
        cleanup: cleanupMock,
      }
    })

    const { container } = render(<SignalSwitchScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    // Freeze the clock BEFORE the run starts so the real GameTimer's 1s
    // setInterval becomes a faked, never-advanced timer: the run is then
    // genuinely RUNNING (isActive, NOT paused — the real game is
    // nonpausable) yet only cycleGate's own state-change can refresh the
    // projection.
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      expect(sheetDialog().open).toBe(false)
      expect(realGame.getState().isActive).toBe(true)
      expect(realGame.getState().isPaused).toBe(false)

      const buttons = dockButtons(container)
      // Idle gates start cyan; the lane number, glyph and color name are
      // all visible (the aria-label alone must not carry that burden).
      expect(buttons[0]).toHaveAccessibleName('Lane 1 gate, Cyan Circle')
      expect(buttons[0]).toHaveTextContent('Lane 1')
      expect(buttons[0]).toHaveTextContent('●')
      expect(buttons[0]).toHaveTextContent('Cyan')

      // The game's REAL cycleGate mutates lane 0's slot in the SHARED
      // gateSignals array in place and emits state-change — no stub in
      // between. TWO cycles prove the cache holds a copy: a cache holding
      // the game's array by reference would mutate both sides of its
      // content compare and freeze the name after the first cycle.
      const cycleGate = vi.spyOn(realGame, 'cycleGate')
      // act-wrapped: the real method's synchronous state-change notifies
      // the session store, so the React update must flush inside act.
      act(() => {
        expect(realGame.cycleGate(0)).toBe(true)
      })
      expect(cycleGate).toHaveBeenCalledWith(0)
      expect(buttons[0]).toHaveAccessibleName('Lane 1 gate, Magenta Triangle')
      expect(buttons[0]).toHaveTextContent('▲')
      expect(buttons[0]).toHaveTextContent('Magenta')
      act(() => {
        expect(realGame.cycleGate(0)).toBe(true)
      })
      expect(buttons[0]).toHaveAccessibleName('Lane 1 gate, Amber Diamond')
      expect(buttons[0]).toHaveTextContent('◆')
      expect(buttons[0]).toHaveTextContent('Amber')
    } finally {
      // Kills the faked timer interval before real timers return.
      realGame.destroy()
      vi.useRealTimers()
    }
  })

  it('click-focused dock buttons pass lane keys through to the game; open dialogs still block', async () => {
    const cycleGate = vi.spyOn(stubGame, 'cycleGate')
    const { container } = await renderStarted()
    mutateState(stubGame, { activeLaneCount: 4 })
    await waitFor(() => {
      expect(dockButtons(container).every(button => button.disabled)).toBe(
        false
      )
    })

    // After a click the button keeps focus (jsdom does not move focus on
    // click, so focus it explicitly like a real browser would). The lane
    // key must bubble from the REAL dock button (target === button) to the
    // document handler — the DirectionPad passthrough marker keeps the
    // focused button from swallowing it — and reach the game: exactly one
    // cycleGate per lane.
    const buttons = dockButtons(container)
    for (const [index, button] of buttons.entries()) {
      fireEvent.click(button)
      // Clear AFTER the click: the click's own onClick already hit the
      // game; only the keyboard route counts below.
      cycleGate.mockClear()
      button.focus()
      expect(document.activeElement).toBe(button)
      fireEvent.keyDown(button, { key: String(index + 1) })
      expect(cycleGate).toHaveBeenCalledTimes(1)
      expect(cycleGate).toHaveBeenLastCalledWith(index)
    }

    // Modal blocking still holds — ANY open dialog blocks, even a key
    // dispatched from the passthrough dock: the key never reaches the game.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    cycleGate.mockClear()
    const blocked = new KeyboardEvent('keydown', {
      key: '1',
      bubbles: true,
      cancelable: true,
    })
    buttons[0].dispatchEvent(blocked)
    expect(cycleGate).not.toHaveBeenCalled()
    expect(isGameKeyBlocked(blocked)).toBe(true)
  })

  it('Space activates a focused dock button exactly once — keyup cannot re-fire', async () => {
    const cycleGate = vi.spyOn(stubGame, 'cycleGate')
    const { container } = await renderStarted()
    const button = dockButtons(container)[0]

    button.focus()
    // Firefox can synthesize a Space click on keyup even when the keydown
    // default was prevented — the button's keyup guard must keep the
    // activation at exactly one.
    fireEvent.keyDown(button, { key: ' ' })
    expect(cycleGate).toHaveBeenCalledTimes(1)
    fireEvent.keyUp(button, { key: ' ' })
    expect(cycleGate).toHaveBeenCalledTimes(1)

    // jsdom does not synthesize Firefox's keyup click, so the guard's
    // preventDefault itself is pinned: a cancelable keyup for Space and
    // Enter must arrive default-prevented on the dock buttons.
    for (const key of [' ', 'Enter']) {
      const up = createEvent.keyUp(button, { key, cancelable: true })
      fireEvent(button, up)
      expect(up.defaultPrevented).toBe(true)
    }
  })

  it('disables the dock while a sheet is open over the live run', async () => {
    const { container } = await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })

    for (const button of dockButtons(container)) {
      expect(button).toBeDisabled()
    }
  })

  it('shows the Start sheet first: three rules, Start disabled until ready', async () => {
    render(<SignalSwitchScreen signedIn={false} />)

    expect(sheetDialog().open).toBe(true)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Signal Switch' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
  })

  it('Help has exactly the Rules / Scoring / Controls sections', async () => {
    render(<SignalSwitchScreen signedIn={false} />)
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
    render(<SignalSwitchScreen signedIn={false} />)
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
    render(<SignalSwitchScreen signedIn={false} />)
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
    initSignalSwitchGameFrameworkMock.mockRejectedValueOnce(
      new Error('init failed')
    )
    render(<SignalSwitchScreen signedIn={false} />)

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
    expect(initSignalSwitchGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a retryable Start error when start throws and recovers', async () => {
    render(<SignalSwitchScreen signedIn={false} />)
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
    render(<SignalSwitchScreen signedIn={false} />)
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
      within(sheetDialog()).getByRole('heading', { name: 'SHIFT ENDED' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
  })

  it('opens Results with SIGNAL LOST and the three stats on systems failure', async () => {
    await renderStarted()

    stubGame.addScore(260, 'safe-pass')
    mutateState(stubGame, { activeLaneCount: 3 })
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'SIGNAL LOST' })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('260')
    const values = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(dd => dd.textContent)
    expect(values).toEqual(['2', '2', '3'])
  })

  it('opens Results with SHIFT COMPLETE from a survived outcome', async () => {
    await renderStarted()

    stubGame.stubStats = {
      outcome: 'survived',
      safePasses: 12,
      crashes: 0,
      maxCombo: 5,
      integrityRemaining: 3,
    }
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'SHIFT COMPLETE' })
    ).toBeInTheDocument()
  })

  it('Play again returns to the Start sheet without auto-starting', async () => {
    await renderStarted()

    stubGame.addScore(200, 'safe-pass')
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
    const { unmount } = render(<SignalSwitchScreen signedIn={false} />)
    await waitFor(() => {
      expect(initSignalSwitchGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithSignalSwitchGame).signalSwitchGame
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
    render(<SignalSwitchScreen signedIn={false} />)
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
    const dock = dockButtons(container)[0]
    const cycleGate = vi.spyOn(stubGame, 'cycleGate')

    expect(dock).toBeEnabled()
    fireEvent.keyDown(dock, { key: 'Enter', repeat: true })
    fireEvent.keyDown(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'Enter' })
    // The early returns kept the board untouched: still live, sheet closed.
    expect(sheetDialog().open).toBe(false)
    expect(cycleGate).not.toHaveBeenCalled()
  })
})
