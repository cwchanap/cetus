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

const { mountMock, recordsClient, captureBestBaselineMock } = vi.hoisted(
  () => ({
    mountMock: vi.fn(),
    recordsClient: {
      getBestScore: vi.fn(),
      getLeaderboard: vi.fn(),
    },
    captureBestBaselineMock: vi.fn(),
  })
)

vi.mock('@/lib/games/bubble-shooter/controller', () => ({
  mount: mountMock,
}))

vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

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

import BubbleShooterScreen from './BubbleShooterScreen'

interface StubBubbleState extends BaseGameState {
  bubblesPopped: number
  largestCombo: number
}

class StubBubbleGame extends BaseGame<
  BaseGameState,
  BaseGameConfig,
  BaseGameStats
> {
  createInitialState(): BaseGameState {
    const state: StubBubbleState = {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      bubblesPopped: 0,
      largestCombo: 0,
    }
    return state
  }

  update(): void {}
  render(): void {}
  cleanup(): void {}

  getGameStats(): BaseGameStats {
    const state = this.state as StubBubbleState
    return {
      finalScore: state.score,
      timeElapsed: 10,
      gameCompleted: state.isGameOver,
      bubblesPopped: state.bubblesPopped,
      shotsFired: 8,
      successfulShots: 7,
      accuracy: 87.5,
      largestCombo: state.largestCombo,
    } as BaseGameStats
  }

  onGameStartCount = 0
  protected override onGameStart(): void {
    this.onGameStartCount += 1
  }

  setProgress(bubblesPopped: number, largestCombo: number): void {
    const state = this.state as StubBubbleState
    state.bubblesPopped = bubblesPopped
    state.largestCombo = largestCombo
    this.emit('state-change')
  }
}

interface FakeHandle {
  game: StubBubbleGame
  renderer: { getApp: () => { canvas: HTMLCanvasElement } }
  cleanup: Mock
  restart: () => void
  getState: () => BaseGameState
  endGame: () => Promise<void>
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

function boardHost(): HTMLElement {
  const host = document.getElementById('game-container')
  if (!host) {
    throw new Error('board host missing')
  }
  return host
}

describe('BubbleShooterScreen', () => {
  let stubGame: StubBubbleGame
  let handle: FakeHandle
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
    stubGame = new StubBubbleGame(GameID.BUBBLE_SHOOTER, {
      duration: Number.MAX_SAFE_INTEGER,
      pausable: true,
      resettable: true,
      submitScore: submitScoreMock,
    })
    cleanupMock = vi.fn()
    const canvas = document.createElement('canvas')
    handle = {
      game: stubGame,
      renderer: { getApp: () => ({ canvas }) },
      cleanup: cleanupMock,
      restart: () => stubGame.reset(),
      getState: () => stubGame.getState(),
      endGame: () => stubGame.end(),
    }
    mountMock.mockImplementation(
      async (host: HTMLElement, signal: AbortSignal) => {
        host.appendChild(canvas)
        let cleaned = false
        signal.addEventListener(
          'abort',
          () => {
            if (!cleaned) {
              cleaned = true
              handle.cleanup()
            }
          },
          { once: true }
        )
        return handle
      }
    )
  })

  afterEach(() => {
    stubGame?.destroy()
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  async function renderStarted(signedIn = false) {
    const view = render(<BubbleShooterScreen signedIn={signedIn} />)
    await waitFor(() => {
      expect(mountMock).toHaveBeenCalledTimes(1)
    })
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

  it('mounts controller on the portrait board host with boardAspect and the dock previews', async () => {
    render(<BubbleShooterScreen signedIn={false} />)

    expect(boardHost().className).toContain('std-board-host')
    expect(boardHost().style.getPropertyValue('--std-board-aspect')).toBe(
      '0.75'
    )
    expect(sheetDialog().open).toBe(true)
    expect(
      screen.getByRole('heading', { level: 2, name: 'Bubble Shooter' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => expect(mountMock).toHaveBeenCalledTimes(1))
    const [host, signal] = mountMock.mock.calls[0]
    expect(host).toBe(boardHost())
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal.aborted).toBe(false)

    const dock = document.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    expect(dock?.className).not.toContain('std-dock-touch-only')
    expect(document.querySelector('#current-bubble')).not.toBeNull()
    expect(document.querySelector('#next-bubble')).not.toBeNull()
    expect(document.querySelector('#game-container canvas')).not.toBeNull()
    expect(document.querySelector('.std-hint')?.previousElementSibling).toBe(
      dock
    )
  })

  it('keeps the three Start rules config-derived and omits retired gauge markup', async () => {
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(document.querySelector('[data-game-sheet]')).toHaveTextContent(
      '5 shots'
    )
    expect(document.querySelector('#colony-gauge')).toBeNull()
    expect(document.querySelector('#gauge-fill')).toBeNull()
    expect(document.querySelector('#gauge-label')).toBeNull()
  })

  it('Start closes the dialog, focuses the board host and runs', async () => {
    await renderStarted()
    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().gameStarted).toBe(true)
    expect(boardHost()).toHaveFocus()
    expect(screen.getByText('Score')).toBeInTheDocument()
    expect(screen.getByText('Released')).toBeInTheDocument()
    expect(screen.getByText('Chain')).toBeInTheDocument()
    expect(screen.getByText('Best')).toBeInTheDocument()
    expect(document.getElementById('bubble-best')?.textContent).toBe('—')
    expect(document.getElementById('end-btn')).not.toBeNull()
    expect(document.getElementById('pause-btn')).not.toBeNull()
  })

  it('keeps the board host and canvas identity across HUD updates and sheets', async () => {
    await renderStarted()
    const host = boardHost()
    const canvas = host.querySelector('canvas')
    expect(canvas).not.toBeNull()

    act(() => {
      stubGame.addScore(30, 'test')
      stubGame.setProgress(7, 3)
    })
    await waitFor(() => {
      expect(document.getElementById('score')?.textContent).toBe('30')
      expect(document.getElementById('bubbles-popped')?.textContent).toBe('7')
      expect(document.getElementById('largest-combo')?.textContent).toContain(
        '3'
      )
    })
    expect(boardHost()).toBe(host)
    expect(host.querySelector('canvas')).toBe(canvas)
    expect(mountMock).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(boardHost()).toBe(host)
    expect(host.querySelector('canvas')).toBe(canvas)
  })

  it('a rapid double click on Start is accepted once', async () => {
    await renderStarted()
    // restart to Start then double click in one batch (S2 guard)
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    const startsBefore = stubGame.onGameStartCount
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
    expect(stubGame.onGameStartCount).toBe(startsBefore + 1)
    expect(stubGame.getState().isActive).toBe(true)
  })

  it('End dive ends the run; Results shows game stats fields and Play again returns to Start', async () => {
    await renderStarted()
    act(() => {
      stubGame.addScore(90, 'test')
      stubGame.setProgress(9, 4)
    })
    fireEvent.click(screen.getByRole('button', { name: 'End dive' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.getElementById('final-score')?.textContent).toBe('90')
    const results = within(sheetDialog())
    expect(results.getByText('Orbs released')).toBeInTheDocument()
    expect(results.getByText('Largest chain')).toBeInTheDocument()
    expect(results.getByText('Accuracy')).toBeInTheDocument()
    expect(results.getByText('9')).toBeInTheDocument()
    expect(results.getByText('×4')).toBeInTheDocument()
    expect(results.getByText('88%')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().isGameOver).toBe(false)
    expect(stubGame.getState().score).toBe(0)
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })

  it('pauses a live run when a reward dialog opens over it, and keeps it paused after dismissal', async () => {
    await renderStarted()
    const reward = document.createElement('dialog')
    reward.setAttribute('data-cetus-reward-dialog', '')
    reward.setAttribute('open', '')
    document.body.appendChild(reward)

    act(() => {
      const before = new Event('beforetoggle')
      Object.defineProperty(before, 'newState', { value: 'open' })
      reward.dispatchEvent(before)
      reward.dispatchEvent(new Event('toggle'))
    })
    await waitFor(() => {
      expect(stubGame.getState().isPaused).toBe(true)
    })
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    // The reward owns the top layer, so the Pause sheet defers behind it.
    expect(sheetDialog().open).toBe(false)

    act(() => {
      reward.close()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(stubGame.getState().isPaused).toBe(true)
    reward.remove()
  })

  it('delayed save after replay: reward opening over the next run pauses it without stale results', async () => {
    let resolveSave!: (value: { success: boolean }) => void
    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSave = resolve
        })
    )
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    act(() => {
      stubGame.addScore(40, 'run-1')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End dive' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.getElementById('final-score')?.textContent).toBe('40')

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    act(() => {
      stubGame.addScore(10, 'run-2')
    })
    await waitFor(() => {
      expect(document.getElementById('score')?.textContent).toBe('10')
    })

    // Run 1's save settles while run 2 is live: the stale structured end must
    // not replace run 2's result or open Results.
    await act(async () => {
      resolveSave({ success: true })
    })
    await waitFor(() => {
      expect(document.getElementById('score')?.textContent).toBe('10')
    })
    expect(sheetDialog().open).toBe(false)
    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().isPaused).toBe(false)

    // When the delayed reward dialog actually opens over the live run, the
    // run pauses and stays paused after the reward closes.
    const reward = document.createElement('dialog')
    reward.setAttribute('data-cetus-reward-dialog', '')
    reward.setAttribute('open', '')
    document.body.appendChild(reward)
    act(() => {
      reward.dispatchEvent(new Event('toggle'))
    })
    await waitFor(() => {
      expect(stubGame.getState().isPaused).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    act(() => {
      reward.close()
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(stubGame.getState().isPaused).toBe(true)
    reward.remove()
  })

  it('Pause tool pauses; Resume resumes; P inside Pause resumes; Restart returns to Start without autoplay', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isPaused).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
    expect(boardHost()).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    const sheetBody = document.querySelector('.std-sheet-body')
    if (!sheetBody) {
      throw new Error('sheet body missing')
    }
    fireEvent.keyDown(sheetBody, { key: 'p' })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().gameStarted).toBe(false)
  })

  it('Help auto-pauses from play and Back resumes; Help from Start/Pause/Results returns to origin', async () => {
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(stubGame.getState().isActive).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(stubGame.getState().isPaused).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })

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
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(stubGame.getState().isPaused).toBe(true)
  })

  it('Records auto-pauses from play, returns on Back, and Records from Start returns to Start', async () => {
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(stubGame.getState().isPaused).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    })
  })

  it('guest: sign-in prompt in Records, private best never fetched, no commission section', async () => {
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()
    expect(recordsClient.getLeaderboard).not.toHaveBeenCalled()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(recordsClient.getLeaderboard).toHaveBeenCalledTimes(1)
    })
    expect(
      screen.getByRole('link', {
        name: 'Sign in to track your personal best',
      })
    ).toHaveAttribute('href', '/login')
    expect(screen.queryByText('Personal best')).not.toBeInTheDocument()
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()
    expect(screen.queryByText(/commission/i)).not.toBeInTheDocument()
  })

  it('signed-in Records opens personal best/leaderboard and no commission request', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 120 })
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'bubble_shooter',
      gameName: 'Bubble Shooter',
      leaderboard: [],
    })
    render(<BubbleShooterScreen signedIn />)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledWith('bubble_shooter')
      expect(screen.getByText('Best · 120')).toBeInTheDocument()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(recordsClient.getLeaderboard).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByText('Personal best')).toBeInTheDocument()
    expect(screen.queryByText(/commission/i)).not.toBeInTheDocument()
  })

  it('guest HUD Best comes from visit history (unknown as em dash), not a fetch', async () => {
    await renderStarted()
    expect(document.getElementById('bubble-best')?.textContent).toBe('—')
    act(() => {
      stubGame.addScore(45, 'test')
      stubGame.setProgress(4, 2)
    })
    fireEvent.click(screen.getByRole('button', { name: 'End dive' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await waitFor(() => {
      expect(document.getElementById('bubble-best')?.textContent).toBe('45')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByText('Best · 45')).toBeInTheDocument()
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()
  })

  it('records exactly one visit per run across provisional and settled results', async () => {
    let resolveSave!: (value: { success: boolean }) => void
    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSave = resolve
        })
    )
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    act(() => {
      stubGame.addScore(60, 'test')
      stubGame.setProgress(6, 2)
    })
    fireEvent.click(screen.getByRole('button', { name: 'End dive' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(document.querySelectorAll('#recent-dives li')).toHaveLength(1)
    expect(document.querySelector('#recent-dives')?.textContent).toContain(
      'Dive 1'
    )
    expect(document.querySelector('#recent-dives')?.textContent).toContain(
      '88% on target'
    )
    expect(document.querySelector('#recent-dives')?.textContent).toContain('×2')
    expect(document.querySelector('#recent-dives')?.textContent).toContain('60')

    await act(async () => {
      resolveSave({ success: true })
    })
    await waitFor(() => {
      expect(document.querySelectorAll('#recent-dives li')).toHaveLength(1)
    })
    expect(document.querySelector('#empty-log')).toBeNull()
  })

  it('captures the pre-run baseline at Start and tracks a pending save before replay', async () => {
    recordsClient.getBestScore
      .mockResolvedValueOnce({ bestScore: 5 })
      .mockImplementationOnce(
        () =>
          new Promise<{ bestScore: number }>(() => {
            // reset refresh stays in flight; stale mark hides best
          })
      )
    render(<BubbleShooterScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
      expect(startButton).toBeEnabled()
    })
    expect(document.getElementById('bubble-best')?.textContent).toBe('5')

    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: { bestScore: 5 } })
    )

    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    act(() => {
      stubGame.addScore(20, 'test')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End dive' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    await waitFor(() => {
      expect(screen.getByText('Best · —')).toBeInTheDocument()
    })
    expect(document.getElementById('bubble-best')?.textContent).toBe('—')

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(captureBestBaselineMock).toHaveBeenNthCalledWith(2, null)
  })

  it('surfaces missing handle with Retry and disposes the previous attempt on retry', async () => {
    mountMock.mockResolvedValueOnce(undefined)
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(mountMock).toHaveBeenCalledTimes(2)
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('aborts a pending dynamic import without calling the controller', async () => {
    const { unmount } = render(<BubbleShooterScreen signedIn={false} />)
    unmount()
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(mountMock).not.toHaveBeenCalled()
  })

  it('unmount aborts the controller once and disposes the session listeners', async () => {
    const { unmount } = await renderStarted()
    const [, signal] = mountMock.mock.calls[0]
    unmount()
    expect(signal.aborted).toBe(true)
    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('score-update')).toBe(0)
  })

  it('delayed mount after unmount cleans the late handle once and never installs it', async () => {
    let resolveMount!: (value: FakeHandle) => void
    let cleaned = false
    const lateCleanup = vi.fn(() => {
      cleaned = true
    })
    mountMock.mockImplementation(
      (_host: HTMLElement, signal: AbortSignal) =>
        new Promise<FakeHandle>(resolve => {
          resolveMount = value => {
            if (signal.aborted && !cleaned) {
              cleaned = true
              lateCleanup()
            }
            resolve(value)
          }
        })
    )
    const { unmount } = render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => expect(mountMock).toHaveBeenCalledTimes(1))
    const [, signal] = mountMock.mock.calls[0]
    unmount()
    expect(signal.aborted).toBe(true)

    resolveMount({ ...handle, cleanup: lateCleanup })
    await act(async () => {})
    expect(lateCleanup).toHaveBeenCalledTimes(1)
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
  })

  it('unmount during init leaves no listeners and remount starts a fresh renderer', async () => {
    let resolveMount!: (value: FakeHandle) => void
    mountMock.mockImplementationOnce(
      (_host: HTMLElement, signal: AbortSignal) =>
        new Promise<FakeHandle>(resolve => {
          resolveMount = value => {
            if (signal.aborted) {
              handle.cleanup()
            }
            resolve(value)
          }
        })
    )
    const first = render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => expect(mountMock).toHaveBeenCalledTimes(1))
    const [, firstSignal] = mountMock.mock.calls[0]
    first.unmount()
    expect(firstSignal.aborted).toBe(true)
    resolveMount(handle)
    await act(async () => {})
    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect(stubGame.listenerCount('start')).toBe(0)

    const newGame = new StubBubbleGame(GameID.BUBBLE_SHOOTER, {
      duration: Number.MAX_SAFE_INTEGER,
      pausable: true,
      resettable: true,
      submitScore: submitScoreMock,
    })
    const newHandle: FakeHandle = {
      ...handle,
      game: newGame,
      cleanup: vi.fn(),
    }
    mountMock.mockImplementationOnce(
      async (host: HTMLElement, signal: AbortSignal) => {
        const canvas = document.createElement('canvas')
        host.appendChild(canvas)
        signal.addEventListener('abort', () => newHandle.cleanup(), {
          once: true,
        })
        return newHandle
      }
    )
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => expect(mountMock).toHaveBeenCalledTimes(2))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(newGame.getState().isActive).toBe(true)
    // The first game's listeners stay gone; no stale session leaks in.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    newGame.destroy()
  })

  it('a rejected mount surfaces Retry and stays actionable', async () => {
    mountMock.mockRejectedValueOnce(new Error('boom'))
    render(<BubbleShooterScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})
