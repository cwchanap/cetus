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

describe('RhythmReactorScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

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
    initRhythmReactorGameFrameworkMock.mockResolvedValue({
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
      '0'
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
      ).toBe('5')
      expect(
        container.querySelector('#rhythm-reactor-stability')?.textContent
      ).toBe('64')
    })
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

  it('click-focused dock buttons pass DFJK through; open dialogs still block', async () => {
    const { container } = await renderStarted()

    // After a click the button keeps focus (jsdom does not move focus on
    // click, so focus it explicitly like a real browser would); the lane
    // key must still be accepted as game input via the DirectionPad
    // passthrough marker.
    const buttons = dockButtons(container)
    for (const [index, button] of buttons.entries()) {
      fireEvent.click(button)
      button.focus()
      expect(document.activeElement).toBe(button)
      const event = new KeyboardEvent('keydown', {
        key: 'dfjk'.charAt(index),
        bubbles: true,
        cancelable: true,
      })
      button.dispatchEvent(event)
      expect(isGameKeyBlocked(event)).toBe(false)
    }

    // Modal blocking still holds — ANY open dialog blocks, even a key
    // dispatched from the passthrough dock.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    const blocked = new KeyboardEvent('keydown', {
      key: 'd',
      bubbles: true,
      cancelable: true,
    })
    buttons[0].dispatchEvent(blocked)
    expect(isGameKeyBlocked(blocked)).toBe(true)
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
})
