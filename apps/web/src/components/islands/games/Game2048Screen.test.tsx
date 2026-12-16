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
import { ChallengeType } from '@cetus/shared/challenges'
import type { ChallengesResponse } from '@cetus/shared/api-dto'
import { GameID } from '@cetus/shared/games'
import type { Game2048InitResult } from '@/lib/games/2048/initFramework'
import type { Game2048State } from '@cetus/games/2048/frameworkTypes'
import {
  getRewardReducedMotion,
  setRewardReducedMotion,
} from '@/lib/reducedMotion'
import { installDialogStubs } from '@/test/dialog-stubs'

// Mock pixi.js so the real Game2048Renderer can initialize under jsdom.
vi.mock('pixi.js', () => {
  const makePosition = () => ({ set: vi.fn(), x: 0, y: 0 })
  const makeScale = () => ({ set: vi.fn(), x: 1, y: 1 })
  const makeContainer = function () {
    return {
      addChild: vi.fn(),
      removeChild: vi.fn(),
      removeChildren: vi.fn(),
      destroy: vi.fn(),
      position: makePosition(),
      pivot: makePosition(),
      scale: makeScale(),
      alpha: 1,
      children: [] as unknown[],
    }
  }
  const makeGraphics = function () {
    const g: Record<string, unknown> = { alpha: 1 }
    for (const m of ['roundRect', 'fill', 'stroke', 'rect', 'clear']) {
      g[m] = vi.fn(() => g)
    }
    return g
  }
  const makeText = function () {
    return {
      anchor: { set: vi.fn() },
      position: makePosition(),
      destroy: vi.fn(),
    }
  }
  const makeStage = () => ({
    addChild: vi.fn(),
    removeChild: vi.fn(),
    removeChildren: vi.fn(),
  })
  const makeApp = function () {
    const canvas = document.createElement('canvas')
    Object.defineProperty(canvas, 'style', {
      value: { border: '', borderRadius: '', display: '' },
      writable: true,
    })
    canvas.focus = vi.fn()
    return {
      init: vi.fn().mockResolvedValue(undefined),
      canvas,
      stage: makeStage(),
      destroy: vi.fn(),
      renderer: { resize: vi.fn() },
    }
  }
  return {
    Application: vi.fn(makeApp),
    Container: vi.fn(makeContainer),
    Graphics: vi.fn(makeGraphics),
    Text: vi.fn(makeText),
    TextStyle: vi.fn(function () {
      return {}
    }),
    BlurFilter: vi.fn(function () {
      return { destroy: vi.fn() }
    }),
    Assets: { load: vi.fn() },
  }
})

const { submitScoreMock, recordsClient } = vi.hoisted(() => ({
  submitScoreMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
    getChallenges: vi.fn(),
  },
}))

vi.mock('@/lib/services/scoreService', () => ({
  submitScore: submitScoreMock,
  getUserBestScore: vi.fn(async () => null),
}))

vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import { Application } from 'pixi.js'
import Game2048Screen from './Game2048Screen'

const WIN_PAIR = [
  [1024, 1024, 0, 0],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
]
const STUCK_FINAL = [
  [2, 2, 8, 16],
  [8, 16, 32, 64],
  [16, 32, 64, 128],
  [32, 64, 128, 256],
]
const WIN_STUCK_FINAL = [
  [1024, 1024, 8, 16],
  [8, 16, 32, 64],
  [16, 32, 64, 128],
  [32, 64, 128, 256],
]
const PAIR = [
  [2, 2, 0, 0],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
]

const CHALLENGES: ChallengesResponse = {
  challenges: [
    {
      challengeId: 'score_2048_100',
      name: 'Power of Two',
      description: 'Score 100+ in 2048',
      icon: '🧪',
      type: ChallengeType.SCORE_TARGET,
      gameId: GameID.GAME_2048,
      targetValue: 100,
      currentValue: 50,
      xpReward: 40,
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
      challengeId: 'score_tetris_200',
      name: 'Tetris Only',
      description: 'Score in Tetris',
      icon: '🧱',
      type: ChallengeType.SCORE_TARGET,
      gameId: GameID.TETRIS,
      targetValue: 200,
      currentValue: 0,
      xpReward: 50,
      difficulty: 'medium',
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

function handle(): Game2048InitResult {
  const h = (window as unknown as { game2048?: Game2048InitResult }).game2048
  if (!h) {
    throw new Error('game2048 handle missing')
  }
  return h
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

function boardHost(): HTMLElement {
  const host = document.getElementById('game-2048-container')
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

function setBoard(values: number[][]): void {
  const state = (handle().game as unknown as { state: Game2048State }).state
  state.board = values.map((row, r) =>
    row.map((value, col) =>
      value
        ? {
            id: `fixture-${r}-${col}`,
            value,
            position: { row: r, col },
          }
        : null
    )
  )
  state.maxTile = Math.max(state.maxTile, ...values.flat())
}

function moveLeft(): void {
  act(() => {
    handle().game.move('left')
  })
}

function installReducedMotionMedia(initial: boolean) {
  const listeners = new Set<() => void>()
  const media = {
    matches: initial,
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === 'change') {
        listeners.add(listener)
      }
    }),
    removeEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === 'change') {
        listeners.delete(listener)
      }
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }
  const matchMedia = vi.fn(() => media)
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: matchMedia,
  })
  return {
    media,
    matchMedia,
    setMatches(value: boolean) {
      media.matches = value
      for (const listener of [...listeners]) {
        listener()
      }
    },
  }
}

async function renderReady(signedIn = false) {
  const view = render(<Game2048Screen signedIn={signedIn} />)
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

describe('Game2048Screen', () => {
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    setRewardReducedMotion(null)
    Reflect.deleteProperty(window, 'matchMedia')
    submitScoreMock.mockReset()
    submitScoreMock.mockResolvedValue({ success: true })
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    recordsClient.getChallenges.mockReset()
    restoreDialogStubs = installDialogStubs()
    if (typeof Element !== 'undefined') {
      Object.defineProperty(Element.prototype, 'animate', {
        value: vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve() })),
        configurable: true,
        writable: true,
      })
      Object.defineProperty(Element.prototype, 'getAnimations', {
        value: vi.fn(() => []),
        configurable: true,
        writable: true,
      })
    }
    class FakeAudioContext {
      currentTime = 0
      destination = {}
      resume = vi.fn(async () => {})
      close = vi.fn(async () => {})
      createOscillator = vi.fn(() => ({
        type: '',
        frequency: { value: 0 },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      }))
      createGain = vi.fn(() => ({
        gain: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      }))
    }
    vi.stubGlobal('AudioContext', FakeAudioContext)
    delete (window as Window & { game2048?: unknown }).game2048
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    restoreDialogStubs()
    localStorage.clear()
    setRewardReducedMotion(null)
    Reflect.deleteProperty(window, 'matchMedia')
    delete (window as Window & { game2048?: unknown }).game2048
    document.body.innerHTML = ''
  })

  it('mounts the square board host with canvas, corners, dock row and HUD fields', async () => {
    const view = render(<Game2048Screen signedIn={false} />)
    const host = boardHost()
    expect(host.className).toContain('std-board-host')
    expect(host.style.getPropertyValue('--std-board-aspect')).toBe('1')
    expect(host.querySelectorAll('.corner')).toHaveLength(4)
    expect(host.querySelector('#merge-feedback')).not.toBeNull()
    expect(sheetDialog().open).toBe(true)
    expect(
      screen.getByRole('heading', { level: 2, name: '2048' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(host.querySelectorAll('#game-2048-container canvas')).toHaveLength(1)
    expect(handle().game).toBeDefined()
    const hud = document.querySelector('.std-hud')
    const labels = [...(hud?.querySelectorAll('.std-stat-label') ?? [])].map(
      label => label.textContent
    )
    expect(labels).toEqual(['Score', 'Best', 'Next tile'])
    expect(document.getElementById('score-display')?.textContent).toBe('0')
    expect(document.getElementById('next-target')?.textContent).toBe('64')
    expect(document.querySelectorAll('[data-milestone]')).toHaveLength(7)
    expect(document.querySelector('[data-milestone="2048"]')).not.toBeNull()
    const dock = document.querySelector('.std-dock')
    expect(dock).not.toBeNull()
    expect(dock?.className).not.toContain('std-dock-touch-only')
    expect(document.querySelector('.std-hint')?.previousElementSibling).toBe(
      dock
    )
    expect(dock?.querySelector('#undo-btn')).not.toBeNull()
    expect(document.getElementById('undo-btn')).toBeDisabled()
    expect(document.getElementById('game-status')).toHaveAttribute(
      'role',
      'status'
    )
    view.unmount()
  })

  it('surfaces a failed init with Retry and recovers with one canvas', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(Application).mockImplementationOnce(function () {
      return {
        init: vi.fn().mockRejectedValue(new Error('WebGL fail')),
        canvas: document.createElement('canvas'),
        stage: { addChild: vi.fn() },
        destroy: vi.fn(),
      } as unknown as InstanceType<typeof Application>
    })

    render(<Game2048Screen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not load the game.'
      )
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(
      document.querySelectorAll('#game-2048-container canvas')
    ).toHaveLength(0)

    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      document.querySelectorAll('#game-2048-container canvas')
    ).toHaveLength(1)
    consoleSpy.mockRestore()
  })

  it('aborts a pending dynamic import when unmounted immediately', async () => {
    const { unmount } = render(<Game2048Screen signedIn={false} />)
    unmount()
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(
      document.querySelectorAll('#game-2048-container canvas')
    ).toHaveLength(0)
    expect(
      (window as unknown as { game2048?: unknown }).game2048
    ).toBeUndefined()
  })

  it('unmount aborts and cleans board listeners and the debug handle', async () => {
    const view = await renderStarted()
    const h = handle()
    const moveSpy = vi.spyOn(h.game, 'move')
    view.unmount()
    expect(
      (window as unknown as { game2048?: unknown }).game2048
    ).toBeUndefined()
    expect(
      document.querySelectorAll('#game-2048-container canvas')
    ).toHaveLength(0)
    expect(h.game.listenerCount('state-change')).toBe(0)
    expect(h.game.listenerCount('end')).toBe(0)
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })
    )
    expect(moveSpy).not.toHaveBeenCalled()
  })

  it('keeps three Start rules without a Start option and Help / Records reachable', async () => {
    await renderReady()
    const startSheet = within(sheetDialog())
    expect(startSheet.getAllByRole('listitem')).toHaveLength(3)
    expect(sheetDialog()).toHaveTextContent('Slide every tile')
    expect(startSheet.queryByRole('radio')).toBeNull()
    expect(startSheet.queryByRole('group')).toBeNull()

    fireEvent.click(startSheet.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(within(sheetDialog()).getByText('Rules')).toBeInTheDocument()
    expect(within(sheetDialog()).getByText('Scoring')).toBeInTheDocument()
    expect(within(sheetDialog()).getByText('Controls')).toBeInTheDocument()
    expect(sheetDialog()).toHaveTextContent(
      'If the board locks with an undo left, choose whether to undo or finish.'
    )
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
  })

  it('Start closes the dialog, focuses the board host and enables Pause / Undo row', async () => {
    await renderStarted()
    expect(handle().game.getState()).toMatchObject({
      isActive: true,
      gameStarted: true,
    })
    expect(boardHost()).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
    expect(document.getElementById('undo-btn')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(handle().game.getState().isPaused).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(handle().game.getState().isPaused).toBe(false)
    })
  })

  it('win with moves left pauses into a mandatory decision sheet without terminal actions', async () => {
    await renderStarted()
    setBoard(WIN_PAIR)
    moveLeft()

    expect(handle().game.getState()).toMatchObject({
      won: true,
      isPaused: true,
      isGameOver: false,
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: '2048 reached' })
    ).toBeInTheDocument()
    expect(sheetDialog().querySelector('[data-decision="win"]')).not.toBeNull()
    const decision = within(sheetDialog())
    expect(decision.getByRole('button', { name: 'Keep playing' })).toBeVisible()
    expect(decision.getByRole('button', { name: 'Finish' })).toBeVisible()
    for (const name of [
      'Resume',
      'Restart',
      'End Game',
      'Play again',
      'How to play',
    ]) {
      expect(decision.queryByRole('button', { name })).toBeNull()
    }
    expect(decision.queryByText('Previous best')).toBeNull()
    expect(decision.queryByText('New best')).toBeNull()
    expect(sheetDialog().querySelector('.std-save-status')).toBeNull()
    expect(resultStat('Highest tile')).toBe('2048')
    expect(resultStat('Moves made')).toBe('1')
    expect(resultStat('Merges')).toBe('1')
    expect(submitScoreMock).not.toHaveBeenCalled()

    // Escape, backdrop and P are blocked in the decision.
    const cancel = new Event('cancel', { cancelable: true })
    sheetDialog().dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(sheetDialog().open).toBe(true)
    fireEvent.click(sheetDialog())
    expect(sheetDialog().open).toBe(true)
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'p', bubbles: true })
    )
    expect(handle().game.getState().isPaused).toBe(true)
    expect(handle().game.getState().isGameOver).toBe(false)

    fireEvent.click(decision.getByRole('button', { name: 'Keep playing' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(handle().game.getState()).toMatchObject({
      won: true,
      isPaused: false,
      isGameOver: false,
    })
    expect(submitScoreMock).not.toHaveBeenCalled()
  })

  it('Finish from a decision runs the existing end path once and Play again returns to Start', async () => {
    await renderStarted()
    setBoard(WIN_PAIR)
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('button', { name: 'Finish' })
      ).toBeVisible()
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Finish' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(document.getElementById('final-score')?.textContent).toBe('2048')
    expect(resultStat('Highest tile')).toBe('2048')
    expect(resultStat('Moves made')).toBe('1')
    expect(resultStat('Merges')).toBe('1')
    await waitFor(() => {
      expect(submitScoreMock).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Play again' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(handle().game.getState()).toMatchObject({
      isActive: false,
      gameStarted: false,
      score: 0,
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })

  it('simultaneous win + stuck with undo: Keep playing shows stuck, Undo resumes and undoes', async () => {
    await renderStarted()
    setBoard(WIN_STUCK_FINAL)
    const before = structuredClone(handle().game.getState().board)
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: '2048 reached' })
      ).toBeInTheDocument()
    })
    expect(submitScoreMock).not.toHaveBeenCalled()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Keep playing' })
    )
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: 'No moves left' })
      ).toBeInTheDocument()
    })
    expect(
      sheetDialog().querySelector('[data-decision="stuck"]')
    ).not.toBeNull()
    expect(handle().game.getState().isPaused).toBe(true)
    expect(submitScoreMock).not.toHaveBeenCalled()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Undo last move' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    const state = handle().game.getState()
    expect(state).toMatchObject({
      stuck: false,
      isPaused: false,
      isActive: true,
      won: true,
    })
    expect(state.board).toEqual(before)
    expect(submitScoreMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
      expect(
        within(sheetDialog()).getByRole('button', { name: 'Resume' })
      ).toBeVisible()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'End Game' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await waitFor(() => {
      expect(submitScoreMock).toHaveBeenCalledTimes(1)
    })
  })

  it('simultaneous win + stuck without undo: Keep playing finishes once', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    const group = within(sheetDialog()).getByRole('group', {
      name: 'Undos per dive',
    })
    fireEvent.click(within(group).getByRole('radio', { name: 'None' }))
    await waitFor(() => {
      expect(within(group).getByRole('radio', { name: 'None' })).toBeChecked()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Restart' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(handle().game.getState().undosLeft).toBe(0)
    setBoard(WIN_STUCK_FINAL)
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: '2048 reached' })
      ).toBeInTheDocument()
    })
    expect(handle().game.getState().isGameOver).toBe(false)

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Keep playing' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(handle().game.getState().isGameOver).toBe(true)
    expect(resultStat('Highest tile')).toBe('2048')
    await waitFor(() => {
      expect(submitScoreMock).toHaveBeenCalledTimes(1)
    })
  })

  it('stuck with undo pauses; a rejected undo re-pauses recoverably and an irrecoverable one finishes', async () => {
    await renderStarted()
    setBoard(STUCK_FINAL)
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: 'No moves left' })
      ).toBeInTheDocument()
    })
    expect(submitScoreMock).not.toHaveBeenCalled()

    const undoSpi = vi.spyOn(handle().game, 'undo').mockReturnValueOnce(false)
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Undo last move' })
    )
    await waitFor(() => {
      expect(undoSpi).toHaveBeenCalledTimes(1)
    })
    expect(
      within(sheetDialog()).getByRole('heading', { name: 'No moves left' })
    ).toBeInTheDocument()
    expect(handle().game.getState().isPaused).toBe(true)
    expect(submitScoreMock).not.toHaveBeenCalled()

    const internal = handle().game as unknown as {
      state: { undosLeft: number }
    }
    undoSpi.mockImplementationOnce(() => {
      internal.state.undosLeft = 0
      return false
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Undo last move' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(handle().game.getState().isGameOver).toBe(true)
    await waitFor(() => {
      expect(submitScoreMock).toHaveBeenCalledTimes(1)
    })
  })

  it('win -> continue -> stuck -> undo -> finish submits only at finish', async () => {
    await renderStarted()
    setBoard(WIN_PAIR)
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: '2048 reached' })
      ).toBeInTheDocument()
    })
    expect(submitScoreMock).not.toHaveBeenCalled()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Keep playing' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(submitScoreMock).not.toHaveBeenCalled()

    setBoard(STUCK_FINAL)
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: 'No moves left' })
      ).toBeInTheDocument()
    })
    expect(submitScoreMock).not.toHaveBeenCalled()

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Undo last move' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(handle().game.getState().isPaused).toBe(false)
    expect(submitScoreMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'End Game' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await waitFor(() => {
      expect(submitScoreMock).toHaveBeenCalledTimes(1)
    })
  })

  it('Reset starts a fresh decision scope and re-arms the win decision', async () => {
    await renderStarted()
    setBoard(WIN_PAIR)
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: '2048 reached' })
      ).toBeInTheDocument()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Keep playing' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Restart' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    setBoard(WIN_PAIR)
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: '2048 reached' })
      ).toBeInTheDocument()
    })
    expect(handle().game.getState().isPaused).toBe(true)
    expect(submitScoreMock).not.toHaveBeenCalled()
  })

  it('Pause preferences pick the next-run undo budget 0/1/3 and keep sound/motion across restart', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    const group = within(sheetDialog()).getByRole('group', {
      name: 'Undos per dive',
    })
    expect(within(group).getAllByRole('radio')).toHaveLength(3)
    expect(within(group).getByRole('radio', { name: 'One' })).toBeChecked()
    fireEvent.click(within(group).getByRole('radio', { name: 'Three' }))
    await waitFor(() => {
      expect(within(group).getByRole('radio', { name: 'Three' })).toBeChecked()
    })
    expect(handle().game.getState().undosLeft).toBe(1)

    const soundBtn = screen.getByRole('button', { name: /Sound/ })
    const motionBtn = screen.getByRole('button', { name: /Reduced motion/ })
    expect(soundBtn).toHaveAttribute('aria-pressed', 'true')
    expect(motionBtn).toHaveAttribute('aria-pressed', 'false')
    expect(soundBtn).toHaveAccessibleName('Sound')
    expect(motionBtn).toHaveAccessibleName('Reduced motion')
    fireEvent.click(soundBtn)
    fireEvent.click(motionBtn)
    await waitFor(() => {
      expect(soundBtn).toHaveAttribute('aria-pressed', 'false')
      expect(motionBtn).toHaveAttribute('aria-pressed', 'true')
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Restart' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(handle().game.getState().undosLeft).toBe(3)
    expect(document.getElementById('undos-left')?.textContent).toBe('3')

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(screen.getByRole('button', { name: /Sound/ })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    expect(
      screen.getByRole('button', { name: /Reduced motion/ })
    ).toHaveAttribute('aria-pressed', 'true')
    const nextGroup = within(sheetDialog()).getByRole('group', {
      name: 'Undos per dive',
    })
    fireEvent.click(within(nextGroup).getByRole('radio', { name: 'None' }))
    await waitFor(() => {
      expect(
        within(nextGroup).getByRole('radio', { name: 'None' })
      ).toBeChecked()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Restart' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(handle().game.getState().undosLeft).toBe(0)
    expect(document.getElementById('undos-left')?.textContent).toBe('0')
    expect(document.getElementById('undo-btn')?.style.visibility).toBe('hidden')
  })

  it('system-on toggle-off: board and rewards both animate, without site-wide persistence', async () => {
    const media = installReducedMotionMedia(true)
    await renderStarted()
    expect(getRewardReducedMotion()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    const motionBtn = screen.getByRole('button', { name: /Reduced motion/ })
    expect(motionBtn).toHaveAttribute('aria-pressed', 'true')
    const setReducedSpy = vi.spyOn(handle().renderer, 'setReducedMotion')
    fireEvent.click(motionBtn)
    await waitFor(() => {
      expect(motionBtn).toHaveAttribute('aria-pressed', 'false')
    })
    await waitFor(() => {
      expect(setReducedSpy).toHaveBeenLastCalledWith(false)
    })
    expect(getRewardReducedMotion()).toBe(false)
    expect(localStorage.getItem('cetus_preferences')).toBeNull()
    // Explicit toggle wins over later system changes for this mount.
    act(() => {
      media.setMatches(false)
      media.setMatches(true)
    })
    expect(motionBtn).toHaveAttribute('aria-pressed', 'false')
    expect(getRewardReducedMotion()).toBe(false)
  })

  it('system-off toggle-on: board and rewards both reduced, without site-wide persistence', async () => {
    installReducedMotionMedia(false)
    await renderStarted()
    expect(getRewardReducedMotion()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    const motionBtn = screen.getByRole('button', { name: /Reduced motion/ })
    expect(motionBtn).toHaveAttribute('aria-pressed', 'false')
    const setReducedSpy = vi.spyOn(handle().renderer, 'setReducedMotion')
    fireEvent.click(motionBtn)
    await waitFor(() => {
      expect(motionBtn).toHaveAttribute('aria-pressed', 'true')
    })
    await waitFor(() => {
      expect(setReducedSpy).toHaveBeenLastCalledWith(true)
    })
    expect(getRewardReducedMotion()).toBe(true)
    expect(localStorage.getItem('cetus_preferences')).toBeNull()
  })

  it('live system changes before an explicit toggle sync board, rewards and toggle UI', async () => {
    const media = installReducedMotionMedia(false)
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    const motionBtn = screen.getByRole('button', { name: /Reduced motion/ })
    const setReducedSpy = vi.spyOn(handle().renderer, 'setReducedMotion')
    expect(motionBtn).toHaveAttribute('aria-pressed', 'false')
    expect(getRewardReducedMotion()).toBe(false)

    act(() => {
      media.setMatches(true)
    })
    await waitFor(() => {
      expect(motionBtn).toHaveAttribute('aria-pressed', 'true')
      expect(getRewardReducedMotion()).toBe(true)
      expect(setReducedSpy).toHaveBeenLastCalledWith(true)
    })

    act(() => {
      media.setMatches(false)
    })
    await waitFor(() => {
      expect(motionBtn).toHaveAttribute('aria-pressed', 'false')
      expect(getRewardReducedMotion()).toBe(false)
      expect(setReducedSpy).toHaveBeenLastCalledWith(false)
    })
  })

  it('supports older matchMedia addListener/removeListener implementations', async () => {
    const listeners = new Set<() => void>()
    const media = {
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn((listener: () => void) => {
        listeners.add(listener)
      }),
      removeListener: vi.fn((listener: () => void) => {
        listeners.delete(listener)
      }),
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => media),
    })
    const view = await renderStarted()
    expect(getRewardReducedMotion()).toBe(true)
    act(() => {
      media.matches = false
      for (const listener of [...listeners]) {
        listener()
      }
    })
    await waitFor(() => {
      expect(getRewardReducedMotion()).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(
      screen.getByRole('button', { name: /Reduced motion/ })
    ).toHaveAttribute('aria-pressed', 'false')
    view.unmount()
    expect(media.removeListener).toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })

  it('mounts when matchMedia lacks listener methods', async () => {
    const media = {
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => media),
    })
    const view = await renderStarted()
    expect(getRewardReducedMotion()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    const motionBtn = screen.getByRole('button', { name: /Reduced motion/ })
    expect(motionBtn).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(motionBtn)
    await waitFor(() => {
      expect(motionBtn).toHaveAttribute('aria-pressed', 'false')
    })
    expect(getRewardReducedMotion()).toBe(false)
    view.unmount()
    expect(getRewardReducedMotion()).toBeNull()
  })

  it('remount does not resurrect a stale site-wide reduced-motion choice', async () => {
    installReducedMotionMedia(false)
    const first = await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(screen.getByRole('button', { name: /Reduced motion/ }))
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Reduced motion/ })
      ).toHaveAttribute('aria-pressed', 'true')
    })
    expect(getRewardReducedMotion()).toBe(true)
    expect(localStorage.getItem('cetus_preferences')).toBeNull()
    first.unmount()
    expect(getRewardReducedMotion()).toBeNull()

    const second = await renderStarted()
    await waitFor(() => {
      expect(getRewardReducedMotion()).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(
      screen.getByRole('button', { name: /Reduced motion/ })
    ).toHaveAttribute('aria-pressed', 'false')
    expect(localStorage.getItem('cetus_preferences')).toBeNull()
    second.unmount()
  })

  it('replay while a move animation is pending cancels it and renders the empty reset state', async () => {
    await renderStarted()
    const h = handle()
    let resolveAnimation!: () => void
    const pendingAnimation = new Promise<void>(resolve => {
      resolveAnimation = resolve
    })
    const playSpy = vi
      .spyOn(h.renderer, 'playAnimations')
      .mockReturnValue(pendingAnimation)
    const cancelSpy = vi.spyOn(h.renderer, 'cancelAnimations')
    setBoard(PAIR)
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })
    )
    await waitFor(() => {
      expect(playSpy).toHaveBeenCalled()
    })
    expect(h.game.getState().moveCount).toBe(1)

    const renderSpy = vi.spyOn(h.renderer, 'render')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'End Game' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Play again' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    expect(cancelSpy).toHaveBeenCalled()
    expect(h.game.getState().moveCount).toBe(0)
    expect(
      h.game
        .getState()
        .board.flat()
        .every(cell => cell === null)
    ).toBe(true)
    expect(renderSpy).toHaveBeenCalled()
    const lastRendered = renderSpy.mock.calls.at(-1)?.[0] as Game2048State
    expect(lastRendered.board.flat().every(cell => cell === null)).toBe(true)
    expect(
      (h.renderer as unknown as { tileSprites: Map<string, unknown> })
        .tileSprites.size
    ).toBe(0)

    const renderCalls = renderSpy.mock.calls.length
    resolveAnimation()
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    // The cancelled animation continuation never redraws the previous run.
    expect(renderSpy.mock.calls.length).toBe(renderCalls)
    expect(
      (h.renderer as unknown as { tileSprites: Map<string, unknown> })
        .tileSprites.size
    ).toBe(0)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
  })

  it('HUD tracks the next milestone and the terminal fallback; Results reports highest tile, moves and merges', async () => {
    await renderStarted()
    expect(document.getElementById('next-target')?.textContent).toBe('64')
    setBoard([
      [32, 32, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ])
    moveLeft()
    await waitFor(() => {
      expect(document.getElementById('next-target')?.textContent).toBe('128')
    })
    expect(
      document
        .querySelector('[data-milestone="64"]')
        ?.getAttribute('aria-label')
    ).toBe('64, reached')
    expect(
      document
        .querySelector('[data-milestone="128"]')
        ?.getAttribute('aria-label')
    ).toBe('128')
    expect(document.getElementById('score-display')?.textContent).toBe('64')

    act(() => {
      const internal = handle().game as unknown as {
        state: { maxTile: number }
        emitStateChange: () => void
      }
      internal.state.maxTile = 8192
      internal.emitStateChange()
    })
    await waitFor(() => {
      expect(document.getElementById('next-target')?.textContent).toBe(
        'Beyond the chart'
      )
    })
    expect(
      document
        .querySelector('[data-milestone="4096"]')
        ?.getAttribute('aria-label')
    ).toBe('4096, reached')

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'End Game' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(resultStat('Highest tile')).toBe('8192')
    expect(resultStat('Moves made')).toBe('1')
    expect(resultStat('Merges')).toBe('1')
    expect(document.getElementById('final-score')?.textContent).toBe('64')
  })

  it('Help and Records auto-pause a live run and return to their origin', async () => {
    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(handle().game.getState().isPaused).toBe(true)
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(handle().game.getState().isPaused).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(handle().game.getState().isPaused).toBe(true)
    fireEvent.click(within(sheetDialog()).getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(handle().game.getState().isPaused).toBe(false)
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
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    expect(handle().game.getState().isPaused).toBe(true)
  })

  it('guest Records shows sign-in prompts and never fetches private best or commissions', async () => {
    await renderReady()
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

  it('signed-in Records loads personal best, leaderboard and 2048 commissions only when open', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 500 })
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'game-2048',
      gameName: '2048',
      leaderboard: [{ rank: 1, name: 'Nautilus', score: 900 }],
    })
    recordsClient.getChallenges.mockResolvedValue(CHALLENGES)
    await renderReady(true)
    await waitFor(() => {
      expect(recordsClient.getBestScore).toHaveBeenCalledWith('2048')
      expect(screen.getByText('Best · 500')).toBeInTheDocument()
    })
    expect(document.getElementById('game2048-best')?.textContent).toBe('500')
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
      expect(screen.getByText('Power of Two')).toBeInTheDocument()
    })
    expect(screen.getByText('Warm Up')).toBeInTheDocument()
    expect(screen.queryByText('Tetris Only')).not.toBeInTheDocument()
    expect(screen.getByText(/Nautilus/)).toBeInTheDocument()
    expect(recordsClient.getChallenges).toHaveBeenCalledWith({
      signal: expect.any(AbortSignal),
    })
  })

  it('commission error with a working leaderboard keeps the leaderboard, leaves focus, and Retry refreshes', async () => {
    recordsClient.getBestScore.mockResolvedValue({ bestScore: 500 })
    recordsClient.getLeaderboard.mockResolvedValue({
      gameId: 'game-2048',
      gameName: '2048',
      leaderboard: [{ rank: 1, name: 'Nautilus', score: 900 }],
    })
    recordsClient.getChallenges
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(CHALLENGES)
    await renderReady(true)
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(
        screen.getByText('Commissions are unavailable.')
      ).toBeInTheDocument()
    })
    expect(screen.getByText(/Nautilus/)).toBeInTheDocument()
    expect(sheetDialog().querySelector('.std-sheet-title')).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(screen.getByText('Power of Two')).toBeInTheDocument()
    })
    expect(recordsClient.getChallenges).toHaveBeenCalledTimes(2)
    expect(
      screen.queryByText('Commissions are unavailable.')
    ).not.toBeInTheDocument()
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
    setBoard(STUCK_FINAL)
    handle().game.addScore(30, 'test')
    moveLeft()
    await waitFor(() => {
      expect(
        within(sheetDialog()).getByRole('heading', { name: 'No moves left' })
      ).toBeInTheDocument()
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Finish' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    await waitFor(() => {
      expect(document.getElementById('game2048-best')?.textContent).toBe('34')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(document.querySelectorAll('#recent-dives li')).toHaveLength(1)
    expect(document.querySelector('#recent-dives')?.textContent).toContain(
      'Tile 256'
    )

    await act(async () => {
      resolveSave({ success: true })
    })
    await waitFor(() => {
      expect(document.querySelectorAll('#recent-dives li')).toHaveLength(1)
    })
    expect(document.getElementById('empty-log')).toBeNull()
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
    render(<Game2048Screen signedIn />)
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
      handle().game.addScore(20, 'test')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'pause')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'End Game' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Play again' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(recordsClient.getBestScore).toHaveBeenCalledTimes(2)
    await waitFor(() => {
      expect(screen.getByText('Best · —')).toBeInTheDocument()
    })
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
      expect(handle().game.getState().isPaused).toBe(true)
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
    expect(handle().game.getState().isPaused).toBe(true)
    reward.remove()
  })

  it('shows a retryable Start error when start throws and recovers on Retry', async () => {
    await renderReady()
    const startSpy = vi
      .spyOn(handle().game, 'start')
      .mockImplementationOnce(() => {
        throw new Error('start failed')
      })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not start the run.'
      )
    })
    expect(handle().game.getState().isActive).toBe(false)
    startSpy.mockRestore()
    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(handle().game.getState().isActive).toBe(true)
    })
  })

  it('guards a repeated Start click to one run', async () => {
    await renderReady()
    const startSpy = vi.spyOn(handle().game, 'start')
    const start = screen.getByRole('button', { name: 'Start' })
    act(() => {
      start.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      start.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(startSpy).toHaveBeenCalledTimes(1)
  })
})
