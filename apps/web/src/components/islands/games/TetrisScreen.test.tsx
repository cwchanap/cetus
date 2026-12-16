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
import { DEFAULT_TETRIS_CONFIG } from '@cetus/games/tetris/TetrisGame'
import type {
  TetrisConfig,
  TetrisState,
  TetrisStats,
} from '@cetus/games/tetris/types'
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

vi.mock('@/lib/games/tetris/controller', () => ({
  mount: mountMock,
}))

vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import TetrisScreen from './TetrisScreen'

interface StubProgress {
  isActive?: boolean
  isPaused?: boolean
  isGameOver?: boolean
  holdUsed?: boolean
  lines?: number
  level?: number
  pieces?: number
  consecutiveLineClears?: number
  maxConsecutiveLineClears?: number
}

class StubTetrisGame extends BaseGame<TetrisState, TetrisConfig, TetrisStats> {
  onGameStartCount = 0
  setStartingLevelCalls: number[] = []
  holdPieceCount = 0

  createInitialState(): TetrisState {
    const level = this.config.startingLevel
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      board: Array.from({ length: this.config.boardHeight }, () =>
        Array.from({ length: this.config.boardWidth }, () => null)
      ),
      currentPiece: null,
      nextPiece: null,
      queue: [],
      heldPiece: null,
      holdUsed: false,
      clearedRows: [],
      level,
      startLevel: level,
      lines: 0,
      dropTime: 0,
      dropInterval: Math.max(
        50,
        this.config.baseDropInterval - (level - 1) * 50
      ),
      stats: {
        pieces: 0,
        singles: 0,
        doubles: 0,
        triples: 0,
        tetrises: 0,
        consecutiveLineClears: 0,
        maxConsecutiveLineClears: 0,
      },
      needsRedraw: true,
    }
  }

  update(): void {}
  render(): void {}
  cleanup(): void {}

  protected override onGameStart(): void {
    this.onGameStartCount += 1
  }

  protected override onGameReset(): void {
    this.emit('state-change', { state: this.getState() })
  }

  getGameStats(): TetrisStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 0,
      gameCompleted: this.state.isGameOver,
      lines: this.state.lines,
      level: this.state.level,
      pieces: this.state.stats.pieces,
      singles: this.state.stats.singles,
      doubles: this.state.stats.doubles,
      triples: this.state.stats.triples,
      tetrises: this.state.stats.tetrises,
      consecutiveLineClears: this.state.stats.consecutiveLineClears,
      maxConsecutiveLineClears: this.state.stats.maxConsecutiveLineClears,
    }
  }

  setStartingLevel(level: number): void {
    if ([1, 5, 10].includes(level)) {
      this.config.startingLevel = level
    }
    this.setStartingLevelCalls.push(level)
  }

  holdPiece(): void {
    const s = this.state
    if (!s.isActive || s.isPaused || s.holdUsed) {
      return
    }
    this.holdPieceCount += 1
    s.holdUsed = true
    this.emit('state-change', { state: this.getState() })
  }

  setProgress(patch: StubProgress): void {
    const s = this.state
    if (patch.isActive !== undefined) {
      s.isActive = patch.isActive
    }
    if (patch.isPaused !== undefined) {
      s.isPaused = patch.isPaused
    }
    if (patch.isGameOver !== undefined) {
      s.isGameOver = patch.isGameOver
    }
    if (patch.holdUsed !== undefined) {
      s.holdUsed = patch.holdUsed
    }
    if (patch.lines !== undefined) {
      s.lines = patch.lines
    }
    if (patch.level !== undefined) {
      s.level = patch.level
    }
    if (patch.pieces !== undefined) {
      s.stats.pieces = patch.pieces
    }
    if (patch.consecutiveLineClears !== undefined) {
      s.stats.consecutiveLineClears = patch.consecutiveLineClears
    }
    if (patch.maxConsecutiveLineClears !== undefined) {
      s.stats.maxConsecutiveLineClears = patch.maxConsecutiveLineClears
    }
    this.emit('state-change', { state: this.getState() })
  }
}

interface FakeHandle {
  game: StubTetrisGame
  renderer: { getApp: () => { canvas: HTMLCanvasElement } }
  cleanup: Mock
  restart: Mock
  getState: () => TetrisState
  endGame: () => Promise<void>
  setPreferences: Mock
  setSound: Mock
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

function boardHost(): HTMLElement {
  const host = document.getElementById('tetris-board')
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
      challengeId: 'score_tetris_200',
      name: 'Stack Builder',
      description: 'Score 200+ points in Tetris Challenge',
      icon: '🧱',
      type: ChallengeType.SCORE_TARGET,
      gameId: GameID.TETRIS,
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

describe('TetrisScreen', () => {
  let stubGame: StubTetrisGame
  let handle: FakeHandle
  let cleanupMock: Mock
  let submitScoreMock: Mock
  let canvas: HTMLCanvasElement

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    recordsClient.getChallenges.mockReset()
    installDialogStubs()
    submitScoreMock = vi.fn(async () => ({ success: true }))
    stubGame = new StubTetrisGame(GameID.TETRIS, {
      ...DEFAULT_TETRIS_CONFIG,
      submitScore: submitScoreMock,
    })
    cleanupMock = vi.fn()
    canvas = document.createElement('canvas')
    handle = {
      game: stubGame,
      renderer: { getApp: () => ({ canvas }) },
      cleanup: cleanupMock,
      restart: vi.fn(),
      getState: () => stubGame.getState(),
      endGame: () => stubGame.end(),
      setPreferences: vi.fn(),
      setSound: vi.fn(),
    }
    mountMock.mockImplementation(
      async (host: HTMLElement, signal: AbortSignal) => {
        const target = host.querySelector('#tetris-container') ?? host
        target.appendChild(canvas)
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
    delete (window as Window & { tetrisGame?: FakeHandle }).tetrisGame
    document.body.innerHTML = ''
  })

  async function renderStarted(signedIn = false) {
    const view = render(<TetrisScreen signedIn={signedIn} />)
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

  it('mounts on the full well-plus-trays board host with its aspect and previews', async () => {
    render(<TetrisScreen signedIn={false} />)

    const host = boardHost()
    expect(host.className).toContain('std-board-host')
    expect(host.style.getPropertyValue('--std-board-aspect')).toBe('0.76')
    expect(host.querySelector('#tetris-container')).not.toBeNull()
    const trays = host.querySelector('.piece-trays')
    expect(trays).not.toBeNull()
    // Full well-plus-trays bounding rectangle: both live inside the host.
    expect(host.contains(trays!)).toBe(true)
    expect(host.querySelector('#next-canvas')).not.toBeNull()
    expect(host.querySelector('#hold-canvas')).not.toBeNull()
    expect(host.querySelectorAll('#clear-flash span')).toHaveLength(20)
    expect(host.querySelector('#line-feedback')).not.toBeNull()
    expect(host.querySelector('#hold-btn')).toBeDisabled()
    expect(host.querySelector('#hold-state')?.textContent).toBe('Ready')

    expect(sheetDialog().open).toBe(true)
    expect(
      screen.getByRole('heading', { level: 2, name: 'Tetris Challenge' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => expect(mountMock).toHaveBeenCalledTimes(1))
    const [mountedHost, signal] = mountMock.mock.calls[0]
    expect(mountedHost).toBe(host)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal.aborted).toBe(false)
    expect(host.querySelectorAll('#tetris-container canvas')).toHaveLength(1)
    expect(handle.setPreferences).toHaveBeenCalledWith(true, false, false)
    expect(handle.setSound).toHaveBeenCalledWith(true)
    expect((window as Window & { tetrisGame?: FakeHandle }).tetrisGame).toBe(
      handle
    )
  })

  it('keeps three Start rules, Starting level 1 / 5 / 10 and Help / Records on Start', async () => {
    render(<TetrisScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    const startSheet = within(sheetDialog())
    expect(startSheet.getAllByRole('listitem')).toHaveLength(3)
    expect(sheetDialog()).toHaveTextContent('Complete a row')
    const levelGroup = startSheet.getByRole('group', {
      name: 'Starting level',
    })
    const radios = within(levelGroup).getAllByRole('radio')
    expect(radios).toHaveLength(3)
    expect(radios.map(r => (r as HTMLInputElement).value)).toEqual([
      '1',
      '5',
      '10',
    ])
    expect(startSheet.getByRole('radio', { name: '1' })).toBeChecked()
    expect(startSheet.getByRole('radio', { name: '5' })).not.toBeChecked()
    expect(startSheet.getByRole('radio', { name: '10' })).not.toBeChecked()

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

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    fireEvent.click(within(sheetDialog()).getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
  })

  it('applies the selected starting level before Start and across replay', async () => {
    render(<TetrisScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('radio', { name: '5' }))
    expect(screen.getByRole('radio', { name: '5' })).toBeChecked()
    expect(stubGame.getState().level).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.setStartingLevelCalls).toEqual([5])
    expect(stubGame.getState().level).toBe(5)
    expect(document.getElementById('level')?.textContent).toBe('5')

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(resultStat('Level reached')).toBe('5')

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByRole('radio', { name: '5' })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.setStartingLevelCalls).toEqual([5, 5])
    expect(stubGame.getState().level).toBe(5)
  })

  it('Start closes the dialog, focuses the board host and shows the four HUD fields', async () => {
    await renderStarted()
    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().gameStarted).toBe(true)
    expect(boardHost()).toHaveFocus()
    const hud = document.querySelector('.std-hud')
    const labels = [...(hud?.querySelectorAll('.std-stat-label') ?? [])].map(
      label => label.textContent
    )
    expect(labels).toEqual(['Score', 'Lines', 'Level', 'Best'])
    expect(document.getElementById('score')?.textContent).toBe('0')
    expect(document.getElementById('lines')?.textContent).toBe('0')
    expect(document.getElementById('level')?.textContent).toBe('1')
    expect(document.getElementById('tetris-best')?.textContent).toBe('—')
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
  })

  it('projects lines and level and keeps Hold readiness in step with the run', async () => {
    await renderStarted()
    const hold = document.getElementById('hold-btn') as HTMLButtonElement
    expect(hold).toBeEnabled()
    expect(document.getElementById('hold-state')?.textContent).toBe('Ready')

    act(() => {
      stubGame.setProgress({ lines: 7, level: 2, pieces: 3 })
    })
    await waitFor(() => {
      expect(document.getElementById('lines')?.textContent).toBe('7')
      expect(document.getElementById('level')?.textContent).toBe('2')
    })

    act(() => {
      stubGame.setProgress({ holdUsed: true })
    })
    await waitFor(() => {
      expect(hold).toBeDisabled()
      expect(document.getElementById('hold-state')?.textContent).toBe('Used')
    })

    act(() => {
      stubGame.setProgress({ holdUsed: false })
    })
    await waitFor(() => {
      expect(hold).toBeEnabled()
      expect(document.getElementById('hold-state')?.textContent).toBe('Ready')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(hold).toBeDisabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(hold).toBeEnabled()
    })
  })

  it('Hold acts once through the handle and returns focus to the board canvas', async () => {
    await renderStarted()
    const focusSpy = vi.spyOn(canvas, 'focus')
    const hold = document.getElementById('hold-btn') as HTMLButtonElement
    fireEvent.click(hold)
    expect(stubGame.holdPieceCount).toBe(1)
    expect(focusSpy).toHaveBeenCalled()
    await waitFor(() => {
      expect(hold).toBeDisabled()
      expect(document.getElementById('hold-state')?.textContent).toBe('Used')
    })
    fireEvent.click(hold)
    expect(stubGame.holdPieceCount).toBe(1)
  })

  it('Results reports lines, level reached and longest streak rather than current streak', async () => {
    await renderStarted()
    act(() => {
      stubGame.addScore(340, 'test')
      stubGame.setProgress({
        lines: 12,
        level: 5,
        pieces: 9,
        consecutiveLineClears: 1,
        maxConsecutiveLineClears: 4,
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
    expect(document.getElementById('final-score')?.textContent).toBe('340')
    expect(resultStat('Lines cleared')).toBe('12')
    expect(resultStat('Level reached')).toBe('5')
    expect(resultStat('Longest clear streak')).toBe('×4')
    expect(resultStat('Longest clear streak')).not.toBe('×1')
  })

  it('Ends through Pause with Results and Play again returns to Start without autoplay', async () => {
    await renderStarted()
    act(() => {
      stubGame.addScore(90, 'test')
      stubGame.setProgress({ lines: 3, level: 2 })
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
    expect(resultStat('Lines cleared')).toBe('3')
    expect(resultStat('Level reached')).toBe('2')
    expect(resultStat('Longest clear streak')).toBe('×0')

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

  it('shows a retryable Start error when start throws and recovers on Retry', async () => {
    render(<TetrisScreen signedIn={false} />)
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
    expect(stubGame.getState().isActive).toBe(false)
    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })
  })

  it('Pause preferences expose ghost, glyphs, sound and reduced motion and persist', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    const ghost = screen.getByRole('button', { name: /Landing outline/ })
    const glyphs = screen.getByRole('button', { name: /Form letters/ })
    const sound = screen.getByRole('button', { name: /Sound/ })
    const motion = screen.getByRole('button', { name: /Reduced motion/ })
    expect(ghost).toHaveAttribute('aria-pressed', 'true')
    expect(glyphs).toHaveAttribute('aria-pressed', 'false')
    expect(sound).toHaveAttribute('aria-pressed', 'true')
    expect(motion).toHaveAttribute('aria-pressed', 'false')
    expect(ghost).toHaveAccessibleName('Landing outline')
    expect(glyphs).toHaveAccessibleName('Form letters')
    expect(sound).toHaveAccessibleName('Sound')
    expect(motion).toHaveAccessibleName('Reduced motion')

    fireEvent.click(glyphs)
    await waitFor(() => {
      expect(handle.setPreferences).toHaveBeenLastCalledWith(true, true, false)
    })
    fireEvent.click(ghost)
    await waitFor(() => {
      expect(handle.setPreferences).toHaveBeenLastCalledWith(false, true, false)
    })
    fireEvent.click(motion)
    await waitFor(() => {
      expect(handle.setPreferences).toHaveBeenLastCalledWith(false, true, true)
    })
    fireEvent.click(sound)
    await waitFor(() => {
      expect(handle.setSound).toHaveBeenLastCalledWith(false)
    })
    expect(ghost).toHaveAttribute('aria-pressed', 'false')
    expect(glyphs).toHaveAttribute('aria-pressed', 'true')
    expect(sound).toHaveAttribute('aria-pressed', 'false')
    expect(motion).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(
      screen.getByRole('button', { name: /Landing outline/ })
    ).toHaveAttribute('aria-pressed', 'false')
    expect(
      screen.getByRole('button', { name: /Form letters/ })
    ).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /Sound/ })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    expect(
      screen.getByRole('button', { name: /Reduced motion/ })
    ).toHaveAttribute('aria-pressed', 'true')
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

  it('guest Records shows sign-in prompts and never fetches private best or commissions', async () => {
    render(<TetrisScreen signedIn={false} />)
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
    expect(document.getElementById('empty-log')).toBeVisible()
  })

  it('signed-in Records loads personal best, leaderboard and game commissions only when open', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 500 })
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'tetris',
      gameName: 'Tetris Challenge',
      leaderboard: [{ rank: 1, name: 'Abalone', score: 900 }],
    })
    recordsClient.getChallenges.mockResolvedValue(CHALLENGES)
    render(<TetrisScreen signedIn />)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledWith('tetris')
      expect(screen.getByText('Best · 500')).toBeInTheDocument()
    })
    expect(document.getElementById('tetris-best')?.textContent).toBe('500')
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
      expect(screen.getByText('Stack Builder')).toBeInTheDocument()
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
      gameId: 'tetris',
      gameName: 'Tetris Challenge',
      leaderboard: [{ rank: 1, name: 'Abalone', score: 900 }],
    })
    recordsClient.getChallenges
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(CHALLENGES)
    render(<TetrisScreen signedIn />)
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
      expect(screen.getByText('Stack Builder')).toBeInTheDocument()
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

  it('records one visit per run across provisional and settled results and updates guest best', async () => {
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
      stubGame.setProgress({ lines: 4, level: 2 })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await waitFor(() => {
      expect(document.getElementById('tetris-best')?.textContent).toBe('60')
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
      '4 lines'
    )
    expect(document.querySelector('#recent-dives')?.textContent).toContain(
      'lv 2'
    )

    await act(async () => {
      resolveSave({ success: true })
    })
    await waitFor(() => {
      expect(document.querySelectorAll('#recent-dives li')).toHaveLength(1)
    })
    expect(document.getElementById('empty-log')).toBeNull()
  })

  it('singularizes one cleared line in visit history', async () => {
    await renderStarted()
    act(() => {
      stubGame.addScore(40, 'test')
      stubGame.setProgress({ lines: 1, level: 1 })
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

    expect(document.querySelector('#recent-dives')?.textContent).toContain(
      '1 line ·'
    )
    expect(document.querySelector('#recent-dives')?.textContent).not.toContain(
      '1 lines'
    )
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
    render(<TetrisScreen signedIn />)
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
    render(<TetrisScreen signedIn={false} />)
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
        const target = host.querySelector('#tetris-container') ?? host
        target.appendChild(firstCanvas)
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
        const target = host.querySelector('#tetris-container') ?? host
        target.appendChild(secondCanvas)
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

    render(<TetrisScreen signedIn={false} />)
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
    expect(
      boardHost().querySelectorAll('#tetris-container canvas')
    ).toHaveLength(1)
    expect(firstCanvas.isConnected).toBe(false)
    expect(secondCanvas.isConnected).toBe(true)

    fireEvent.keyDown(document, { key: 'ArrowUp' })
    expect(firstListener).not.toHaveBeenCalled()
    expect(secondListener).toHaveBeenCalledTimes(1)
  })

  it('aborts a pending dynamic import without calling the controller', async () => {
    const { unmount } = render(<TetrisScreen signedIn={false} />)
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
    const { unmount } = render(<TetrisScreen signedIn={false} />)
    await waitFor(() => expect(mountMock).toHaveBeenCalledTimes(1))
    const [, signal] = mountMock.mock.calls[0]
    unmount()
    expect(signal.aborted).toBe(true)

    resolveMount({ ...handle, cleanup: lateCleanup })
    await act(async () => {})
    expect(lateCleanup).toHaveBeenCalledTimes(1)
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(
      (window as Window & { tetrisGame?: FakeHandle }).tetrisGame
    ).toBeUndefined()
  })

  it('a rejected mount surfaces Retry and stays actionable', async () => {
    mountMock.mockRejectedValueOnce(new Error('boom'))
    render(<TetrisScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})
