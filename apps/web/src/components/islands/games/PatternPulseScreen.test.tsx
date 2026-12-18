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
import type { PatternPulseOutcome } from '@cetus/games/pattern-pulse/types'
import { installDialogStubs } from '@/test/dialog-stubs'
import { isGameKeyBlocked } from '@/lib/keyboard'

const { initPatternPulseGameFrameworkMock, recordsClient } = vi.hoisted(() => ({
  initPatternPulseGameFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
}))

vi.mock('@/lib/games/pattern-pulse/initFramework', () => ({
  initPatternPulseGameFramework: initPatternPulseGameFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import PatternPulseScreen from './PatternPulseScreen'

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to the
// island and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  stubStats = {
    outcome: 'mistakes' as PatternPulseOutcome,
    completedRounds: 4,
    longestSequence: 7,
    mistakes: 3,
    maxStreak: 2,
  }

  // Dock/board input spy: the mirrored document shortcut handler (below)
  // calls it exactly like initFramework's real handler calls pressPad.
  pressPad = vi.fn<(pad: number) => void>()

  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Pattern-Pulse-projected fields the island's projector reads.
      phase: 'idle',
      outcome: 'playing',
      sequence: [1, 2, 3],
      inputIndex: 0,
      activePad: null,
      feedback: 'none',
      completedRounds: 0,
      streak: 0,
      mistakes: 0,
    } as BaseGameState
  }

  update(): void {}

  render(): void {}

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 12,
      gameCompleted: this.state.isGameOver,
      ...this.stubStats,
    } as BaseGameStats
  }

  cleanup(): void {}
}

type WindowWithPatternPulseGame = Window & {
  patternPulseGame?: { cleanup: () => void }
}

type StubPatch = {
  phase?: string
  outcome?: string
  feedback?: string
  sequence?: number[]
  completedRounds?: number
  streak?: number
  mistakes?: number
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

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

// Mirrors initFramework's shortcutToPad.
const KEY_TO_PAD: Record<string, number> = { '1': 0, '2': 1, '3': 2, '4': 3 }

describe('PatternPulseScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  // Mirrors initFramework's document keydown routing (real isGameKeyBlocked
  // guard + shortcutToPad): the mocked initializer installs it on mount so
  // tests exercise the true passthrough path from the real board pads.
  const documentKeyHandler: EventListener = event => {
    const keyboardEvent = event as KeyboardEvent
    if (keyboardEvent.repeat || isGameKeyBlocked(keyboardEvent)) {
      return
    }
    const pad = KEY_TO_PAD[keyboardEvent.key]
    if (pad === undefined || !stubGame) {
      return
    }
    stubGame.pressPad(pad)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.PATTERN_PULSE, {
      duration: 60,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initPatternPulseGameFrameworkMock.mockImplementation(async () => {
      document.addEventListener('keydown', documentKeyHandler)
      return {
        game: stubGame,
        renderer: {},
        getGame: () => stubGame,
        cleanup: cleanupMock,
        getState: () => stubGame.getState(),
      }
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    document.removeEventListener('keydown', documentKeyHandler)
    restoreDialogStubs()
  })

  it('mounts the initializer on the shell board host, keeps the 2×2 pads + status, and publishes the debug handle', async () => {
    const { container } = render(<PatternPulseScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'pattern-pulse-container')
    // The board slot keeps the frozen e2e selectors: pad grid, 4 pads,
    // live status — the DOM board inside the shell host.
    expect(container.querySelector('#pattern-pulse-board')).not.toBeNull()
    expect(container.querySelectorAll('[data-pattern-pad]')).toHaveLength(4)
    expect(container.querySelector('#pattern-status')).not.toBeNull()
    // No retired legacy overlay chrome (the shell's Start sheet owns the
    // shared #start-btn id).
    expect(container.querySelector('#game-over-overlay')).toBeNull()
    expect(container.querySelector('#final-outcome')).toBeNull()

    await waitFor(() => {
      expect(initPatternPulseGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initPatternPulseGameFrameworkMock).toHaveBeenCalledWith(host)
    expect(
      (window as WindowWithPatternPulseGame).patternPulseGame
    ).toBeDefined()
  })

  it('sizes the board square with a 520px cap (boardAspect 1, boardMaxPx 520)', () => {
    const { container } = render(<PatternPulseScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host?.getAttribute('style')).toContain('--std-board-max: 520px')
    expect(host?.getAttribute('style')).toContain('--std-board-aspect: 1')
  })

  it('shows the HUD 4 items in order (Score first) plus the timer bar', () => {
    const { container } = render(<PatternPulseScreen signedIn={false} />)

    const hudLabels = Array.from(
      container.querySelectorAll('.std-hud .std-stat-label')
    ).map(el => el.textContent)
    expect(hudLabels).toEqual(['Score', 'Time', 'Length', 'Mistakes'])
    expect(container.querySelector('#pattern-pulse-score')?.textContent).toBe(
      '0'
    )
    expect(container.querySelector('#pattern-pulse-time')?.textContent).toBe(
      '60s'
    )
    expect(container.querySelector('#pattern-pulse-length')?.textContent).toBe(
      '3'
    )
    expect(
      container.querySelector('#pattern-pulse-mistakes')?.textContent
    ).toBe('0')
    // 60s of the 60s duration = a full timer bar.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('projects sequence length, mistakes, and phase status into the HUD and the status line', async () => {
    const { container } = render(<PatternPulseScreen signedIn={false} />)
    await waitFor(() => {
      expect(initPatternPulseGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(container.querySelector('#pattern-status')?.textContent).toBe(
      'READY'
    )

    mutateState(stubGame, {
      phase: 'input',
      sequence: [2, 0, 3, 3],
      mistakes: 1,
    })

    await waitFor(() => {
      expect(
        container.querySelector('#pattern-pulse-length')?.textContent
      ).toBe('4')
    })
    expect(
      container.querySelector('#pattern-pulse-mistakes')?.textContent
    ).toBe('1')
    expect(container.querySelector('#pattern-status')?.textContent).toBe(
      'REPEAT'
    )
  })

  it('pad-focused numeric shortcuts pass through the real document guard, dialogs still block', async () => {
    const { container } = render(<PatternPulseScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // The board pads carry the dock passthrough marker (guide dock rule 1):
    // a clicked/Tab-focused pad button must not swallow keys 1–4.
    const pads = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-pattern-pad]')
    )
    expect(pads).toHaveLength(4)
    for (const pad of pads) {
      expect(pad).toHaveAttribute('data-game-key-passthrough', '')
    }

    // After a click the button keeps focus (jsdom does not move focus on
    // click, so focus it explicitly like a real browser would). The pad key
    // must bubble from the REAL pad button (target === button) through the
    // real isGameKeyBlocked guard into the mirrored document handler —
    // exactly one pressPad per pad.
    for (const [index, pad] of pads.entries()) {
      fireEvent.click(pad)
      stubGame.pressPad.mockClear()
      pad.focus()
      expect(document.activeElement).toBe(pad)
      fireEvent.keyDown(pad, { key: String(index + 1) })
      expect(stubGame.pressPad).toHaveBeenCalledTimes(1)
      expect(stubGame.pressPad).toHaveBeenCalledWith(index)
    }

    // Modal blocking still holds — ANY open dialog blocks, even a key
    // dispatched from the passthrough pad: the key never reaches the game.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    stubGame.pressPad.mockClear()
    const blocked = new KeyboardEvent('keydown', {
      key: '1',
      bubbles: true,
      cancelable: true,
    })
    pads[0].dispatchEvent(blocked)
    expect(stubGame.pressPad).not.toHaveBeenCalled()
    expect(isGameKeyBlocked(blocked)).toBe(true)
  })

  it('pads have no JS key path: Enter/Space activation stays the native single click', async () => {
    const { container } = render(<PatternPulseScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    const pad = container.querySelector<HTMLButtonElement>('[data-pattern-pad]')
    if (!pad) {
      throw new Error('pad button missing')
    }
    pad.focus()
    // The pads only handle `click` (delegated in the renderer); the numeric
    // document handler ignores Enter/Space. So the ONLY keyboard activation
    // path is the browser's native button synthesis — exactly one click per
    // Enter/Space — and no JS handler can double-fire a pad. jsdom does not
    // synthesize that native click, so the assertable invariant here is:
    // Enter/Space keydown+keyup produce zero pressPad calls of their own.
    fireEvent.keyDown(pad, { key: 'Enter' })
    fireEvent.keyDown(pad, { key: ' ' })
    fireEvent.keyUp(pad, { key: ' ' })
    expect(stubGame.pressPad).not.toHaveBeenCalled()
  })

  it('shows the Start sheet first and starts the run through session actions', async () => {
    render(<PatternPulseScreen signedIn={false} />)

    expect(sheetDialog().open).toBe(true)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Pattern Pulse' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
      expect(sheetDialog().open).toBe(false)
    })
  })

  it('Help has exactly the Rules / Scoring / Controls sections', async () => {
    render(<PatternPulseScreen signedIn={false} />)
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

  it('opens Results with SIGNAL LOST! and the three stats', async () => {
    render(<PatternPulseScreen signedIn={false} />)
    await waitFor(() => {
      expect(initPatternPulseGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    stubGame.addScore(1200, 'pad')
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'SIGNAL LOST!' })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('1200')
    const values = Array.from(
      sheetDialog().querySelectorAll('.std-rows dd')
    ).map(dd => dd.textContent)
    expect(values).toEqual(['4', '2', '7'])
  })

  it('opens Results with TIME UP! from a timeout outcome', async () => {
    render(<PatternPulseScreen signedIn={false} />)
    await waitFor(() => {
      expect(initPatternPulseGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(stubGame.getState().isActive).toBe(true)
    })
    stubGame.stubStats = {
      outcome: 'timeout',
      completedRounds: 2,
      longestSequence: 5,
      mistakes: 1,
      maxStreak: 1,
    }
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'TIME UP!' })
    ).toBeInTheDocument()
  })

  it('Play again returns to the Start sheet without auto-starting', async () => {
    render(<PatternPulseScreen signedIn={false} />)
    await waitFor(() => {
      expect(initPatternPulseGameFrameworkMock).toHaveBeenCalledTimes(1)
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
    const { unmount } = render(<PatternPulseScreen signedIn={false} />)
    await waitFor(() => {
      expect(initPatternPulseGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(
      (window as WindowWithPatternPulseGame).patternPulseGame
    ).toBeUndefined()
    // Session adapter (six events) and the shared forwarder's end listener
    // are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('state-change')).toBe(0)
  })
})
