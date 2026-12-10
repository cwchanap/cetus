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
import { installDialogStubs } from '@/test/dialog-stubs'
import { SCORE_SETTLED_EVENT } from '@/lib/services/scoreSettled'

const { initSnakeGameFrameworkMock, recordsClient, captureBestBaselineMock } =
  vi.hoisted(() => ({
    initSnakeGameFrameworkMock: vi.fn(),
    recordsClient: {
      getBestScore: vi.fn(),
      getLeaderboard: vi.fn(),
    },
    captureBestBaselineMock: vi.fn(),
  }))

vi.mock('@/lib/games/snake/initFramework', () => ({
  initSnakeGameFramework: initSnakeGameFrameworkMock,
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
// hook calls it when the island's Start handler invokes captureBaseline;
// the spy proves the call order and argument without changing behavior.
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

import SnakeScreen from './SnakeScreen'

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
      // Snake-projected fields the island's projector reads.
      snake: [],
      foodsEaten: 0,
    } as BaseGameState
  }

  update(): void {}

  render(): void {}

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 12,
      gameCompleted: this.state.isGameOver,
      maxLength: 7,
      foodsEaten: 4,
    } as BaseGameStats
  }

  cleanup(): void {}

  // Counts EFFECTIVE starts only: BaseGame invokes this hook after its
  // active guard, so a double start that the guard swallowed never
  // reaches it (the double-start test asserts on this counter).
  onGameStartCount = 0

  protected override onGameStart(): void {
    this.onGameStartCount += 1
  }

  // The D-pad calls this on the real SnakeGame; the island test only needs
  // to observe the call.
  changeDirection = vi.fn()
}

type WindowWithSnakeGame = Window & {
  snakeGame?: { cleanup: () => void }
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

function boardHost(): HTMLElement {
  const host = document.getElementById('snake-container')
  if (!host) {
    throw new Error('board host missing')
  }
  return host
}

/**
 * R40 settle intake: the REAL initializer wraps the config's submitScore
 * so its settlement dispatches `cetus:score-settled`. The stub initializer
 * bypasses that wrapper, so tests dispatch the same event the wrapper
 * would fire once the stub's submit promise resolved.
 */
function dispatchSnakeSettled(score: number) {
  return act(async () => {
    window.dispatchEvent(
      new CustomEvent(SCORE_SETTLED_EVENT, {
        detail: { gameId: GameID.SNAKE, score },
      })
    )
  })
}

async function renderStarted(signedIn = false) {
  const view = render(<SnakeScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initSnakeGameFrameworkMock).toHaveBeenCalledTimes(1)
  })
  // The session commits a tick after init resolves — wait, never assume.
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
    expect(boardHost()).toHaveFocus()
  })
  return view
}

describe('SnakeScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let submitScoreMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    captureBestBaselineMock.mockReset()
    restoreDialogStubs = installDialogStubs()
    submitScoreMock = vi.fn(async () => ({ success: true }))
    stubGame = new StubGame(GameID.SNAKE, {
      duration: 60,
      pausable: true,
      resettable: true,
      submitScore: submitScoreMock,
    })
    cleanupMock = vi.fn()
    // The mock mounts a real canvas on the host so tests can pin canvas
    // identity across re-renders (a remount would produce a new element).
    initSnakeGameFrameworkMock.mockImplementation(
      async (container: HTMLElement) => {
        const canvas = document.createElement('canvas')
        container.appendChild(canvas)
        return {
          game: stubGame,
          renderer: {},
          cleanup: cleanupMock,
          restart: () => stubGame.reset(),
          getState: () => stubGame.getState(),
          endGame: () => stubGame.end(),
          canvas,
        }
      }
    )
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the ref host element and publishes the debug handle', async () => {
    const { container } = render(<SnakeScreen signedIn={false} />)

    // The shell host keeps the frozen e2e selector.
    const host = container.querySelector('#snake-container')
    expect(host).not.toBeNull()

    await waitFor(() => {
      expect(initSnakeGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initSnakeGameFrameworkMock).toHaveBeenCalledWith(host)
    expect((window as WindowWithSnakeGame).snakeGame).toBeDefined()
  })

  // The debug handle's read-only session accessor (re-review round 4):
  // E2E polls getResult() to await a settled save before replaying.
  it('the debug handle exposes the session result — null before finish, the settled result after', async () => {
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(initSnakeGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    const handle = (
      window as Window & {
        snakeGame?: {
          getResult?: () => { score: number; saveStatus?: string } | null
        }
      }
    ).snakeGame
    expect(typeof handle?.getResult).toBe('function')
    expect(handle?.getResult?.()).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    stubGame.addScore(15, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(handle?.getResult?.()).toMatchObject({
      score: 15,
      saveStatus: 'saved',
    })
    // Shallow copy per call (re-review round 5): a debug caller gets a
    // fresh object and cannot mutate the cached result the app reads.
    const first = handle?.getResult?.()
    expect(handle?.getResult?.()).not.toBe(first)
  })

  it('shows the Start sheet first, disabled until the initializer mounts', async () => {
    render(<SnakeScreen signedIn={false} />)

    const dialog = sheetDialog()
    expect(dialog.open).toBe(true)
    expect(
      screen.getByRole('heading', { level: 2, name: 'Snake' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
  })

  it('surfaces fatal init errors with a Retry that re-runs initialization', async () => {
    initSnakeGameFrameworkMock.mockResolvedValue(undefined)
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    initSnakeGameFrameworkMock.mockImplementation(
      async (container: HTMLElement) => {
        container.appendChild(document.createElement('canvas'))
        return {
          game: stubGame,
          renderer: {},
          cleanup: cleanupMock,
          restart: () => stubGame.reset(),
          getState: () => stubGame.getState(),
          endGame: () => stubGame.end(),
        }
      }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(initSnakeGameFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Start closes the dialog, focuses the board host and runs', async () => {
    const { container } = await renderStarted()

    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().gameStarted).toBe(true)
    // No board click needed: the host is already focused for arrow keys.
    expect(container.querySelector('#snake-container')).toHaveFocus()
    expect(screen.getByText('Score')).toBeInTheDocument()
  })

  it('keeps the canvas element identity across a HUD update', async () => {
    await renderStarted()
    const canvas = boardHost().querySelector('canvas')
    expect(canvas).not.toBeNull()

    // A HUD re-render (score change) must not remount the canvas. Actual
    // host resizing is left to the real-browser evidence check (jsdom has
    // no layout engine — a dispatched resize event resizes nothing).
    stubGame.addScore(5, 'test')
    await waitFor(() => {
      expect(screen.getByText('5')).toBeInTheDocument()
    })
    expect(boardHost().querySelector('canvas')).toBe(canvas)
  })

  it('the Pause tool opens the Pause sheet with the run paused', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isPaused).toBe(true)
    expect(
      screen.getByRole('heading', { level: 2, name: 'Paused' })
    ).toBeInTheDocument()
  })

  it('the Pause tool renders only while a pausable run is live', async () => {
    // Idle (Start sheet): no Pause tool.
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(
      screen.queryByRole('button', { name: 'Pause' })
    ).not.toBeInTheDocument()

    // Running: the Pause tool appears.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()

    // Finished (Results): gone again.
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      screen.queryByRole('button', { name: 'Pause' })
    ).not.toBeInTheDocument()
  })

  it('the Pause tool is absent without the pausable capability', async () => {
    // The mock closure reads the module-level stubGame at call time, so a
    // nonpausable game swapped in before render drives the capability.
    stubGame = new StubGame(GameID.SNAKE, {
      duration: 60,
      pausable: false,
      resettable: true,
      submitScore: submitScoreMock,
    })
    await renderStarted()
    expect(stubGame.getState().isActive).toBe(true)
    expect(
      screen.queryByRole('button', { name: 'Pause' })
    ).not.toBeInTheDocument()
  })

  it('a rapid double click on Start is accepted ONCE (S2: one accepted start per attempt)', async () => {
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    // Both clicks must reach a LIVE button: the first click sends
    // 'started' and the screen renders no sheet content once the sheet
    // closes, so a separate fireEvent afterwards would hit the cached
    // (now detached) node and never reach React. Dispatching both inside
    // one act() keeps the started transition uncommitted until the batch
    // ends — a controlled pending window in which the second click lands
    // on the still-mounted button.
    const start = screen.getByRole('button', { name: 'Start' })
    const clickOnce = () =>
      start.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    act(() => {
      clickOnce()
      clickOnce()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    // S2: the re-entry guard accepts only the FIRST activation — the
    // second (pre-commit) click must not reset+start the just-started run
    // again. Exactly one run is live afterwards. (The reset-before-every-
    // attempt rule still holds for each ACCEPTED attempt.)
    expect(stubGame.onGameStartCount).toBe(1)
    expect(stubGame.getState().isActive).toBe(true)
  })

  it('renders the Help tool in every phase', async () => {
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    const toolsRow = document.querySelector('.std-tools')
    if (!toolsRow) {
      throw new Error('tools row missing')
    }
    const helpTool = () =>
      toolsRow.querySelector('button[aria-label="How to play"]')
    expect(helpTool()).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(helpTool()).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(helpTool()).not.toBeNull()
  })

  it('the Help tool auto-pauses the run and Back resumes and refocuses the board', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isPaused).toBe(true)
    expect(
      screen.getByRole('heading', { level: 2, name: 'How to play' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })
    expect(boardHost()).toHaveFocus()
  })

  it('Escape on the auto-paused Help sheet goes back and resumes', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(stubGame.getState().isPaused).toBe(true)
    })

    // jsdom does not synthesize 'cancel' from Escape; dispatch the native
    // event the browser would fire.
    fireEvent(sheetDialog(), new Event('cancel', { cancelable: true }))

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
    expect(boardHost()).toHaveFocus()
  })

  it("the Start sheet's How to play opens Help and Back returns to Start", async () => {
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    // jsdom has no modal inertness: scope to the dialog — in the browser
    // the title-row tool is inert under the modal, so only this button is
    // clickable.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isActive).toBe(false)
    // Accordion: Rules expanded, Scoring and Controls collapsed.
    const details = document.querySelectorAll('details')
    expect(details).toHaveLength(3)
    expect(details[0].querySelector('summary')).toHaveTextContent('Rules')
    expect(details[0]).toHaveAttribute('open')
    expect(details[1].querySelector('summary')).toHaveTextContent('Scoring')
    expect(details[1]).not.toHaveAttribute('open')
    expect(details[2].querySelector('summary')).toHaveTextContent('Controls')
    expect(details[2]).not.toHaveAttribute('open')

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument()
  })

  it('Help from the Pause sheet returns to Pause still paused', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(stubGame.getState().isPaused).toBe(true)
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    // The dialog stays open (content swaps in place) and the run is still
    // paused while navigating.
    expect(sheetDialog().open).toBe(true)
    expect(stubGame.getState().isPaused).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(sheetDialog().open).toBe(true)
    expect(stubGame.getState().isPaused).toBe(true)
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })

  it('a finished run overrides the open Help sheet', async () => {
    await renderStarted()
    stubGame.addScore(4, 'test')
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })

    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'Run complete' })
    ).toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('4')
  })

  it('Resume closes the dialog, resumes and refocuses the board host', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(stubGame.getState().isPaused).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })
    expect(boardHost()).toHaveFocus()
  })

  it('P inside the Pause dialog resumes without the document handler', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(true)
    })
    const documentListener = vi.fn()
    document.addEventListener('keydown', documentListener)

    const sheetBody = document.querySelector('.std-sheet-body')
    if (!sheetBody) {
      throw new Error('sheet body missing')
    }
    fireEvent.keyDown(sheetBody, { key: 'p' })

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isPaused).toBe(false)
    // The resume was handled by the dialog's own P handler: the document
    // handler must never have seen the key (no gameplay toggle through it).
    expect(documentListener).not.toHaveBeenCalled()
    document.removeEventListener('keydown', documentListener)
  })

  it('Restart from Pause returns to the Start sheet without auto-start', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().gameStarted).toBe(false)
    expect(stubGame.getState().score).toBe(0)
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })

  it('End Game from the Pause sheet leads to Results via the finished run', async () => {
    await renderStarted()
    stubGame.addScore(5, 'test')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(stubGame.getState().isGameOver).toBe(true)
    expect(document.querySelector('#final-score')?.textContent).toBe('5')
    expect(screen.getByText('Final length')).toBeInTheDocument()
    expect(screen.getByText('Food eaten')).toBeInTheDocument()
    expect(screen.getByText('Survived')).toBeInTheDocument()
  })

  it('Results shows the score and the three terminal stats', async () => {
    await renderStarted()
    stubGame.addScore(9, 'test')
    await stubGame.end()

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.querySelector('#final-score')?.textContent).toBe('9')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Run complete' })
    ).toBeInTheDocument()
    expect(screen.getByText('Final length')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
    expect(screen.getByText('Food eaten')).toBeInTheDocument()
    expect(screen.getByText('4')).toBeInTheDocument()
    expect(screen.getByText('Survived')).toBeInTheDocument()
    expect(screen.getByText('12s')).toBeInTheDocument()
  })

  it('Play again returns to the Start sheet with the game idle', async () => {
    await renderStarted()
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().isGameOver).toBe(false)
    expect(stubGame.getState().score).toBe(0)
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })

  it('Escape and backdrop never dismiss the mandatory Start sheet', () => {
    render(<SnakeScreen signedIn={false} />)
    const dialog = sheetDialog()
    expect(dialog.open).toBe(true)

    // jsdom does not synthesize 'cancel' from Escape; dispatch the native
    // event the browser would fire.
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    fireEvent.click(dialog)

    expect(dialog.open).toBe(true)
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument()
  })

  it('the D-pad is disabled unless running and unobscured, and steers', async () => {
    render(<SnakeScreen signedIn={false} />)
    const left = screen.getByRole('button', { name: 'Left' })
    expect(left).toBeDisabled()

    await waitFor(() => {
      expect(initSnakeGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    // Still idle with the Start sheet open: disabled.
    expect(left).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(left).toBeEnabled()
    fireEvent.pointerDown(left, {
      pointerId: 1,
    })
    expect(stubGame.changeDirection).toHaveBeenCalledWith('left')
    fireEvent.pointerUp(left, {
      pointerId: 1,
    })

    // Obscured by the Pause sheet (and not running): disabled again.
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(true)
    })
    expect(left).toBeDisabled()
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(initSnakeGameFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect((window as WindowWithSnakeGame).snakeGame).toBeUndefined()
    // Session adapter events and any initializer listeners are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('score-update')).toBe(0)
  })

  it('wires exactly one end listener while mounted (single toast owner)', async () => {
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(initSnakeGameFrameworkMock).toHaveBeenCalledTimes(1)
    })
    // The session adapter owns the only 'end' listener the island creates;
    // the toast forwarder is attached once inside the real initializer
    // (asserted there), never duplicated on the island side.
    expect(stubGame.listenerCount('end')).toBe(1)
  })

  it('the Records tool opens the Records sheet from active play and Back resumes', async () => {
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
    expect(boardHost()).toHaveFocus()
  })

  it("the Start sheet's Records opens the Records sheet and Back returns to Start", async () => {
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'Records' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument()
  })

  it('guest: sign-in prompt in Records and the private best is never fetched', async () => {
    render(<SnakeScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()
    expect(recordsClient.getLeaderboard).not.toHaveBeenCalled()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    // Guest: public leaderboard + sign-in prompt, no Personal best block.
    await waitFor(() => {
      expect(recordsClient.getLeaderboard).toHaveBeenCalledTimes(1)
    })
    expect(
      screen
        .getByRole('link', { name: 'Sign in to track your personal best' })
        .getAttribute('href')
    ).toBe('/login')
    expect(screen.queryByText('Personal best')).not.toBeInTheDocument()
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()
  })

  it('the public leaderboard fetches only while the Records sheet is open', async () => {
    await renderStarted()
    expect(recordsClient.getLeaderboard).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(recordsClient.getLeaderboard).toHaveBeenCalledTimes(1)
    })
    // Exactly {gameId, limit} — the unscoped game-filtered query.
    expect(recordsClient.getLeaderboard.mock.calls[0][0]).toEqual({
      gameId: 'snake',
      limit: 10,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    // Closing Records disables the leaderboard; reopening fetches again.
    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(recordsClient.getLeaderboard).toHaveBeenCalledTimes(2)
    })
  })

  it('signed-in Start shows the known best, or — when unavailable (even with cached data)', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 120 })
      .mockRejectedValue(new Error('offline'))
    render(<SnakeScreen signedIn />)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledWith('snake')
      expect(screen.getByText('Best · 120')).toBeInTheDocument()
    })

    // A failed refresh keeps the stale 120 visible in Records (with its
    // error) — but Start must not present it as current: '—'.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(
        screen.getByText('Could not load your best score.')
      ).toBeInTheDocument()
    })
    expect(screen.getByText('120')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByText('Best · —')).toBeInTheDocument()
  })

  it('a settled save refreshes once and the next Start captures the fresh best', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: null }) // initial: no record yet
      .mockResolvedValue({ bestScore: 5 }) // settle refresh: save landed
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · —')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    // Baseline 1: the resolved null is a known no-record.
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: { bestScore: null } })
    )

    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // The save settles: the wrapped submitter's settle event fires the
    // ONE authoritative refresh.
    await dispatchSnakeSettled(5)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })

    // Play again AFTER settlement: no extra refresh, no stale mark.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    // The Start sheet shows the refreshed best, proving the fresh data
    // landed before the next capture.
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    // Baseline 2 comes from the fresh (settled) data, not the stale null.
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ data: { bestScore: 5 } })
    )
  })

  it('refreshes records once when the save settles and once on Records entry', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 5 })
    await renderStarted(true)

    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(1)
    expect(recordsClient.getLeaderboard).not.toHaveBeenCalled()

    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // The settle report (cetus:score-settled from the wrapped submitter)
    // fires exactly one refresh...
    await dispatchSnakeSettled(5)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    // ...whose leaderboard half stays inert while Records is closed.
    expect(recordsClient.getLeaderboard).not.toHaveBeenCalled()

    // Records entry from Results: second refresh + first leaderboard fetch.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
      expect(recordsClient.getLeaderboard).toHaveBeenCalledTimes(1)
    })
  })

  it('captures the pre-run best baseline at Start — never again on refresh', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 120')).toBeInTheDocument()
    })
    const startSpy = vi.spyOn(stubGame, 'start')

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // Captured exactly once, BEFORE the game starts, from the resolved best.
    expect(captureBestBaselineMock).toHaveBeenCalledTimes(1)
    expect(captureBestBaselineMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { bestScore: 120 },
        loading: false,
        error: null,
      })
    )
    expect(captureBestBaselineMock.mock.invocationCallOrder[0]).toBeLessThan(
      startSpy.mock.invocationCallOrder[0]
    )

    // Settle refresh + Records entry refresh the data but never re-capture.
    stubGame.addScore(5, 'test')
    await stubGame.end()
    await dispatchSnakeSettled(5)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    expect(captureBestBaselineMock).toHaveBeenCalledTimes(1)
  })

  it('a thrown start keeps the Start sheet with a Retry that restarts cleanly', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 5 })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      throw new Error('start failed')
    })

    fireEvent.click(startButton)

    // No `started` send: the Start sheet stays open with the recovery.
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()

    // Retry (the once-mock is consumed → the real start): running, sheet
    // closed, board focused.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(boardHost()).toHaveFocus()
    })
    expect(stubGame.getState().isActive).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Retry resets a half-started run even when the failed start emitted no event', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 5 })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    const startSpy = vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      // BaseGame marks the run active BEFORE the throwing step (e.g. the
      // timer start) and this failure emits NO event — the session's
      // cached snapshot still reports idle, so recovery cannot probe it
      // and must reset unconditionally.
      const gameInternals = stubGame as unknown as {
        state: BaseGameState
      }
      gameInternals.state.isActive = true
      gameInternals.state.gameStarted = true
      throw new Error('timer start failed')
    })
    const resetSpy = vi.spyOn(stubGame, 'reset')

    fireEvent.click(startButton)

    expect(startSpy.mock.calls).toHaveLength(1)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    // C2: EVERY attempt resets first (not only after a failed one) — the
    // first attempt's reset ran before the throwing start.
    expect(resetSpy.mock.calls).toHaveLength(1)

    // Retry: reset again, then a clean start — running, sheet closed,
    // board focused.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(resetSpy.mock.calls).toHaveLength(2)
    expect(stubGame.getState().isActive).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(boardHost()).toHaveFocus()
  })

  it('signed-in first qualifying saved run: No previous best + New best + Score saved', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: null })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · —')).toBeInTheDocument()
    })
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // The line re-renders when the SAME run's save settles pending → saved.
    await waitFor(() => {
      expect(screen.getByText('Score saved')).toBeInTheDocument()
    })
    expect(screen.getByText('Previous best')).toBeInTheDocument()
    expect(document.querySelector('.std-record-value')?.textContent).toBe(
      'None'
    )
    expect(screen.getByText('New best')).toBeInTheDocument()
  })

  it('signed-in with a higher known best: previous best shown, no New best', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 120')).toBeInTheDocument()
    })
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await waitFor(() => {
      expect(screen.getByText('Score saved')).toBeInTheDocument()
    })
    expect(screen.getByText('Previous best')).toBeInTheDocument()
    expect(document.querySelector('.std-record-value')?.textContent).toBe('120')
    expect(screen.queryByText('New best')).not.toBeInTheDocument()
  })

  it('guest run: value — and never New best', async () => {
    submitScoreMock.mockResolvedValueOnce({
      success: false,
      code: 'UNAUTHENTICATED',
    })
    await renderStarted(false)
    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.querySelector('.std-record-value')?.textContent).toBe('—')
    expect(screen.queryByText('New best')).not.toBeInTheDocument()
  })

  it('stale-marked unknown baseline: a saved positive score still never shows New best', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score keeps the mark
      .mockResolvedValue({ bestScore: 30 }) // run 2 settle: clears the mark
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // Run 1 stalls pending, Play again marks the best stale.
    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    // Run 2 captures an UNKNOWN baseline (the stale mark) and saves.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await waitFor(() => {
      expect(screen.getByText('Score saved')).toBeInTheDocument()
    })
    // The line keeps the pre-run unknown baseline even though the settle
    // refresh cleared the mark and returned a fresh best.
    expect(document.querySelector('.std-record-value')?.textContent).toBe('—')
    expect(screen.queryByText('New best')).not.toBeInTheDocument()
  })

  it('guest run: sign-in prompt instead of a failure, result stays visible', async () => {
    submitScoreMock.mockResolvedValueOnce({
      success: false,
      code: 'UNAUTHENTICATED',
    })
    await renderStarted(false)
    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    const prompt = screen.getByRole('link', {
      name: 'Sign in to save your scores',
    })
    expect(prompt).toHaveAttribute('href', '/login')
    // A prompt, not a failure alert: no error styling anywhere.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/not saved/i)).not.toBeInTheDocument()
    // The result itself is never hidden for the save failure.
    expect(document.querySelector('#final-score')?.textContent).toBe('5')
    expect(screen.getByText('Final length')).toBeInTheDocument()
    expect(screen.getByText('Food eaten')).toBeInTheDocument()
    expect(screen.getByText('Survived')).toBeInTheDocument()
  })

  it('signed-in failed save with a transport code: Score not saved — network error', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    submitScoreMock.mockResolvedValueOnce({
      success: false,
      code: 'NETWORK_ERROR',
    })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    // The session commits a tick after init resolves — the button is
    // disabled until then, so wait for enabled (renderStarted's race
    // fix) instead of clicking the bare element.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    stubGame.addScore(5, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(
      screen.getByText('Score not saved — network error')
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Sign in to save your scores' })
    ).not.toBeInTheDocument()
    expect(document.querySelector('#final-score')?.textContent).toBe('5')
  })

  it('a stalled save shows the neutral Saving score… line', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: null })
    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    // Same readiness wait as renderStarted: the button stays disabled
    // until the session commits, and a dropped click only times out.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    stubGame.addScore(5, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(screen.getByText('Saving score…')).toBeInTheDocument()
    expect(screen.queryByText('Score saved')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a post-submit best refresh does not change the previous-best line', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValue({ bestScore: 30 }) // settle refresh
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    stubGame.addScore(20, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await dispatchSnakeSettled(20)
    await waitFor(() => {
      expect(screen.getByText('Score saved')).toBeInTheDocument()
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    // Let the settle refresh land: the hook updates, the line does not —
    // it keeps the immutable pre-run baseline.
    await act(async () => {})
    expect(screen.getByText('Previous best')).toBeInTheDocument()
    expect(document.querySelector('.std-record-value')?.textContent).toBe('5')
    expect(screen.getByText('New best')).toBeInTheDocument()
  })

  it('a save settling after Play again never reopens Results', async () => {
    let resolveStalledSave!: (value: { success: boolean }) => void
    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean }>(resolve => {
          resolveStalledSave = resolve
        })
    )
    await renderStarted(false)
    stubGame.addScore(5, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(screen.getByText('Saving score…')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    // The stalled save settles now: the structured end belongs to the
    // superseded run (stale runId) — Results must stay closed.
    await act(async () => {
      resolveStalledSave({ success: true })
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Run complete' })
    ).not.toBeInTheDocument()
  })
})
