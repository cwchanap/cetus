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
import { BaseGame } from '@cetus/games'
import {
  DEFAULT_BEJEWELED_CONFIG,
  type BejeweledConfig,
  type BejeweledState,
  type BejeweledStats,
} from '@cetus/games/bejeweled/types'
import { ChallengeType } from '@cetus/shared/challenges'
import type { ChallengesResponse } from '@cetus/shared/api-dto'
import { GameID } from '@cetus/shared/games'
import { installDialogStubs } from '@/test/dialog-stubs'

const { mountMock, recordsClient } = vi.hoisted(() => ({
  mountMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
    getChallenges: vi.fn(),
  },
}))

vi.mock('@/lib/games/bejeweled/controller', () => ({
  mount: mountMock,
}))

vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import BejeweledScreen from './BejeweledScreen'

interface StubProgress {
  movesMade?: number
  combo?: number
  isAnimating?: boolean
  maxCombo?: number
  totalMatches?: number
  largestMatch?: number
}

class StubBejeweledGame extends BaseGame<
  BejeweledState,
  BejeweledConfig,
  BejeweledStats
> {
  maxCombo = 0
  largestMatch = 0
  totalMatches = 0
  onGameStartCount = 0

  createInitialState(): BejeweledState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      grid: Array.from({ length: 8 }, () =>
        Array.from({ length: 8 }, () => 'red' as const)
      ),
      rows: 8,
      cols: 8,
      selected: null,
      combo: 0,
      movesMade: 0,
      isAnimating: false,
    }
  }

  update(): void {}
  render(): void {}
  cleanup(): void {}

  protected override onGameStart(): void {
    this.onGameStartCount += 1
  }

  protected override onGameReset(): void {
    this.maxCombo = 0
    this.largestMatch = 0
    this.totalMatches = 0
  }

  getGameStats(): BejeweledStats {
    return {
      finalScore: this.state.score,
      timeElapsed: Math.max(0, this.config.duration - this.state.timeRemaining),
      gameCompleted: this.state.isGameOver,
      movesMade: this.state.movesMade,
      maxCombo: this.maxCombo,
      largestMatch: this.largestMatch,
      totalMatches: this.totalMatches,
    }
  }

  setProgress(patch: StubProgress): void {
    if (patch.movesMade !== undefined) {
      this.state.movesMade = patch.movesMade
    }
    if (patch.combo !== undefined) {
      this.state.combo = patch.combo
    }
    if (patch.isAnimating !== undefined) {
      this.state.isAnimating = patch.isAnimating
    }
    if (patch.maxCombo !== undefined) {
      this.maxCombo = patch.maxCombo
    }
    if (patch.totalMatches !== undefined) {
      this.totalMatches = patch.totalMatches
    }
    if (patch.largestMatch !== undefined) {
      this.largestMatch = patch.largestMatch
    }
    this.emit('state-change', { state: this.getState() })
  }
}

interface FakeHandle {
  game: StubBejeweledGame
  renderer: {
    getApp: () => { canvas: HTMLCanvasElement }
    cancelAnimations: Mock
  }
  cleanup: Mock
  hint: Mock
  setPreferences: Mock
  setSound: Mock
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
  const host = document.getElementById('bejeweled-container')
  if (!host) {
    throw new Error('board host missing')
  }
  return host
}

function resultStat(label: string): string | null {
  const rows = [...sheetDialog().querySelectorAll('.std-rows > div')]
  const row = rows.find(
    element => element.querySelector('dt')?.textContent === label
  )
  return row?.querySelector('dd')?.textContent ?? null
}

const CHALLENGES: ChallengesResponse = {
  challenges: [
    {
      challengeId: 'score_bejeweled_200',
      name: 'Gem Hunter',
      description: 'Score 200+ points in Bejeweled',
      icon: '💎',
      type: ChallengeType.SCORE_TARGET,
      gameId: GameID.BEJEWELED,
      targetValue: 200,
      currentValue: 50,
      xpReward: 50,
      difficulty: 'medium',
      completed: false,
      completedAt: null,
    },
    {
      challengeId: 'play_2_games',
      name: 'Warm Up',
      description: 'Play 2 games today',
      icon: '🎮',
      type: ChallengeType.PLAY_GAMES,
      gameId: undefined,
      targetValue: 2,
      currentValue: 1,
      xpReward: 30,
      difficulty: 'easy',
      completed: false,
      completedAt: null,
    },
    {
      challengeId: 'score_snake_100',
      name: 'Snake Snack',
      description: 'Score 100+ in Snake',
      icon: '🐍',
      type: ChallengeType.SCORE_TARGET,
      gameId: GameID.SNAKE,
      targetValue: 100,
      currentValue: 0,
      xpReward: 30,
      difficulty: 'easy',
      completed: false,
      completedAt: null,
    },
  ],
  xp: 120,
  level: 2,
  xpProgress: 20,
  xpToNextLevel: 80,
  streak: 1,
  resetIn: 3600,
  date: '2026-12-15',
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function bejeweledCommission(
  currentValue: number,
  completed: boolean
): ChallengesResponse {
  return {
    ...CHALLENGES,
    challenges: CHALLENGES.challenges.map(challenge =>
      challenge.challengeId === 'score_bejeweled_200'
        ? {
            ...challenge,
            currentValue,
            completed,
            completedAt: completed ? '2026-12-15T12:00:00.000Z' : null,
          }
        : challenge
    ),
  }
}

describe('BejeweledScreen', () => {
  let stubGame: StubBejeweledGame
  let handle: FakeHandle
  let cleanupMock: Mock
  let submitScoreMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    recordsClient.getChallenges.mockReset()
    restoreDialogStubs = installDialogStubs()
    submitScoreMock = vi.fn(async () => ({ success: true }))
    stubGame = new StubBejeweledGame(GameID.BEJEWELED, {
      ...DEFAULT_BEJEWELED_CONFIG,
      submitScore: submitScoreMock,
    })
    cleanupMock = vi.fn()
    const canvas = document.createElement('canvas')
    handle = {
      game: stubGame,
      renderer: { getApp: () => ({ canvas }), cancelAnimations: vi.fn() },
      cleanup: cleanupMock,
      hint: vi.fn(),
      setPreferences: vi.fn(),
      setSound: vi.fn(),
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
    const view = render(<BejeweledScreen signedIn={signedIn} />)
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

  it('mounts the controller on the square board host with an abort signal', async () => {
    render(<BejeweledScreen signedIn={false} />)

    expect(boardHost().className).toContain('std-board-host')
    expect(boardHost().style.getPropertyValue('--std-board-aspect')).toBe('1')
    expect(sheetDialog().open).toBe(true)
    expect(
      screen.getByRole('heading', { level: 2, name: 'Bejeweled' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => expect(mountMock).toHaveBeenCalledTimes(1))
    const [host, signal] = mountMock.mock.calls[0]
    expect(host).toBe(boardHost())
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal.aborted).toBe(false)
    expect(boardHost().querySelector('canvas')).not.toBeNull()
    expect(handle.setPreferences).toHaveBeenCalledWith('swift', false, false)
    expect(handle.setSound).toHaveBeenCalledWith(true)
  })

  it('keeps three Start rules and reachable Help / Records on Start', async () => {
    render(<BejeweledScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    const startSheet = within(sheetDialog())
    expect(startSheet.getAllByRole('listitem')).toHaveLength(3)
    expect(sheetDialog()).toHaveTextContent('Swap adjacent gems')

    fireEvent.click(startSheet.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(within(sheetDialog()).getByText('Rules')).toBeInTheDocument()
    expect(within(sheetDialog()).getByText('Scoring')).toBeInTheDocument()
    expect(within(sheetDialog()).getByText('Controls')).toBeInTheDocument()
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
  })

  it('Start closes the dialog, focuses the board host, and shows the four HUD fields', async () => {
    await renderStarted()
    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().gameStarted).toBe(true)
    expect(boardHost()).toHaveFocus()
    const hud = document.querySelector('.std-hud')
    const labels = [...(hud?.querySelectorAll('.std-stat-label') ?? [])].map(
      label => label.textContent
    )
    expect(labels).toEqual(['Score', 'Time', 'Moves', 'Best chain'])
    expect(document.getElementById('score')?.textContent).toBe('0')
    expect(document.getElementById('time-remaining')?.textContent).toBe('60s')
    expect(document.getElementById('moves')?.textContent).toBe('0')
    expect(document.getElementById('max-combo')?.textContent).toBe('×0')
    expect(screen.getByRole('progressbar', { name: 'Timer' })).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
  })

  it('timer ticks the HUD and bar, freezes behind Pause and Help, and never ticks behind Pause', async () => {
    render(<BejeweledScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }))
      await act(async () => {})
      const timer = screen.getByRole('progressbar', { name: 'Timer' })
      const timeText = () =>
        document.getElementById('time-remaining')?.textContent ?? ''
      expect(timeText()).toBe('60s')

      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(timeText()).toBe('59s')
      expect(timer.getAttribute('aria-valuenow')).not.toBe('100')

      fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
      await act(async () => {})
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(sheetDialog().open).toBe(true)
      expect(stubGame.getState().isPaused).toBe(true)
      const frozenBehindPause = timeText()
      const barBehindPause = timer.getAttribute('aria-valuenow')
      act(() => {
        vi.advanceTimersByTime(3000)
      })
      expect(timeText()).toBe(frozenBehindPause)
      expect(timer.getAttribute('aria-valuenow')).toBe(barBehindPause)

      fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
      await act(async () => {})
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      expect(timeText()).not.toBe(frozenBehindPause)

      fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
      await act(async () => {})
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(stubGame.getState().isPaused).toBe(true)
      const frozenBehindHelp = timeText()
      act(() => {
        vi.advanceTimersByTime(3000)
      })
      expect(timeText()).toBe(frozenBehindHelp)

      fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
      await act(async () => {})
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isPaused).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses the measured dock row for Hint, last under the board, disabled during resolution', async () => {
    await renderStarted()
    const dock = document.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    expect(dock?.className).not.toContain('std-dock-touch-only')
    expect(document.querySelector('.std-hint')?.previousElementSibling).toBe(
      dock
    )
    const hintButton = document.getElementById('hint-btn') as HTMLButtonElement
    expect(hintButton).not.toBeNull()
    expect(dock?.contains(hintButton)).toBe(true)
    expect(hintButton).toBeEnabled()

    fireEvent.click(hintButton)
    expect(handle.hint).toHaveBeenCalledTimes(1)

    act(() => {
      stubGame.setProgress({ isAnimating: true })
    })
    await waitFor(() => {
      expect(hintButton).toBeDisabled()
    })
    act(() => {
      stubGame.setProgress({ isAnimating: false })
    })
    await waitFor(() => {
      expect(hintButton).toBeEnabled()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(hintButton).toBeDisabled()
  })

  it('keeps best chain from the larger prior chain when current combo is lower', async () => {
    await renderStarted()
    act(() => {
      stubGame.setProgress({
        movesMade: 7,
        combo: 3,
        maxCombo: 4,
        totalMatches: 12,
      })
    })
    await waitFor(() => {
      expect(document.getElementById('moves')?.textContent).toBe('7')
      expect(document.getElementById('max-combo')?.textContent).toBe('×4')
    })
    act(() => {
      stubGame.setProgress({
        movesMade: 8,
        combo: 1,
        maxCombo: 4,
        totalMatches: 12,
      })
    })
    await waitFor(() => {
      expect(document.getElementById('moves')?.textContent).toBe('8')
    })
    expect(document.getElementById('max-combo')?.textContent).toBe('×4')

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(resultStat('Moves made')).toBe('8')
    expect(resultStat('Best chain')).toBe('×4')
    expect(resultStat('Matches cleared')).toBe('12')
  })

  it('Ends the run through the Pause sheet with Results fields and Play again returns to Start', async () => {
    await renderStarted()
    act(() => {
      stubGame.addScore(90, 'test')
      stubGame.setProgress({
        movesMade: 6,
        combo: 1,
        maxCombo: 3,
        totalMatches: 9,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.getElementById('final-score')?.textContent).toBe('90')
    expect(resultStat('Moves made')).toBe('6')
    expect(resultStat('Best chain')).toBe('×3')
    expect(resultStat('Matches cleared')).toBe('9')

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().isGameOver).toBe(false)
    expect(stubGame.getState().score).toBe(0)
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })

  it('Restart from Pause returns to Start without autoplay and re-arms the start guard', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().gameStarted).toBe(false)
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()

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

  it('Pause preferences expose pace, glyphs, sound and reduced motion and persist', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(screen.getByRole('radio', { name: 'Swift' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Measured' })).not.toBeChecked()
    const glyphs = screen.getByRole('button', { name: /Pigment glyphs/ })
    const sound = screen.getByRole('button', { name: /Sound/ })
    const motion = screen.getByRole('button', { name: /Reduced motion/ })
    expect(glyphs).toHaveAttribute('aria-pressed', 'false')
    expect(sound).toHaveAttribute('aria-pressed', 'true')
    expect(motion).toHaveAttribute('aria-pressed', 'false')
    expect(glyphs).toHaveAccessibleName('Pigment glyphs')
    expect(sound).toHaveAccessibleName('Sound')
    expect(motion).toHaveAccessibleName('Reduced motion')

    fireEvent.click(screen.getByRole('radio', { name: 'Measured' }))
    await waitFor(() => {
      expect(handle.setPreferences).toHaveBeenLastCalledWith(
        'measured',
        false,
        false
      )
    })
    fireEvent.click(glyphs)
    await waitFor(() => {
      expect(handle.setPreferences).toHaveBeenLastCalledWith(
        'measured',
        true,
        false
      )
    })
    fireEvent.click(motion)
    await waitFor(() => {
      expect(handle.setPreferences).toHaveBeenLastCalledWith(
        'measured',
        true,
        true
      )
    })
    fireEvent.click(sound)
    await waitFor(() => {
      expect(handle.setSound).toHaveBeenLastCalledWith(false)
    })
    expect(glyphs).toHaveAttribute('aria-pressed', 'true')
    expect(sound).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(screen.getByRole('radio', { name: 'Measured' })).toBeChecked()
    expect(
      screen.getByRole('button', { name: /Pigment glyphs/ })
    ).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /Sound/ })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
  })

  it('Help and Records from play auto-pause and Back resumes only an auto-paused run', async () => {
    await renderStarted()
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

  it('guest Records shows the sign-in prompt, never fetches private best or commissions', async () => {
    render(<BejeweledScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()
    expect(recordsClient.getLeaderboard).not.toHaveBeenCalled()
    expect(recordsClient.getChallenges).not.toHaveBeenCalled()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    await waitFor(() => {
      expect(recordsClient.getLeaderboard).toHaveBeenCalledTimes(1)
    })
    expect(recordsClient.getBestScore).not.toHaveBeenCalled()
    expect(recordsClient.getChallenges).not.toHaveBeenCalled()
    expect(
      screen.getByRole('link', {
        name: 'Sign in to track your personal best',
      })
    ).toHaveAttribute('href', '/login')
    expect(
      screen.getByRole('link', {
        name: 'Sign in to track daily commissions',
      })
    ).toHaveAttribute('href', '/login')
    expect(screen.queryByText('Personal best')).not.toBeInTheDocument()
  })

  it('signed-in Records loads personal best, leaderboard and game commissions only when open', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 500 })
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'bejeweled',
      gameName: 'Bejeweled',
      leaderboard: [{ rank: 1, name: 'Abalone', score: 900 }],
    })
    recordsClient.getChallenges.mockResolvedValue(CHALLENGES)
    render(<BejeweledScreen signedIn />)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledWith('bejeweled')
      expect(screen.getByText('Best · 500')).toBeInTheDocument()
    })
    expect(recordsClient.getLeaderboard).not.toHaveBeenCalled()
    expect(recordsClient.getChallenges).not.toHaveBeenCalled()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    await waitFor(() => {
      expect(recordsClient.getLeaderboard).toHaveBeenCalledTimes(1)
      expect(recordsClient.getChallenges).toHaveBeenCalledTimes(1)
      expect(screen.getByText('Gem Hunter')).toBeInTheDocument()
    })
    expect(screen.getByText('Warm Up')).toBeInTheDocument()
    expect(screen.queryByText('Snake Snack')).not.toBeInTheDocument()
    expect(screen.getByText('Personal best')).toBeInTheDocument()
    expect(screen.getByText(/Abalone/)).toBeInTheDocument()
    expect(recordsClient.getChallenges).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
    })
  })

  it('commission error with a working leaderboard keeps the leaderboard, leaves focus, and Retry refreshes', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 500 })
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'bejeweled',
      gameName: 'Bejeweled',
      leaderboard: [{ rank: 1, name: 'Abalone', score: 900 }],
    })
    recordsClient.getChallenges
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(CHALLENGES)
    render(<BejeweledScreen signedIn />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(
        screen.getByText('Commissions are unavailable.')
      ).toBeInTheDocument()
    })
    expect(screen.getByText(/Abalone/)).toBeInTheDocument()
    expect(sheetDialog().querySelector('.std-sheet-title')).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(screen.getByText('Gem Hunter')).toBeInTheDocument()
    })
    expect(recordsClient.getChallenges).toHaveBeenCalledTimes(2)
    expect(
      screen.queryByText('Commissions are unavailable.')
    ).not.toBeInTheDocument()
  })

  it('pauses a live run when a reward dialog opens over it and keeps it paused after dismissal', async () => {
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
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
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

  it('records one visit per run across provisional and settled results', async () => {
    let resolveSave!: (value: { success: boolean }) => void
    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSave = resolve
        })
    )
    await renderStarted()
    act(() => {
      stubGame.addScore(60, 'test')
      stubGame.setProgress({
        movesMade: 4,
        combo: 2,
        maxCombo: 3,
        totalMatches: 5,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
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
      '4 moves'
    )
    expect(document.querySelector('#recent-dives')?.textContent).toContain('×3')

    await act(async () => {
      resolveSave({ success: true })
    })
    await waitFor(() => {
      expect(document.querySelectorAll('#recent-dives li')).toHaveLength(1)
    })
    expect(document.getElementById('empty-log')).toBeNull()
  })

  it('refreshes open Records commissions when the pending score save settles', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 500 })
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'bejeweled',
      gameName: 'Bejeweled',
      leaderboard: [{ rank: 1, name: 'Abalone', score: 900 }],
    })
    const firstChallenges = deferred<ChallengesResponse>()
    const settledChallenges = deferred<ChallengesResponse>()
    recordsClient.getChallenges
      .mockImplementationOnce(() => firstChallenges.promise)
      .mockImplementationOnce(() => settledChallenges.promise)
    let resolveSave!: (value: { success: boolean }) => void
    submitScoreMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSave = resolve
        })
    )

    await renderStarted(true)
    act(() => {
      stubGame.addScore(200, 'test')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(recordsClient.getChallenges).toHaveBeenCalledTimes(1)
    })
    await act(async () => {
      firstChallenges.resolve(bejeweledCommission(50, false))
    })
    await waitFor(() => {
      expect(screen.getByText('50 / 200')).toBeInTheDocument()
    })

    await act(async () => {
      resolveSave({ success: true })
    })
    await waitFor(() => {
      expect(recordsClient.getChallenges).toHaveBeenCalledTimes(2)
    })
    await act(async () => {
      settledChallenges.resolve(bejeweledCommission(200, true))
    })
    await waitFor(() => {
      expect(screen.getByText('Completed')).toBeInTheDocument()
    })
    expect(screen.queryByText('50 / 200')).not.toBeInTheDocument()
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    expect(sheetDialog().open).toBe(true)
  })

  it('uses the singular move label for a one-move visit', async () => {
    await renderStarted()
    act(() => {
      stubGame.addScore(20, 'test')
      stubGame.setProgress({ movesMade: 1 })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    const visits = document.querySelector('#recent-dives')?.textContent ?? ''
    expect(visits).toContain('1 move')
    expect(visits).not.toContain('1 moves')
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
    render(<BejeweledScreen signedIn />)
    const startButton = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => {
      expect(screen.getByText('Best · 5')).toBeInTheDocument()
      expect(startButton).toBeEnabled()
    })
    fireEvent.click(startButton)
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    submitScoreMock.mockImplementationOnce(() => new Promise(() => {}))
    act(() => {
      stubGame.addScore(20, 'test')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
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
  })

  it('surfaces missing handle with Retry and disposes the previous attempt on retry', async () => {
    mountMock.mockResolvedValueOnce(undefined)
    render(<BejeweledScreen signedIn={false} />)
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

  it('failed attempt after canvas attachment is aborted and Retry leaves one canvas and one listener', async () => {
    const firstCanvas = document.createElement('canvas')
    const secondCanvas = document.createElement('canvas')
    const firstListener = vi.fn()
    const secondListener = vi.fn()
    mountMock.mockImplementationOnce(
      async (host: HTMLElement, signal: AbortSignal) => {
        host.appendChild(firstCanvas)
        document.addEventListener('keydown', firstListener)
        signal.addEventListener(
          'abort',
          () => {
            firstCanvas.remove()
            document.removeEventListener('keydown', firstListener)
          },
          { once: true }
        )
        throw new Error('init failed after canvas attachment')
      }
    )
    mountMock.mockImplementationOnce(
      async (host: HTMLElement, signal: AbortSignal) => {
        host.appendChild(secondCanvas)
        document.addEventListener('keydown', secondListener)
        signal.addEventListener(
          'abort',
          () => {
            secondCanvas.remove()
            document.removeEventListener('keydown', secondListener)
          },
          { once: true }
        )
        return handle
      }
    )

    render(<BejeweledScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    const firstSignal = mountMock.mock.calls[0][1] as AbortSignal
    expect(firstSignal.aborted).toBe(true)
    expect(firstCanvas.isConnected).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(mountMock).toHaveBeenCalledTimes(2)
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(boardHost().querySelectorAll('canvas')).toHaveLength(1)
    expect(firstCanvas.isConnected).toBe(false)
    expect(secondCanvas.isConnected).toBe(true)

    fireEvent.keyDown(document, { key: 'ArrowUp' })
    expect(firstListener).not.toHaveBeenCalled()
    expect(secondListener).toHaveBeenCalledTimes(1)
  })

  it('aborts a pending dynamic import without calling the controller', async () => {
    const { unmount } = render(<BejeweledScreen signedIn={false} />)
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
    const { unmount } = render(<BejeweledScreen signedIn={false} />)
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

  it('a rejected mount surfaces Retry and stays actionable', async () => {
    mountMock.mockRejectedValueOnce(new Error('boom'))
    render(<BejeweledScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})
