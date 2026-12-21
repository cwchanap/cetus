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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import {
  BaseGame,
  type BaseGameConfig,
  type BaseGameState,
  type BaseGameStats,
} from '@cetus/games'
import { GameID } from '@cetus/shared/games'
import { GameSheet } from '@/components/games/standard/GameSheet'
import {
  HELP_SHEET_DEFAULT_TITLE,
  HelpSheet,
  PauseSheet,
  RecordLine,
  RecordsSheet,
  ResultsSheet,
  SaveStatusLine,
  StartEyebrow,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import { ShellTools } from '@/components/games/standard/ShellTools'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'
import { installDialogStubs } from '@/test/dialog-stubs'

const { initGameMock, recordsClient, captureBestBaselineMock } = vi.hoisted(
  () => ({
    initGameMock: vi.fn(),
    recordsClient: {
      getBestScore: vi.fn(),
      getLeaderboard: vi.fn(),
    },
    captureBestBaselineMock: vi.fn(),
  })
)

// The hook's records composition builds its default client from this
// factory; tests observe fetches through the shared fake and keep every
// real fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

// Spy wrapper around the real captureBestBaseline: the hook calls it in
// its Start handler; the spy proves the call without changing behavior.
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

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to
// the hook and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Projected fields the harness projector reads.
      snake: [1, 2, 3],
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
  // reaches it (the S2 double-start test asserts on this counter).
  onGameStartCount = 0

  protected override onGameStart(): void {
    this.onGameStartCount += 1
  }
}

interface HookInit {
  game: StubGame
  renderer: Record<string, never>
  cleanup: () => void
  restart: () => void
  getState: () => BaseGameState
  // Optional like BaseGameScreenInit: the End Game fallback test omits it
  // (Quick Math's initializer shape).
  endGame?: () => Promise<void>
}

interface HookProjected {
  length: number
}

type WindowWithHookGame = Window & {
  hookGame?: {
    cleanup: () => void
    getResult?: () => {
      score: number
      saveStatus?: string
      stats?: { maxLength?: number }
    } | null
  }
}

/** Stable null-session default so SSR markup matches the idle route. */
const HOOK_IDLE: GameSessionSnapshot<HookProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: 60,
  projected: { length: 3 },
  result: null,
}

// Failure injection for the session-creation-gating test (null otherwise).
let projectorFailure: Error | null = null

function createHookProjector() {
  if (projectorFailure) {
    throw projectorFailure
  }
  let cached: HookProjected = HOOK_IDLE.projected
  return (state: BaseGameState): HookProjected => {
    const snake = (state as { snake?: unknown[] }).snake ?? []
    if (cached.length !== snake.length) {
      cached = { length: snake.length }
    }
    return cached
  }
}

const HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: <p>Harness rules copy.</p>,
  },
]

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

function boardHost(): HTMLElement {
  const host = document.getElementById('hook-game-container')
  if (!host) {
    throw new Error('board host missing')
  }
  return host
}

/**
 * Module-level loader (constant per screen mount, like the screens'
 * dynamic-import dispatches): hands the mocked initializer to the hook.
 */
async function importInit(): Promise<
  (container: HTMLElement) => Promise<HookInit | undefined>
> {
  return initGameMock
}

/**
 * Minimal screen wiring the shared hook exactly like SnakeScreen and
 * MineGridScreen do: real shell chrome (board host, tools row, focus
 * handling) and real sheets — no game-specific extras beyond the sheet
 * switch both pilots share.
 */
function HookScreen({ signedIn = false }: { signedIn?: boolean }) {
  const {
    boardRef,
    game,
    snapshot,
    actions,
    capabilities,
    sheetState,
    send,
    records,
    initError,
    startError,
    retryInit,
    handleStart,
    handleRestart,
    handleEndGame,
  } = useBaseGameScreen({
    gameId: GameID.SNAKE,
    signedIn,
    idleSnapshot: HOOK_IDLE,
    createProjector: createHookProjector,
    importInit,
    windowKey: 'hookGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }
  const handlePause = () => {
    actions.pause()
    send({ type: 'pause' })
  }
  const handleResume = () => {
    send({ type: 'resume' })
  }

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet

  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'pause':
        sheetTitle = 'Paused'
        sheetContent = (
          <PauseSheet
            onResume={handleResume}
            onRestart={handleRestart}
            onEndGame={handleEndGame}
            onHelp={() => send({ type: 'openHelp' })}
            resumeOnKeyP
          />
        )
        break
      case 'results':
        sheetTitle = 'Run complete'
        sheetContent = (
          <ResultsSheet
            outcome="Run complete"
            score={snapshot.result?.score ?? snapshot.score}
            stats={[{ label: 'Length', value: snapshot.projected.length }]}
            record={
              <RecordLine
                display={recordDisplay(snapshot.result)}
                score={snapshot.result?.score ?? snapshot.score}
              />
            }
            saveStatus={
              <SaveStatusLine
                status={snapshot.result?.saveStatus}
                code={snapshot.result?.saveCode}
                signedIn={signedIn}
              />
            }
            onPlayAgain={handleRestart}
            onRecords={openRecords}
          />
        )
        break
      case 'start':
        sheetTitle = 'Hook Game'
        sheetContent = (
          <StartSheet
            gameTitle="Hook Game"
            rules={['Harness rule one', 'Harness rule two']}
            onStart={handleStart}
            startDisabled={game === null}
            onHelp={() => send({ type: 'openHelp' })}
            onRecords={openRecords}
            error={
              initError ? (
                <>
                  Could not load the game.{' '}
                  <button type="button" onClick={retryInit}>
                    Retry
                  </button>
                </>
              ) : startError ? (
                <>
                  Could not start the run.{' '}
                  <button type="button" onClick={handleStart}>
                    Retry
                  </button>
                </>
              ) : undefined
            }
          />
        )
        break
      case 'help':
        sheetTitle = HELP_SHEET_DEFAULT_TITLE
        sheetContent = (
          <HelpSheet
            sections={HELP_SECTIONS}
            onBack={() => send({ type: 'back' })}
          />
        )
        break
      case 'records':
        sheetTitle = 'Records'
        sheetContent = (
          <RecordsSheet
            signedIn={signedIn}
            best={signedIn ? best : null}
            leaderboard={leaderboard}
            onBack={() => send({ type: 'back' })}
          />
        )
        break
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.SNAKE}
      title="Hook Game"
      phase={snapshot.status}
      tools={
        <ShellTools
          onHelp={() => send({ type: 'openHelp' })}
          onRecords={openRecords}
          running={running}
          pausable={capabilities.pausable}
          onPause={handlePause}
        />
      }
      hud={[{ label: 'Score', value: snapshot.score, id: 'hook-score' }]}
      timerFraction={snapshot.timeRemaining / 60}
      board={null}
      boardHostRef={boardRef}
      boardId="hook-game-container"
      boardMaxPx={500}
    >
      <GameSheet
        open={sheet !== null}
        sheet={sheet ?? 'start'}
        title={sheetTitle}
        eyebrow={
          sheet === 'start' ? (
            <StartEyebrow best={startBest === null ? '—' : String(startBest)} />
          ) : undefined
        }
        mandatory={sheet === 'start' || sheet === 'results'}
        onDismiss={
          sheet === 'pause' || sheet === 'help' || sheet === 'records'
            ? () => send({ type: 'back' })
            : undefined
        }
      >
        <button
          type="button"
          data-testid="start-probe"
          onClick={handleStart}
          hidden
        />
        {sheetContent}
      </GameSheet>
    </StandardGameShell>
  )
}

async function renderReady() {
  const view = render(<HookScreen />)
  await waitFor(() => {
    expect(initGameMock).toHaveBeenCalledTimes(1)
  })
  // The session commits a tick after init resolves — wait, never assume.
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  return view
}

describe('useBaseGameScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let endGameMock: Mock
  let submitScoreMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    captureBestBaselineMock.mockReset()
    projectorFailure = null
    restoreDialogStubs = installDialogStubs()
    submitScoreMock = vi.fn(async () => ({ success: true }))
    stubGame = new StubGame(GameID.SNAKE, {
      duration: 60,
      pausable: true,
      resettable: true,
      submitScore: submitScoreMock,
    })
    cleanupMock = vi.fn()
    endGameMock = vi.fn(() => stubGame.end())
    initGameMock.mockImplementation(
      async (container: HTMLElement): Promise<HookInit | undefined> => {
        void container
        return {
          game: stubGame,
          renderer: {} as Record<string, never>,
          cleanup: cleanupMock,
          restart: () => stubGame.reset(),
          getState: () => stubGame.getState(),
          endGame: endGameMock,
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

  it('mounts the initializer on the board host and publishes the debug handle', async () => {
    const { container } = render(<HookScreen />)

    const host = container.querySelector('#hook-game-container')
    expect(host).not.toBeNull()

    await waitFor(() => {
      expect(initGameMock).toHaveBeenCalledTimes(1)
    })
    expect(initGameMock).toHaveBeenCalledWith(host)
    expect((window as WindowWithHookGame).hookGame).toBeDefined()
  })

  it('surfaces fatal init errors and Retry re-runs initialization', async () => {
    initGameMock.mockResolvedValue(undefined)
    render(<HookScreen />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    initGameMock.mockImplementation(
      async (container: HTMLElement): Promise<HookInit | undefined> => {
        void container
        return {
          game: stubGame,
          renderer: {} as Record<string, never>,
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
    expect(initGameMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // Regression (HPA-1292 review): the game used to be published before
  // session creation, so a projector/session failure left Start enabled
  // with no session behind it — Start could only dismiss the sheet as a
  // no-op. The game publishes only once the session exists.
  it('keeps Start disabled when session creation throws; Retry recovers', async () => {
    projectorFailure = new Error('projector failed')
    render(<HookScreen />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    // The failed attempt published neither the game nor the debug handle.
    expect((window as WindowWithHookGame).hookGame).toBeUndefined()
    expect(cleanupMock).toHaveBeenCalledTimes(1)

    projectorFailure = null
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(initGameMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect((window as WindowWithHookGame).hookGame).toBeDefined()
    // Retrying did not clean the failed attempt a second time.
    expect(cleanupMock).toHaveBeenCalledTimes(1)
  })

  // The debug handle's read-only session accessor (re-review round 4):
  // E2E polls getResult() to await a settled save before replaying.
  it('the debug handle exposes the session result — null before finish, the settled result after', async () => {
    render(<HookScreen />)
    await waitFor(() => {
      expect(initGameMock).toHaveBeenCalledTimes(1)
    })
    const handle = (window as WindowWithHookGame).hookGame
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

  it('ignores a Start invocation before initialization resolves', async () => {
    let resolveInit: (init: HookInit | undefined) => void = () => {}
    initGameMock.mockImplementation(
      () =>
        new Promise<HookInit | undefined>(resolve => {
          resolveInit = resolve
        })
    )
    render(<HookScreen />)
    await waitFor(() => {
      expect(initGameMock).toHaveBeenCalledTimes(1)
    })

    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    fireEvent.click(screen.getByTestId('start-probe'))
    resolveInit({
      game: stubGame,
      renderer: {} as Record<string, never>,
      cleanup: cleanupMock,
      restart: () => stubGame.reset(),
      getState: () => stubGame.getState(),
      endGame: () => stubGame.end(),
    })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(stubGame.onGameStartCount).toBe(0)
    expect(stubGame.getState().isActive).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.onGameStartCount).toBe(1)
    expect(stubGame.getState().isActive).toBe(true)
  })

  it('Start closes the dialog, focuses the board host and runs', async () => {
    await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(boardHost()).toHaveFocus()
    })

    expect(stubGame.getState().isActive).toBe(true)
    expect(stubGame.getState().gameStarted).toBe(true)
  })

  it('a rapid double click on Start is accepted ONCE (S2: one accepted start per attempt)', async () => {
    await renderReady()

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

  it('a thrown start keeps the Start sheet with a Retry that restarts cleanly', async () => {
    await renderReady()

    vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      throw new Error('start failed')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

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
    await renderReady()

    const gameInternals = stubGame as unknown as { state: BaseGameState }
    const startSpy = vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      // BaseGame marks the run active BEFORE the throwing step (e.g. the
      // timer start) and this failure emits NO event — the session's
      // cached snapshot still reports idle, so recovery cannot probe it
      // and must reset unconditionally.
      gameInternals.state.isActive = true
      gameInternals.state.gameStarted = true
      throw new Error('timer start failed')
    })
    const resetSpy = vi.spyOn(stubGame, 'reset')

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

    expect(startSpy.mock.calls).toHaveLength(1)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    // The recovery reset runs immediately after the throwing start: once
    // for the attempt's leading reset, once for recovery. No half-started
    // run is left active behind the Start sheet.
    expect(resetSpy.mock.calls).toHaveLength(2)
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().gameStarted).toBe(false)

    // Retry: reset first (leading reset on each attempt), then a clean
    // start — running, sheet closed, board focused.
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
    await renderReady()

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

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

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

  it('a throwing reset on Retry keeps the error with Retry available; the next Retry completes', async () => {
    await renderReady()

    const gameInternals = stubGame as unknown as { state: BaseGameState }
    const startSpy = vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      gameInternals.state.isActive = true
      gameInternals.state.gameStarted = true
      throw new Error('start failed')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )

    // First Retry: the reset itself throws — the Start sheet must keep
    // the actionable error with Retry still available.
    vi.spyOn(stubGame, 'reset').mockImplementationOnce(() => {
      throw new Error('reset failed')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(sheetDialog().open).toBe(true)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the run.'
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    // start was never re-reached: the reset throw short-circuits it.
    expect(startSpy.mock.calls).toHaveLength(1)

    // Second Retry (both once-mocks consumed): reset + start succeed.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(boardHost()).toHaveFocus()
  })

  it('Restart from Pause returns to the Start sheet without auto-start', async () => {
    await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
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
    await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    stubGame.addScore(5, 'test')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))

    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    expect(endGameMock).toHaveBeenCalledTimes(1)
    expect(stubGame.getState().isGameOver).toBe(true)
    expect(document.querySelector('#final-score')?.textContent).toBe('5')
  })

  // Regression (HPA-1292 review): initializers without a pre-shell end
  // (Quick Math exposes only `game` + `cleanup`) must not make the shared
  // End Game a silent no-op — fall back to the BaseGame's own end.
  it('End Game falls back to game.end() when the initializer has no endGame', async () => {
    initGameMock.mockImplementation(
      async (container: HTMLElement): Promise<HookInit | undefined> => {
        void container
        return {
          game: stubGame,
          renderer: {} as Record<string, never>,
          cleanup: cleanupMock,
          restart: () => stubGame.reset(),
          getState: () => stubGame.getState(),
        }
      }
    )
    await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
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
  })

  it('Play again returns to the Start sheet with the game idle', async () => {
    await renderReady()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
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

  it('wires exactly one end listener while mounted (single toast owner)', async () => {
    await renderReady()
    // The session adapter owns the only 'end' listener the hook creates;
    // the toast forwarder is attached once inside the real initializer
    // (asserted there), never duplicated on the hook side.
    expect(stubGame.listenerCount('end')).toBe(1)
  })

  it('cleans up an initializer that resolves after unmount without publishing the debug handle', async () => {
    let resolveInit: (init: HookInit | undefined) => void = () => {}
    initGameMock.mockImplementation(
      () =>
        new Promise<HookInit | undefined>(resolve => {
          resolveInit = resolve
        })
    )
    const { unmount } = render(<HookScreen />)
    await waitFor(() => {
      expect(initGameMock).toHaveBeenCalledTimes(1)
    })

    unmount()
    resolveInit({
      game: stubGame,
      renderer: {} as Record<string, never>,
      cleanup: cleanupMock,
      restart: () => stubGame.reset(),
      getState: () => stubGame.getState(),
      endGame: () => stubGame.end(),
    })

    await waitFor(() => {
      expect(cleanupMock).toHaveBeenCalledTimes(1)
    })
    expect((window as WindowWithHookGame).hookGame).toBeUndefined()
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = await renderReady()

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect((window as WindowWithHookGame).hookGame).toBeUndefined()
    // Session adapter events and any initializer listeners are gone —
    // including the adapter's score-update subscription (restored coverage
    // from the pre-extraction Snake suite).
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('state-change')).toBe(0)
    expect(stubGame.listenerCount('score-update')).toBe(0)
  })

  it('cleans up an initializer that resolves after unmount', async () => {
    let resolveInit!: (value: HookInit) => void
    initGameMock.mockImplementationOnce(
      () =>
        new Promise<HookInit>(resolve => {
          resolveInit = resolve
        })
    )
    const view = render(<HookScreen />)
    await waitFor(() => {
      expect(initGameMock).toHaveBeenCalledTimes(1)
    })
    // Unmount while the initializer is still in flight, then let it
    // resolve: the mounted renderer must be torn down, not leaked, and
    // no debug handle may appear.
    view.unmount()
    delete (window as WindowWithHookGame).hookGame
    resolveInit({
      game: stubGame,
      renderer: {},
      cleanup: cleanupMock,
      restart: () => {},
      getState: () => stubGame.getState(),
    })
    await waitFor(() => {
      expect(cleanupMock).toHaveBeenCalledTimes(1)
    })
    expect((window as WindowWithHookGame).hookGame).toBeUndefined()
    // The disposed resolution returned before the session existed, so the
    // adapter never subscribed and no listeners leak on the stub.
    expect(stubGame.listenerCount('end')).toBe(0)
  })
})
