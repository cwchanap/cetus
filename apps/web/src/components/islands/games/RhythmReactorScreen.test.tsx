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
  RHYTHM_REACTOR_RULES,
  type RhythmReactorJudgment,
} from '@cetus/games/rhythm-reactor/types'
import { installDialogStubs } from '@/test/dialog-stubs'
import { isGameKeyBlocked } from '@/lib/keyboard'

const { initRhythmReactorGameFrameworkMock, recordsClient } = vi.hoisted(
  () => ({
    initRhythmReactorGameFrameworkMock: vi.fn(),
    recordsClient: {
      getBestScore: vi.fn(),
      getLeaderboard: vi.fn(),
    },
  })
)

vi.mock('@/lib/games/rhythm-reactor/initFramework', () => ({
  initRhythmReactorGameFramework: initRhythmReactorGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import RhythmReactorScreen from './RhythmReactorScreen'

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to
// the island and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  stubStats = {
    hits: 7,
    misses: 3,
    strayPresses: 2,
    perfectHits: 4,
    goodHits: 3,
    maxCombo: 5,
    accuracy: 83.333,
    finalStability: 74,
  }

  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Rhythm Reactor-projected fields the island's projector reads.
      elapsedSeconds: 0,
      perfectHits: 0,
      goodHits: 0,
      misses: 0,
      strayPresses: 0,
      combo: 0,
      maxCombo: 0,
      stability: RHYTHM_REACTOR_RULES.initialStability,
      lastJudgment: null,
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

  // Dock input path: the lane buttons call game.hitLane directly.
  hitLane(_laneIndex: number): {
    accepted: boolean
    judgment: 'perfect' | 'good' | 'miss' | null
    points: number
  } {
    return { accepted: true, judgment: 'perfect', points: 100 }
  }
}

type WindowWithRhythmReactorGame = Window & {
  rhythmReactorGame?: { cleanup: () => void }
}

type StubPatch = {
  combo?: number
  stability?: number
  lastJudgment?: RhythmReactorJudgment | null
}

function mutateState(game: StubGame, patch: StubPatch): void {
  const state = (
    game as unknown as {
      state: Record<string, unknown>
    }
  ).state
  Object.assign(state, patch)
  // RhythmReactorGame announces HUD-only mutations through the shared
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
      '.std-dock [data-rhythm-lane]'
    )
  )
}

async function renderStarted() {
  const view = render(<RhythmReactorScreen signedIn={false} />)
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
const KEY_TO_LANE: Record<string, number> = { d: 0, f: 1, j: 2, k: 3 }

describe('RhythmReactorScreen', () => {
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
    const laneIndex = KEY_TO_LANE[keyboardEvent.key.toLowerCase()]
    if (laneIndex === undefined || !stubGame) {
      return
    }
    if (stubGame.hitLane(laneIndex).accepted) {
      keyboardEvent.preventDefault()
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.RHYTHM_REACTOR, {
      duration: RHYTHM_REACTOR_RULES.duration,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initRhythmReactorGameFrameworkMock.mockImplementation(async () => {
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
    const { container } = render(<RhythmReactorScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'rhythm-reactor-container')
    // The frozen e2e selectors ride the board slot inside the host.
    expect(container.querySelector('#rhythm-reactor-canvas')).not.toBeNull()
    expect(container.querySelector('#rhythm-reactor-status')).not.toBeNull()

    await waitFor(() => {
      expect(initRhythmReactorGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initRhythmReactorGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as WindowWithRhythmReactorGame).rhythmReactorGame
    ).toBeDefined()
  })

  it('sizes the board for the wide Pixi canvas (40/21 aspect, 800px max)', () => {
    const { container } = render(<RhythmReactorScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host?.getAttribute('style')).toContain('--std-board-max: 800px')
    expect(host?.getAttribute('style')).toContain(
      '--std-board-aspect: 1.9047619047619047'
    )
  })

  it('shows the HUD 4 items in order (Score first) plus the timer bar', () => {
    const { container } = render(<RhythmReactorScreen signedIn={false} />)

    const hudLabels = Array.from(
      container.querySelectorAll('.std-hud .std-stat-label')
    ).map(el => el.textContent)
    expect(hudLabels).toEqual(['Score', 'Time', 'Combo', 'Stability'])
    expect(container.querySelector('#rhythm-reactor-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#rhythm-reactor-time')?.textContent).toBe(
      `${RHYTHM_REACTOR_RULES.duration}s`
    )
    expect(container.querySelector('#rhythm-reactor-combo')?.textContent).toBe(
      '×0'
    )
    expect(
      container.querySelector('#rhythm-reactor-stability')?.textContent
    ).toBe(String(RHYTHM_REACTOR_RULES.initialStability))
    // 60s of the 60s duration = a full timer bar.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('projects combo and stability into the HUD', async () => {
    const { container } = await renderStarted()

    mutateState(stubGame, { combo: 5, stability: 64 })

    await waitFor(() => {
      expect(
        container.querySelector('#rhythm-reactor-combo')?.textContent
      ).toBe('×5')
      expect(
        container.querySelector('#rhythm-reactor-stability')?.textContent
      ).toBe('64')
    })
  })

  it('shows the latest judgment by the lane dock while keeping four HUD slots', async () => {
    const { container } = await renderStarted()

    const judgment = container.querySelector('#rhythm-reactor-judgment')
    expect(judgment).not.toBeNull()
    expect(judgment?.closest('.std-dock')).not.toBeNull()
    expect(judgment).toHaveTextContent('READY')

    mutateState(stubGame, { lastJudgment: 'perfect' })

    await waitFor(() => {
      expect(judgment).toHaveTextContent('PERFECT')
    })
    expect(container.querySelectorAll('.std-hud .std-stat-label')).toHaveLength(
      4
    )
  })

  it('renders the always-visible 4-lane dock with hintLast order (dock before hint)', () => {
    const { container } = render(<RhythmReactorScreen signedIn={false} />)

    const dock = container.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    // Always visible: no touch-only modifier.
    expect(dock).not.toHaveClass('std-dock-touch-only')
    const buttons = dockButtons(container)
    expect(buttons.map(button => button.textContent)).toEqual([
      'D',
      'F',
      'J',
      'K',
    ])

    // hintLast: the desktop hint row renders AFTER the dock row.
    const rows = Array.from(
      container.querySelector('.std-stage')?.children ?? []
    ).map(el => el.className)
    expect(rows.indexOf('std-dock')).toBeGreaterThan(
      rows.indexOf('std-board-host')
    )
    expect(rows.indexOf('std-hint')).toBeGreaterThan(rows.indexOf('std-dock'))
  })

  it('dock lanes are disabled unless running and every enabled lane calls hitLane', async () => {
    const hitLane = vi.spyOn(stubGame, 'hitLane')
    const { container } = render(<RhythmReactorScreen signedIn={false} />)

    // Idle: everything disabled.
    for (const button of dockButtons(container)) {
      expect(button).toBeDisabled()
    }

    await renderStarted()
    // Running: all four lanes live for the whole run.
    const buttons = dockButtons(container)
    for (const button of buttons) {
      expect(button).toBeEnabled()
    }

    // Exercise EVERY lane button → its index so an off-by-one on any
    // button fails.
    for (let lane = 0; lane < buttons.length; lane += 1) {
      fireEvent.click(dockButtons(container)[lane])
    }
    expect(hitLane.mock.calls.map(([lane]) => lane)).toEqual([0, 1, 2, 3])
  })

  it('click-focused dock buttons pass DFJK through to the game; open dialogs still block', async () => {
    const hitLane = vi.spyOn(stubGame, 'hitLane')
    const { container } = await renderStarted()

    // After a click the button keeps focus (jsdom does not move focus on
    // click, so focus it explicitly like a real browser would). The lane
    // key must bubble from the REAL dock button (target === button) to the
    // document handler — the DirectionPad passthrough marker keeps the
    // focused button from swallowing it — and reach the game: exactly one
    // hitLane per lane.
    const buttons = dockButtons(container)
    for (const [index, button] of buttons.entries()) {
      fireEvent.click(button)
      // Clear AFTER the click: the click's own onClick already hit the
      // game; only the keyboard route counts below.
      hitLane.mockClear()
      button.focus()
      expect(document.activeElement).toBe(button)
      fireEvent.keyDown(button, { key: 'dfjk'.charAt(index) })
      expect(hitLane).toHaveBeenCalledTimes(1)
      expect(hitLane).toHaveBeenLastCalledWith(index)
    }

    // Modal blocking still holds — ANY open dialog blocks, even a key
    // dispatched from the passthrough dock: the key never reaches the game.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    hitLane.mockClear()
    const blocked = new KeyboardEvent('keydown', {
      key: 'd',
      bubbles: true,
      cancelable: true,
    })
    buttons[0].dispatchEvent(blocked)
    expect(hitLane).not.toHaveBeenCalled()
    expect(isGameKeyBlocked(blocked)).toBe(true)
  })

  it('Space activates a focused dock button exactly once — keyup cannot re-fire', async () => {
    const hitLane = vi.spyOn(stubGame, 'hitLane')
    const { container } = await renderStarted()
    const button = dockButtons(container)[0]

    button.focus()
    // Firefox can synthesize a Space click on keyup even when the keydown
    // default was prevented — the button's keyup guard must keep the
    // activation at exactly one.
    fireEvent.keyDown(button, { key: ' ' })
    expect(hitLane).toHaveBeenCalledTimes(1)
    fireEvent.keyUp(button, { key: ' ' })
    expect(hitLane).toHaveBeenCalledTimes(1)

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
    render(<RhythmReactorScreen signedIn={false} />)

    expect(sheetDialog().open).toBe(true)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Rhythm Reactor' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
  })

  it('Help has exactly the Rules / Scoring / Controls sections', async () => {
    render(<RhythmReactorScreen signedIn={false} />)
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
    render(<RhythmReactorScreen signedIn={false} />)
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
    render(<RhythmReactorScreen signedIn={false} />)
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
    initRhythmReactorGameFrameworkMock.mockRejectedValueOnce(
      new Error('init failed')
    )
    render(<RhythmReactorScreen signedIn={false} />)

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
    expect(initRhythmReactorGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a retryable Start error when start throws and recovers', async () => {
    render(<RhythmReactorScreen signedIn={false} />)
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
    render(<RhythmReactorScreen signedIn={false} />)
    expect(screen.queryByRole('button', { name: 'End run' })).toBeNull()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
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

  it('opens Results with RHYTHM RUN COMPLETE and the three stats', async () => {
    await renderStarted()

    stubGame.addScore(730, 'perfect')
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // The legacy route shipped a static overlay title; its end handler
    // never rewrote it.
    expect(
      within(sheetDialog()).getByRole('heading', {
        name: 'RHYTHM RUN COMPLETE',
      })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('730')
    const values = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(dd => dd.textContent)
    expect(values).toEqual(['7', '5', '83.3%'])
  })

  it('Play again returns to the Start sheet without auto-starting', async () => {
    await renderStarted()

    stubGame.addScore(200, 'perfect')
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
    const { unmount } = render(<RhythmReactorScreen signedIn={false} />)
    await waitFor(() => {
      expect(initRhythmReactorGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithRhythmReactorGame).rhythmReactorGame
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
    render(<RhythmReactorScreen signedIn={false} />)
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
    const hitLane = vi.spyOn(stubGame, 'hitLane')

    expect(dock).toBeEnabled()
    fireEvent.keyDown(dock, { key: 'Enter', repeat: true })
    fireEvent.keyDown(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'Enter' })
    // The early returns kept the board untouched: still live, sheet closed.
    expect(sheetDialog().open).toBe(false)
    expect(hitLane).not.toHaveBeenCalled()
  })
})
