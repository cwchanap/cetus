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

// Spy wrapper around the real captureBestBaseline: the island calls it in
// its Start handler; the spy proves the call order and argument without
// changing behavior.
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
          getResult?: () => {
            score: number
            saveStatus?: string
            stats?: { maxLength?: number }
          } | null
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
    // Detached clone per call: a debug caller gets a fresh object —
    // including nested stats — and cannot mutate the cached result the
    // app reads for Results.
    const first = handle?.getResult?.()
    expect(handle?.getResult?.()).not.toBe(first)
    expect(first?.stats).not.toBe(handle?.getResult?.()?.stats)
    if (first?.stats) {
      first.stats.maxLength = 999
    }
    expect(handle?.getResult?.()?.stats?.maxLength).toBe(7)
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
    // 'Best · —' is ALSO the initial/loading display, so it cannot
    // prove the null resolved: hold the first request, wait for an
    // enabled Start, then resolve it explicitly before clicking.
    let resolveBest!: (value: { bestScore: number | null }) => void
    recordsClient.getBestScore
      .mockImplementationOnce(
        () =>
          new Promise<{ bestScore: number | null }>(resolve => {
            resolveBest = resolve
          })
      ) // initial: no record yet (held until resolved below)
      .mockResolvedValue({ bestScore: 5 }) // settle refresh: save landed
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(startButton).toBeEnabled()
    })
    await act(async () => {
      resolveBest({ bestScore: null })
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
    // The save settles ('saved'): exactly one refresh.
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

  it('Play again during a pending save refreshes best-effort and forces the next baseline unknown', async () => {
    let resolveBestRefresh!: (value: { bestScore: number }) => void
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 })
      .mockImplementationOnce(
        () =>
          new Promise<{ bestScore: number }>(resolve => {
            resolveBestRefresh = resolve
          })
      )
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: { bestScore: 5 } })
    )

    // Stalled save: the run finishes provisionally ('pending') and the
    // structured end never arrives. The best-effort refresh below is
    // stalled too, so the stale mark cannot clear early.
    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(5, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    // Play again mid-save: the settle event will never arrive, so the
    // reset itself refreshes best-effort and marks the best stale.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)

    // The next Start must NOT trust the possibly-outdated cached best:
    // the stale mark makes the baseline capture see null ('unknown').
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
    expect(stubGame.getState().isActive).toBe(true)

    // A later successful best refresh clears the mark: the run's next
    // capture trusts the fresh data again.
    await act(async () => {
      resolveBestRefresh({ bestScore: 7 })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    await waitFor(() => {
      expect(screen.getByText('Best · 7')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(captureBestBaselineMock).toHaveBeenCalledTimes(3)
      expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ data: { bestScore: 7 } })
      )
    })
  })

  it('Play again during a pending ZERO-score save tracks it (refresh fires, next baseline unknown)', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: null })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: { bestScore: null } })
    )

    // Zero-score run with a stalled save, reset mid-save: the 0-save IS
    // tracked (it commits as { bestScore: 0 }), so the best-effort
    // refresh fires and the freshness mark hides the verdict.
    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)

    // The next baseline is unknown while the 0-save is outstanding —
    // never a false known-no-record capture from the pre-commit null.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
  })

  // Fast GET / slow POST (re-review finding): the reset refresh lands
  // BEFORE the POST commits and returns the old, lower score — the
  // reference-free stale mark must survive it and only clear once a
  // refresh reaches the pending score.
  it('fast GET / slow POST: the stale mark survives the stale reset refresh and clears on a later qualifying refresh', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial: best 5
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: POST uncommitted — OLD score
      .mockResolvedValue({ bestScore: 30 }) // settle refresh after run 2: committed
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: { bestScore: 5 } })
    )

    // Slow POST: run 1 finishes provisionally and never settles.
    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    // Play again mid-save: the reset refresh resolves with the old 5
    // (< the pending 20) — the mark STAYS, Start shows '—'.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {}) // let the reset refresh resolve
    await waitFor(() => {
      expect(screen.getByText('Best · —')).toBeInTheDocument()
    })

    // Start with the mark set: the baseline capture sees null ('unknown').
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)

    // Run 2 saves and settles normally: the settle refresh returns the
    // committed 30 (≥ the pending 20) — the mark clears and the next
    // baseline is known again.
    stubGame.addScore(30, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {}) // let the settle refresh resolve + clear
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByText('Best · 30')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ data: { bestScore: 30 } })
      )
    })
  })

  // Fast reset-refresh resolution (re-review round 4, renamed to what
  // it proves): the hook fetches inside an effect, so the pending render
  // always commits before the promise's microtask — a one-render batch
  // of loading+success is NOT reachable from a test. What this pins
  // instead: the identity-based judgment (lastJudgedRef) clears the
  // mark from the qualifying value of the reset refresh itself — no
  // observed loading render and no later refresh is needed.
  it('the reset refresh resolving with a qualifying score clears the mark — no later refresh needed', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 30 }) // reset refresh: the GET raced past the committed write
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    // Play again mid-save: the reset refresh resolves with the
    // committed 30 (≥ the pending 20) — the mark clears from that value
    // alone and Start trusts it (the judgment never waits for a later
    // refresh).
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByText('Best · 30')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ data: { bestScore: 30 } })
    )
  })

  // Records entry + failing refresh (re-review): the mark survives a
  // FAILED entry refresh — and a later SUCCESSFUL Retry below the
  // pending score must NOT clear it either: that fetch may predate the
  // pending POST's commit, so Records data is never trusted evidence
  // while a higher save is still in flight.
  it('Records entry with a failed refresh keeps the mark even after a Retry succeeds below the pending score', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockRejectedValueOnce(new Error('offline')) // Records-entry refresh FAILS
      .mockResolvedValueOnce({ bestScore: 5 }) // Retry resolves: authoritative old 5
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'snake',
      gameName: 'Snake',
      leaderboard: [],
    })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {}) // let the reset refresh resolve (old 5 — kept)
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Records entry; the entry refresh FAILS: the error shows next to
    // the stale value and the mark must stay.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(
        screen.getByText('Could not load your best score.')
      ).toBeInTheDocument()
    })

    // Retry resolves with the old 5 — below the pending 20 and fetched
    // while the save is STILL pending (its promise never settles in
    // this test), so the resolution proves nothing about the eventual
    // committed best: the mark must STAY.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    expect(
      screen.queryByText('Could not load your best score.')
    ).not.toBeInTheDocument()

    // Back to Start: still '—', and the next capture stays unknown.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByText('Best · —')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
  })

  // Leaving Records after a FAILED entry refresh: a later ordinary
  // refresh returning a below-threshold score must keep the mark — no
  // Records visit ever trusts a below-threshold resolution while the
  // higher save is pending.
  it('leaving Records after a failed entry refresh — a later below-threshold refresh keeps the mark', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockRejectedValueOnce(new Error('offline')) // Records-entry refresh FAILS
      .mockResolvedValueOnce({ bestScore: 7 }) // run 2 settle: ordinary refresh, 7 < 20
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // Run 1: pending 20, reset mid-save — the mark is set.
    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {}) // let the reset refresh resolve (old 5 — kept)
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Records entry; the entry refresh FAILS.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(
        screen.getByText('Could not load your best score.')
      ).toBeInTheDocument()
    })

    // Leave WITHOUT a successful resolution.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Run 2 settles normally: its settle refresh returns 7 < the
    // pending 20 — the mark must stay.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
    stubGame.addScore(4, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {}) // let the settle refresh resolve + judge
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByText('Best · —')).toBeInTheDocument()
    })

    // The capture still sees null: the mark is intact.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(3, null)
  })

  // Overlap: Back and a below-threshold resolved best land in the SAME
  // committed render — the below-threshold refresh keeps the mark
  // regardless of which sheet was open when it resolved.
  it('Back and a below-threshold resolution in the same render keep the mark', async () => {
    let resolveEntryRefresh: (value: { bestScore: number }) => void = () => {}
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockImplementationOnce(
        () =>
          new Promise<{ bestScore: number }>(resolve => {
            resolveEntryRefresh = resolve
          })
      ) // Records-entry refresh HELD until the act below
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'snake',
      gameName: 'Snake',
      leaderboard: [],
    })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {}) // let the reset refresh resolve (old 5 — kept)
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Records entry; the entry refresh is HELD.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })

    // One committed render carries BOTH the below-threshold resolution
    // and the sheet change (Back): resolving the held refresh schedules
    // the hook's setResult microtask first; the queued Back click runs
    // right after it, with the data update already pending on the fiber.
    const back = screen.getByRole('button', { name: 'Back' })
    await act(async () => {
      resolveEntryRefresh({ bestScore: 7 })
      queueMicrotask(() => back.click())
    })

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    // The below-threshold refresh must NOT clear the mark.
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // The capture still sees null: the mark is intact.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
  })

  // Second pending replay (re-review): the threshold is the MAX over all
  // pending replays — 20 then 3 stays 20 (a GET returning 5 keeps the
  // mark; one returning 20 clears it).
  it('a second pending replay keeps the MAX threshold (20 then 3 → 20)', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh after PA1: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh after PA2: old score
      .mockResolvedValueOnce({ bestScore: 5 }) // settle of run 3: 5 < 20 — keeps the mark
      .mockResolvedValue({ bestScore: 20 }) // settle of run 4: 20 ≥ 20 — clears
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    // Run 1: pending 20, reset mid-save.
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {})
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Run 2: pending only 3 — the threshold must STAY 20.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(3, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {})
    // The reset refresh returned 5: below the MAX 20 — had the second
    // pending replay lowered the threshold to 3, the mark would be gone.
    expect(screen.getByText('Best · —')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(3, null)

    // Run 3 settles normally: its GET also returns 5 < 20 — kept.
    stubGame.addScore(4, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Run 4: the mark is still set, so the capture stays unknown...
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(4, null)
    // ...and its settled GET returns 20 ≥ 20 — the mark clears.
    stubGame.addScore(25, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(5)
    })
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByText('Best · 20')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
        5,
        expect.objectContaining({ data: { bestScore: 20 } })
      )
    })
  })

  it('a refresh returning a smaller best keeps the stale mark (the pending save may still land higher)', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score
      .mockResolvedValue({ bestScore: 3 }) // settle refresh: SMALLER than the pending 20
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)

    // Run 2 settles, but its settle refresh returns 3 < 20: the mark
    // stays — Start keeps refusing the resolved number.
    stubGame.addScore(3, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {}) // let the settle refresh resolve
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    // Resolved 3 is on the table, but the pending 20 outranks it.
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(captureBestBaselineMock).toHaveBeenNthCalledWith(3, null)
    })
  })

  it('Records entry does NOT clear the stale mark below the pending score', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: old score (POST uncommitted)
      .mockResolvedValue({ bestScore: 5 }) // Records-entry refresh: still the old value
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'snake',
      gameName: 'Snake',
      leaderboard: [],
    })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {}) // let the reset refresh resolve
    await waitFor(() => {
      expect(screen.getByText('Best · —')).toBeInTheDocument()
    })

    // Entering Records re-shows the server state as of the fetch (still
    // the old 5 — the POST is slow and may commit AFTER this fetch), so
    // its RESOLVED data must NOT clear the mark.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {}) // let the entry refresh resolve
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    // The mark survives the Records visit: Start still refuses the
    // possibly-outdated value and the capture stays unknown.
    expect(screen.getByText('Best · —')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
    })
  })

  // Superseded settlement (re-review): run 1's save is still pending
  // when the player replays into run 2; when it finally commits, the
  // adapter drops its structured end — SnakeScreen must still refresh
  // records (without reopening Results) so the mark clears against the
  // committed best instead of poisoning later baselines.
  it('a superseded run settling refreshes records and clears the mark — Results never reopens', async () => {
    let releaseSave!: (value: { success: boolean }) => void
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: POST uncommitted
      .mockResolvedValue({ bestScore: 20 }) // post-settle refreshes: committed
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: { bestScore: 5 } })
    )

    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean }>(resolve => {
          releaseSave = resolve
        })
    )
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {}) // reset refresh resolves (old 5 — kept)
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Run 2 starts while run 1's POST is still in flight.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)

    // The superseded save commits: records refresh (call 3), the mark
    // clears against the committed 20, and Results does NOT reopen.
    await act(async () => {
      releaseSave({ success: true })
    })
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    expect(sheetDialog().open).toBe(false)

    // Run 2 finishes and settles normally; Play again keeps the
    // committed best and the next capture trusts it.
    stubGame.addScore(4, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByText('Best · 20')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ data: { bestScore: 20 } })
      )
    })
  })

  it('a superseded run whose save FAILED clears the mark and refreshes the authoritative best', async () => {
    let releaseSave!: (value: { success: boolean; code?: string }) => void
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // reset refresh: POST uncommitted
      .mockResolvedValue({ bestScore: 5 }) // post-settle refreshes: still 5 (save failed)
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean; code?: string }>(resolve => {
          releaseSave = resolve
        })
    )
    stubGame.addScore(20, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {})

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)

    // The superseded save fails: its score will never land, so the
    // mark clears and records refresh to the authoritative 5.
    await act(async () => {
      releaseSave({ success: false, code: 'NETWORK_ERROR' })
    })
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })

    stubGame.addScore(3, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ data: { bestScore: 5 } })
      )
    })
  })

  // Overlapping pending saves (re-review): run 1's 50 and run 2's 40 are
  // both pending when run 1's save FAILS. Dropping only run 1 keeps the
  // mark at 40 (and the settle listener attached) until run 2 settles —
  // clearing outright would let run 3 trust the old best of 5 and later
  // flaunt a false "New best" for 20.
  it('a failed maximum pending save keeps the mark until the lower pending save settles', async () => {
    let releaseFirst!: (value: { success: boolean; code?: string }) => void
    let releaseSecond!: (value: { success: boolean }) => void
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 }) // initial
      .mockResolvedValueOnce({ bestScore: 5 }) // PA1 reset refresh
      .mockResolvedValueOnce({ bestScore: 5 }) // PA2 reset refresh
      .mockResolvedValueOnce({ bestScore: 5 }) // run-1 failure refresh: 5 < 40
      .mockResolvedValue({ bestScore: 40 }) // run-2 settle + later refreshes
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    // Run 1: pending 50, reset mid-save.
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean; code?: string }>(resolve => {
          releaseFirst = resolve
        })
    )
    stubGame.addScore(50, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    })
    await act(async () => {})
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Run 2: pending 40, reset mid-save — both saves now outstanding.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean }>(resolve => {
          releaseSecond = resolve
        })
    )
    stubGame.addScore(40, 'test')
    void stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(3)
    })
    await act(async () => {})

    // Run 1's save fails: its 50 will never land, but run 2's 40 is
    // still pending — the mark survives at 40.
    await act(async () => {
      releaseFirst({ success: false, code: 'NETWORK_ERROR' })
    })
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(4)
    })
    await act(async () => {})
    expect(screen.getByText('Best · —')).toBeInTheDocument()

    // Run 3 starts under the surviving mark: baseline stays unknown.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(3, null)

    // Run 2's save commits: the still-attached listener refreshes
    // records (call 5) and the committed 40 clears the mark.
    await act(async () => {
      releaseSecond({ success: true })
    })
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledTimes(5)
    })
    await act(async () => {})

    // Run 3 settles at 20 against the unknown baseline: never New best.
    stubGame.addScore(20, 'test')
    await stubGame.end()
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(screen.queryByText('New best')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(screen.getByText('Best · 40')).toBeInTheDocument()
    })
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
    // The save settle ('pending' → 'saved') fires exactly one refresh...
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

  it('a failed start resets a half-started run even when it emitted no event', async () => {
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
    expect(stubGame.getState().isActive).toBe(false)
    // C2: EVERY attempt resets first (not only after a failed one) — the
    // first attempt's reset ran before the throwing start, and the catch
    // resets again so a half-started run cannot keep playing.
    expect(resetSpy.mock.calls).toHaveLength(2)

    // Retry: reset again, then a clean start — running, sheet closed,
    // board focused.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(resetSpy.mock.calls).toHaveLength(3)
    expect(stubGame.getState().isActive).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(boardHost()).toHaveFocus()
  })

  it('a start that throws after emitting start is rolled back to idle with Retry visible', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 5 })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
    })

    // BaseGame emits `start` (the session adapter reconciles to running)
    // BEFORE invoking the step that throws — a listener registered after
    // the session's reproduces that ordering exactly: the adapter sees
    // the event first, then this listener throws out of start().
    const throwAfterStart = () => {
      stubGame.off('start', throwAfterStart)
      throw new Error('post-start failed')
    }
    stubGame.on('start', throwAfterStart)
    const resetSpy = vi.spyOn(stubGame, 'reset')

    fireEvent.click(startButton)

    // The catch-path reset ends the half-started run idle: the sheet
    // reconciles back to Start with its Retry instead of hiding behind
    // the board while the broken run keeps playing.
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(stubGame.getState().isActive).toBe(false)
    // Leading reset + catch-path recovery reset.
    expect(resetSpy.mock.calls).toHaveLength(2)

    // Retry: reset again, then a clean start — running, sheet closed.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(resetSpy.mock.calls).toHaveLength(3)
    expect(stubGame.getState().isActive).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(boardHost()).toHaveFocus()
  })

  it('signed-in first qualifying saved run: No previous best + New best + Score saved', async () => {
    // Same held-first-request gate as the settled-save test above:
    // 'Best · —' alone would also pass while loading (baseline would
    // capture 'unknown', not the resolved null this scenario needs).
    let resolveBest!: (value: { bestScore: number | null }) => void
    recordsClient.getBestScore
      .mockImplementationOnce(
        () =>
          new Promise<{ bestScore: number | null }>(resolve => {
            resolveBest = resolve
          })
      )
      .mockResolvedValue({ bestScore: null })
    render(<SnakeScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(startButton).toBeEnabled()
    })
    await act(async () => {
      resolveBest({ bestScore: null })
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
