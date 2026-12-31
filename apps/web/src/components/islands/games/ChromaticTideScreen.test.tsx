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
import {
  CHROMATIC_TIDE_PALETTE,
  type ChromaticTideColor,
  type ChromaticTideOutcome,
  type ChromaticTideState,
} from '@cetus/games/chromatic-tide/types'
import { installDialogStubs } from '@/test/dialog-stubs'

const { initChromaticTideGameFrameworkMock, recordsClient } = vi.hoisted(
  () => ({
    initChromaticTideGameFrameworkMock: vi.fn(),
    recordsClient: {
      getBestScore: vi.fn(),
      getLeaderboard: vi.fn(),
    },
  })
)

vi.mock('@/lib/games/chromatic-tide/initFramework', () => ({
  initChromaticTideGameFramework: initChromaticTideGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import ChromaticTideScreen from './ChromaticTideScreen'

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
      // Chromatic-Tide-projected fields the island's projector reads.
      outcome: 'playing',
      movesUsed: 0,
      capturedCells: 0,
      initialCapturedCells: 143,
      territoryColor: 'teal',
    } as BaseGameState
  }

  update(): void {}

  render(): void {}

  // The dock calls this directly; record the exact color sequence.
  chooseCalls: ChromaticTideColor[] = []
  statsOutcome: ChromaticTideOutcome = 'cleared'

  chooseColor(color: ChromaticTideColor): boolean {
    this.chooseCalls.push(color)
    return true
  }

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 12,
      gameCompleted: false,
      outcome: this.statsOutcome,
      movesUsed: 1,
      capturedCells: 144,
      initialCapturedCells: 143,
      secondsRemaining: 78,
    } as BaseGameStats
  }

  cleanup(): void {}
}

type WindowWithChromaticTideGame = Window & {
  chromaticTideGame?: { cleanup: () => void }
}

function mutateState(
  game: StubGame,
  patch: Partial<
    Pick<ChromaticTideState, 'movesUsed' | 'capturedCells' | 'territoryColor'>
  >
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

function dockButtons(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>('[data-tide-color]')
  )
}

async function renderReady(signedIn = false) {
  const view = render(<ChromaticTideScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initChromaticTideGameFrameworkMock).toHaveBeenCalledTimes(1)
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

describe('ChromaticTideScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.CHROMATIC_TIDE, {
      duration: 90,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initChromaticTideGameFrameworkMock.mockResolvedValue({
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
    const { container } = render(<ChromaticTideScreen signedIn={false} />)

    // The shell host keeps the ref and the frozen e2e board ids.
    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'chromatic-tide-container')
    expect(container.querySelector('#chromatic-tide-board')).not.toBeNull()
    const status = container.querySelector('#chromatic-tide-status')
    expect(status).not.toBeNull()
    expect(status).toHaveAttribute('aria-live', 'polite')

    await waitFor(() => {
      expect(initChromaticTideGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initChromaticTideGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as WindowWithChromaticTideGame).chromaticTideGame
    ).toBeDefined()
  })

  it('sizes the square board with boardAspect 1 and a 560px cap', () => {
    const { container } = render(<ChromaticTideScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host') as HTMLElement
    expect(host.style.getPropertyValue('--std-board-aspect')).toBe('1')
    expect(host.style.getPropertyValue('--std-board-max')).toBe('560px')
  })

  it('renders the 4-stat HUD in order (Score, Time, Moves, Captured) with the 90s timer bar', async () => {
    const { container } = await renderStarted()

    const labels = Array.from(
      container.querySelectorAll('.std-stat-label')
    ).map(el => el.textContent)
    expect(labels).toEqual(['Score', 'Time', 'Moves', 'Captured'])
    expect(container.querySelector('#chromatic-tide-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#chromatic-tide-time')?.textContent).toBe(
      '90s'
    )
    expect(container.querySelector('#chromatic-tide-moves')?.textContent).toBe(
      '0'
    )
    expect(
      container.querySelector('#chromatic-tide-captured')?.textContent
    ).toBe('0 / 144')

    // 90s timer bar at full; a mid-run state halves it.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
    mutateState(stubGame, { movesUsed: 2, capturedCells: 150 })
    ;(
      stubGame as unknown as { state: { timeRemaining: number } }
    ).state.timeRemaining = 45
    ;(
      stubGame as unknown as { emit: (type: string, data?: unknown) => void }
    ).emit('state-change', { state: stubGame.getState() })
    await waitFor(() => {
      expect(container.querySelector('.std-tbar')).toHaveAttribute(
        'aria-valuenow',
        '50'
      )
      expect(
        container.querySelector('#chromatic-tide-moves')?.textContent
      ).toBe('2')
      expect(
        container.querySelector('#chromatic-tide-captured')?.textContent
      ).toBe('150 / 144')
    })
  })

  it('renders the always-visible 5-color dock with exact labels, swatches, and hintLast order', async () => {
    const { container } = await renderStarted()

    const dock = container.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    // Always visible: no touch-only modifier. The wide wrapper gives the
    // desktop equal-width tracks room for the widest label.
    expect(dock).not.toHaveClass('std-dock-touch-only')
    expect(dock).toHaveClass('std-dock-wide')

    const buttons = dockButtons(container)
    expect(buttons.map(button => button.textContent)).toEqual([
      '1 Teal',
      '2 Amber',
      '3 Magenta',
      '4 Ice',
      '5 Green',
    ])
    // Each button keeps its color identity as a swatch — the exact hex the
    // route CSS paints cells with, per ChromaticTideColor (jsdom serializes
    // the inline hex to rgb()).
    const expectedSwatches: Record<string, string> = {
      teal: 'rgb(31, 227, 192)', // #1fe3c0
      amber: 'rgb(242, 179, 61)', // #f2b33d
      magenta: 'rgb(255, 61, 138)', // #ff3d8a
      ice: 'rgb(111, 227, 255)', // #6fe3ff
      green: 'rgb(93, 255, 159)', // #5dff9f
    }
    expect(buttons.map(button => button.dataset.tideColor)).toEqual([
      ...CHROMATIC_TIDE_PALETTE,
    ])
    for (const button of buttons) {
      const swatch = button.querySelector<HTMLElement>('[data-tide-swatch]')
      expect(swatch).not.toBeNull()
      expect(swatch?.style.backgroundColor).toBe(
        expectedSwatches[button.dataset.tideColor ?? '']
      )
      expect(button).toHaveAttribute('data-game-key-passthrough', '')
      expect(button).toBeEnabled()
    }

    // Narrow-phone wrap rule: the dock row wraps and buttons keep their
    // full label width (min-w-max) — no shrink/truncate classes that clip
    // "Magenta" + swatch at 360–390px. Final 390px acceptance screenshots
    // this; jsdom can only assert the layout classes.
    const group = dock?.querySelector('[role="group"]')
    expect(group).not.toBeNull()
    expect(group).toHaveClass('flex-wrap')
    const classTokens = (el: Element) => el.className.split(/\s+/)
    for (const button of buttons) {
      expect(classTokens(button)).toContain('min-w-max')
      expect(classTokens(button)).not.toContain('min-w-0')
      expect(classTokens(button)).not.toContain('truncate')
      expect(classTokens(button)).not.toContain('overflow-hidden')
      // Balanced wrap (5 buttons → 3 + 2 rows at 390px): every button
      // grows to fill its row and its ~30% basis puts three buttons per
      // row, so neither row leaves an orphan full-width button.
      expect(classTokens(button)).toContain('grow')
      expect(classTokens(button)).toContain('basis-[30%]')
      expect(classTokens(button)).toContain('md:basis-0')
      expect(classTokens(button)).not.toContain('flex-1')
    }

    // The accessible name carries the current territory state.
    expect(buttons[0]).toHaveAttribute(
      'aria-label',
      '1 Teal — current territory'
    )
    // ...and the same projected state drives a VISIBLE selected treatment
    // (aria-pressed + ring/border classes) on the current territory.
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true')
    expect(classTokens(buttons[0])).toContain('ring-2')
    expect(
      buttons
        .slice(1)
        .every(button => button.getAttribute('aria-pressed') === 'false')
    ).toBe(true)
    expect(
      buttons.slice(1).every(button => !classTokens(button).includes('ring-2'))
    ).toBe(true)
    mutateState(stubGame, { territoryColor: 'green' })
    await waitFor(() => {
      expect(buttons[0]).toHaveAttribute('aria-label', '1 Teal')
      expect(buttons[4]).toHaveAttribute(
        'aria-label',
        '5 Green — current territory'
      )
      expect(buttons[0]).toHaveAttribute('aria-pressed', 'false')
      expect(classTokens(buttons[0])).not.toContain('ring-2')
      expect(buttons[4]).toHaveAttribute('aria-pressed', 'true')
      expect(classTokens(buttons[4])).toContain('ring-2')
    })

    // hintLast: the desktop hint row renders AFTER the dock row.
    const rows = Array.from(
      container.querySelector('.std-stage')?.children ?? []
    )
    const rowIndex = (className: string) =>
      rows.findIndex(el => el.classList.contains(className))
    expect(rowIndex('std-dock')).toBeGreaterThan(rowIndex('std-board-host'))
    expect(rowIndex('std-hint')).toBeGreaterThan(rowIndex('std-dock'))
  })

  it('dock color clicks call chooseColor with the exact mapping and lock while idle or under a sheet', async () => {
    const chooseColor = vi.spyOn(stubGame, 'chooseColor')
    const { container } = await renderReady()

    // Idle: disabled.
    for (const button of dockButtons(container)) {
      expect(button).toBeDisabled()
    }

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(dockButtons(container).every(button => !button.disabled)).toBe(true)

    // Click EVERY button; the exact index sequence maps to the palette.
    for (const button of dockButtons(container)) {
      fireEvent.click(button)
    }
    expect(chooseColor.mock.calls.map(([color]) => color)).toEqual([
      ...CHROMATIC_TIDE_PALETTE,
    ])

    // A sheet over the live run locks the dock again.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(dockButtons(container).every(button => button.disabled)).toBe(true)
  })

  it('Space and Enter each activate a focused dock color exactly once — repeat and keyup cannot re-fire', async () => {
    const chooseColor = vi.spyOn(stubGame, 'chooseColor')
    const { container } = await renderStarted()
    const button = dockButtons(container)[0]

    button.focus()
    for (const key of [' ', 'Enter']) {
      fireEvent.keyDown(button, { key })
      expect(chooseColor).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(button, { key, repeat: true })
      expect(chooseColor).toHaveBeenCalledTimes(1)

      const up = fireEvent.keyUp(button, { key, cancelable: true })
      expect(up).toBe(false)
      expect(chooseColor).toHaveBeenCalledTimes(1)

      chooseColor.mockClear()
    }

    // Other keys leave the button alone and keep their default behavior.
    const down = fireEvent.keyDown(button, { key: 'a', cancelable: true })
    expect(down).toBe(true)
    const up = fireEvent.keyUp(button, { key: 'a', cancelable: true })
    expect(up).toBe(true)
    expect(chooseColor).not.toHaveBeenCalled()
  })

  it('keeps no color buttons inside the board host', async () => {
    const { container } = await renderStarted()

    // The legacy in-board control strip is gone; the dock owns the buttons.
    expect(
      container.querySelectorAll('.std-board-host [data-tide-color]')
    ).toHaveLength(0)
    expect(dockButtons(container)).toHaveLength(5)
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

  it('opens the Results sheet with Moves, Cells captured, and Time left', async () => {
    await renderStarted()

    stubGame.addScore(2645, 'clear')
    stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // The outcome is the dialog heading (GameSheet owns it).
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Tide complete' })
    ).toBeInTheDocument()
    const results = within(sheetDialog())
    expect(results.getByText('Moves')).toBeInTheDocument()
    expect(results.getByText('1')).toBeInTheDocument()
    expect(results.getByText('Cells captured')).toBeInTheDocument()
    expect(results.getByText('144 / 144')).toBeInTheDocument()
    expect(results.getByText('Time left')).toBeInTheDocument()
    expect(results.getByText('78s')).toBeInTheDocument()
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
    // Controls must list the number keys AND the dock buttons.
    expect(sheetDialog().textContent).toContain('1–5')
    expect(sheetDialog().textContent).toContain(
      'Teal, Amber, Magenta, Ice, Green'
    )
  })

  it('opens Help and Records from Start; Back and dismissal return to Start', async () => {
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

    // Backdrop dismissal exercises the island's onDismiss -> back path.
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

  it.each([
    ['timeout', 'Time up'],
    ['playing', 'Run complete'],
  ] as const)(
    'labels a %s Results sheet with the %s heading',
    async (outcome, heading) => {
      await renderStarted()
      stubGame.statsOutcome = outcome
      stubGame.addScore(100, 'tide')
      stubGame.end()

      await waitFor(() => {
        expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      })
      expect(
        within(sheetDialog()).getByRole('heading', { name: heading })
      ).toBeInTheDocument()
    }
  )

  it('shows a retryable init error and recovers', async () => {
    initChromaticTideGameFrameworkMock.mockRejectedValueOnce(
      new Error('init failed')
    )
    render(<ChromaticTideScreen signedIn={false} />)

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
    expect(initChromaticTideGameFrameworkMock).toHaveBeenCalledTimes(2)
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
      (window as WindowWithChromaticTideGame).chromaticTideGame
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
    render(<ChromaticTideScreen signedIn={false} />)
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
    const chooseColor = vi.spyOn(stubGame, 'chooseColor')

    expect(dock).toBeEnabled()
    fireEvent.keyDown(dock, { key: 'Enter', repeat: true })
    fireEvent.keyDown(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'a' })
    fireEvent.keyUp(dock, { key: 'Enter' })
    // The early returns kept the board untouched: still live, sheet closed.
    expect(sheetDialog().open).toBe(false)
    expect(chooseColor).not.toHaveBeenCalled()
  })

  it('the Results heading and outcome label follow the run outcome', async () => {
    await renderStarted()

    stubGame.addScore(100, 'outcome')
    vi.spyOn(stubGame, 'getGameStats').mockReturnValue({
      outcome: 'timeout',
    } as unknown as BaseGameStats)
    stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // outcomeLabel('timeout') renders the sheet kicker (dropped only when
    // it would repeat the heading).
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Time up' })
    ).toBeInTheDocument()

    // Back to a live run, then a mid-run end: 'Run complete' with '—'.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Play again' })
    )
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    vi.spyOn(stubGame, 'getGameStats').mockReturnValue({
      outcome: 'playing',
    } as unknown as BaseGameStats)
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // 'Run complete' outcome drops the kicker (V3: it would repeat).
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Run complete' })
    ).toBeInTheDocument()
  })

  // The mocked initializer fails at mount — the Start sheet surfaces
  // the fatal error with a Retry that re-runs initialization.
  it('surfaces a fatal init error on the Start sheet; Retry re-runs initialization', async () => {
    initChromaticTideGameFrameworkMock.mockResolvedValueOnce(undefined)
    render(<ChromaticTideScreen signedIn={false} />)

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
    expect(initChromaticTideGameFrameworkMock).toHaveBeenCalledTimes(2)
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

  // A finished run whose stats payload is absent (bare end, no
  // provisional stats) takes the neutral Results headline.
  it('a finished run without result stats opens Results with the neutral headline', async () => {
    await renderStarted()

    vi.spyOn(stubGame, 'getGameStats').mockReturnValue(
      undefined as unknown as BaseGameStats
    )
    stubGame.addScore(120, 'run')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'Run complete' })
    ).toBeInTheDocument()
  })
})
