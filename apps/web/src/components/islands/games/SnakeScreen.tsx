import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  createBaseGameSession,
  useGameSession,
  type GameSession,
  type GameSessionSnapshot,
} from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import type { SnakeState, SnakeStats } from '@cetus/games/snake/types'
import { DirectionPad } from '@/components/games/standard/DirectionPad'
import { GameSheet } from '@/components/games/standard/GameSheet'
import {
  HELP_SHEET_DEFAULT_TITLE,
  HelpSheet,
  PauseSheet,
  RecordsSheet,
  ResultsSheet,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import {
  captureBestBaseline,
  hasResolvedBest,
  useGameRecords,
  type BestBaseline,
} from '@/components/games/standard/useGameRecords'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useGameSheets } from '@/components/games/standard/useGameSheets'
import type { SnakeInitResult } from '@/lib/games/snake/initFramework'

interface SnakeProjected {
  length: number
  foodsEaten: number
}

type WindowWithSnakeGame = Window & { snakeGame?: SnakeInitResult }

const INITIAL_TIME = 60

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_SNAKE_SNAPSHOT: GameSessionSnapshot<SnakeProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: INITIAL_TIME,
  projected: { length: 3, foodsEaten: 0 },
  result: null,
}

/**
 * Project the Snake HUD fields with a stable reference for unchanged
 * values — the session adapter requires it to keep `useSyncExternalStore`
 * from notifying on every fresh `getState()` object.
 */
function createSnakeProjector() {
  let cached: SnakeProjected = IDLE_SNAKE_SNAPSHOT.projected
  return (state: BaseGameState): SnakeProjected => {
    const snakeState = state as SnakeState
    if (
      cached.length !== snakeState.snake.length ||
      cached.foodsEaten !== snakeState.foodsEaten
    ) {
      cached = {
        length: snakeState.snake.length,
        foodsEaten: snakeState.foodsEaten,
      }
    }
    return cached
  }
}

const SNAKE_RULES = [
  'Eat food to grow longer',
  "Don't hit the walls or your own tail",
  'Survive 60 seconds; each food scores 10',
]

// Help content only (pure information); the note slot stays unused here —
// Snake is pausable, so no nonpausable warning applies.
const SNAKE_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Steer the snake with Arrows or WASD and eat food to grow longer
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Don't hit the walls or your own tail</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>The run lasts 60 seconds — survive them</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Each food eaten adds 10 points; your final score is the food total when
        the run ends. There is no time bonus.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Arrows or WASD steer · P pauses · on touch, use the on-screen D-pad.
      </p>
    ),
  },
]

/**
 * Snake route island on the standard game shell (HPA-1293). React owns the
 * HUD, sheets and D-pad via `useGameSession` + `useGameSheets`; the effect
 * imports the browser initializer, mounts it on the shell's board host ref
 * and publishes `window.snakeGame`. The board (canvas + renderer + run) is
 * never unmounted while a sheet opens. Teardown disposes the session, runs
 * the initializer cleanup (render loop, keyboard/unload listeners, Pixi
 * renderer) once and clears the debug handle only if it still points at
 * this instance.
 */
export default function SnakeScreen({ signedIn }: { signedIn: boolean }) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<SnakeInitResult | null>(null)
  const [session, setSession] = useState<GameSession<SnakeProjected> | null>(
    null
  )
  const [initError, setInitError] = useState(false)
  // Re-running the mount effect re-runs initialization (Retry).
  const [initAttempt, setInitAttempt] = useState(0)
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_SNAKE_SNAPSHOT
  )

  useEffect(() => {
    let disposed = false
    let createdSession: GameSession<SnakeProjected> | null = null
    let init: SnakeInitResult | null = null

    const mount = async () => {
      const container = boardRef.current
      if (!container) {
        return
      }
      try {
        const { initSnakeGameFramework } =
          await import('@/lib/games/snake/initFramework')
        if (disposed) {
          return
        }
        const result = await initSnakeGameFramework(container)
        if (disposed) {
          result?.cleanup()
          return
        }
        if (!result) {
          // Fatal renderer failure — surfaced through the Start sheet.
          setInitError(true)
          return
        }
        init = result
        initRef.current = result
        createdSession = createBaseGameSession(
          result.game,
          createSnakeProjector()
        )
        ;(window as WindowWithSnakeGame).snakeGame = result
        setSession(createdSession)
      } catch {
        if (!disposed) {
          setInitError(true)
        }
      }
    }
    void mount()

    return () => {
      disposed = true
      createdSession?.dispose()
      init?.cleanup()
      initRef.current = null
      const debugHandle = (window as WindowWithSnakeGame).snakeGame
      if (debugHandle === init) {
        delete (window as WindowWithSnakeGame).snakeGame
      }
    }
  }, [initAttempt])

  const { state: sheetState, send } = useGameSheets({
    status: snapshot.status,
    pausable: capabilities.pausable,
    pause: () => actions.pause(),
    resume: () => actions.resume(),
  })

  // Records data (HPA-1293): private best only while signed in, public
  // leaderboard only while the Records sheet is open.
  const { best, leaderboard, refreshAll } = useGameRecords({
    gameId: GameID.SNAKE,
    signedIn,
    leaderboardEnabled: sheetState.sheet === 'records',
  })

  // Pre-run best snapshot for the Results record line (next task): taken
  // at ACTUAL start from the authoritative fetch — a successful null is a
  // known "no record yet" — and never replaced by post-submit values.
  // Start never waits for it.
  const baselineRef = useRef<BestBaseline>({ status: 'unknown' })

  // Save-settlement tracking across runs: 'saved'/'unconfirmed' settles
  // a save with one refreshAll. A reset while the save is still pending
  // never sees that settle (the adapter drops the superseded run's late
  // result), so the reset sets a DETERMINISTIC stale mark {pendingScore}
  // and refreshes best-effort: while the mark is set the Start best
  // shows '—' and the next baseline is 'unknown' — never a possibly
  // outdated number. The mark is cleared only when a successful best
  // refresh reaches at least the pending score (the POST committed, or
  // a better record exists), on Records entry (the sheet then shows the
  // authoritative server state), or on unmount. A smaller best keeps
  // the mark.
  const [staleBest, setStaleBest] = useState<{ pendingScore: number } | null>(
    null
  )
  // Whether a best refresh has been observed in flight since the mark
  // was set — the clear rule must only judge POST-refresh data, never
  // the pre-refresh snapshot that was current when the mark was set.
  const markedRefreshRef = useRef(false)
  // One freshness verdict shared by the Start display and the start
  // capture (they must never disagree): the stale mark poisons the
  // otherwise-resolved best — the capture sees null ('unknown') and the
  // display shows '—'.
  const resolvedBest = signedIn ? best : null
  const currentBest = staleBest === null ? resolvedBest : null

  const handleStart = () => {
    baselineRef.current = captureBestBaseline(currentBest)
    actions.start()
    send({ type: 'started' })
  }
  // Every Records entry is this one wrapper, so the entry refresh is
  // effect-free — no effect watches sheet transitions. Entry also clears
  // the stale mark: the sheet's refreshed data is the authoritative
  // server state, so Start may trust it again once it resolves.
  // shortcut: a Records entry while the POST is still in flight clears
  // the mark early — the sheet's authoritative view covers it.
  const openRecords = () => {
    setStaleBest(null)
    refreshAll()
    send({ type: 'openRecords' })
  }
  const handlePause = () => {
    // The reducer never pauses on its own; the Pause tool pairs the sheet
    // event with its own pause call. Keyboard P reconciles instead.
    actions.pause()
    send({ type: 'pause' })
  }
  const handleResume = () => {
    send({ type: 'resume' })
  }
  // Restart (Pause) and Play again (Results): reset to the Start sheet —
  // never a silent auto-start. Resetting while the save is still pending
  // never sees the settle event (the superseded run's late result is
  // dropped), so mark the best stale and refresh best-effort.
  const handleRestart = () => {
    const finished = snapshot.result
    if (finished?.saveStatus === 'pending') {
      markedRefreshRef.current = false
      setStaleBest({ pendingScore: finished.score })
      refreshAll()
    }
    actions.reset()
    send({ type: 'playAgain' })
  }
  // The pre-shell End Game action, preserved: it ends the run through the
  // game so Results arrives via the real finished transition.
  const handleEndGame = () => {
    void initRef.current?.endGame()
  }
  const retryInit = () => {
    setInitError(false)
    setInitAttempt(attempt => attempt + 1)
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as SnakeStats | undefined
  // Start's best display: the same freshness verdict as the capture
  // (currentBest) — known value or '—'; a marked-stale or unresolved
  // best is never silently presented as current.
  const startBest =
    hasResolvedBest(currentBest) && currentBest.data.bestScore !== null
      ? String(currentBest.data.bestScore)
      : '—'

  // Refresh the authoritative records once the run's save settles
  // ('saved'/'unconfirmed' arrive with the structured end event after the
  // score POST resolves). The settle is async adapter state, not a send
  // path, so one small effect is the honest place for this refresh —
  // batched arrivals ('saved' as the first observed status) settle too.
  const saveStatus = snapshot.result?.saveStatus
  const prevSaveStatusRef = useRef(saveStatus)
  useEffect(() => {
    const prev = prevSaveStatusRef.current
    prevSaveStatusRef.current = saveStatus
    if (
      (saveStatus === 'saved' || saveStatus === 'unconfirmed') &&
      prev !== saveStatus
    ) {
      refreshAll()
    }
  }, [saveStatus, refreshAll])

  // Stale-mark clear: a successful best refresh (no error, not loading)
  // at or above the pending score proves the POST committed or a better
  // record exists; a smaller best keeps the mark. The refresh must have
  // actually run since the mark was set (markedRefreshRef) — otherwise
  // the effect phase would judge the pre-refresh snapshot the mark was
  // set against. Records entry clears in openRecords; unmount drops the
  // state.
  useEffect(() => {
    if (staleBest === null) {
      return
    }
    if (best.loading) {
      markedRefreshRef.current = true
      return
    }
    if (
      markedRefreshRef.current &&
      best.error === null &&
      best.data !== undefined &&
      best.data.bestScore !== null &&
      best.data.bestScore >= staleBest.pendingScore
    ) {
      setStaleBest(null)
    }
  }, [best, staleBest])

  const sheet = sheetState.sheet
  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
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
            stats={[
              {
                label: 'Final length',
                value: resultStats?.maxLength ?? snapshot.projected.length,
              },
              {
                label: 'Food eaten',
                value: resultStats?.foodsEaten ?? snapshot.projected.foodsEaten,
              },
              {
                label: 'Survived',
                value: `${Math.floor(
                  resultStats?.timeElapsed ??
                    INITIAL_TIME - snapshot.timeRemaining
                )}s`,
              },
            ]}
            onPlayAgain={handleRestart}
            onRecords={openRecords}
          />
        )
        break
      case 'start':
        sheetTitle = 'Snake'
        sheetContent = (
          <StartSheet
            gameTitle="Snake"
            rules={SNAKE_RULES}
            // Freshness-checked above: known value or '—'.
            best={startBest}
            onStart={handleStart}
            startDisabled={session === null}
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
              ) : undefined
            }
          />
        )
        break
      case 'help':
        sheetTitle = HELP_SHEET_DEFAULT_TITLE
        sheetContent = (
          <HelpSheet
            sections={SNAKE_HELP_SECTIONS}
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
      title="Snake"
      phase={snapshot.status}
      tools={
        <>
          {/* Rendered in every phase; the modal makes it inert while a
              sheet is open, so no phase guard is needed. */}
          <button
            type="button"
            aria-label="How to play"
            onClick={() => send({ type: 'openHelp' })}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
              <circle cx="12" cy="17" r=".5" fill="currentColor" />
            </svg>
          </button>
          <button type="button" aria-label="Records" onClick={openRecords}>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M8 21h8M12 17v4M17 4H7v6a5 5 0 0 0 10 0V4Z" />
              <path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3" />
            </svg>
          </button>
          {running && capabilities.pausable ? (
            <button type="button" aria-label="Pause" onClick={handlePause}>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M9 5v14M15 5v14" />
              </svg>
            </button>
          ) : undefined}
        </>
      }
      hud={[
        { label: 'Score', value: snapshot.score, id: 'snake-score' },
        {
          label: 'Time',
          value: Math.ceil(snapshot.timeRemaining),
          id: 'snake-time',
        },
        {
          label: 'Length',
          value: snapshot.projected.length,
          id: 'snake-length',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={null}
      boardHostRef={boardRef}
      // The frozen e2e id the renderer selector and coverage spec rely on.
      boardId="snake-container"
      hint="Arrows / WASD steer · P pauses"
      dock={
        <DirectionPad
          onPress={direction =>
            initRef.current?.game.changeDirection(direction)
          }
          layout={{ up: 'up', down: 'down', left: 'left', right: 'right' }}
          disabled={!(running && sheet === null)}
          className="hidden [@media(pointer:coarse)]:grid [@media(hover:none)]:grid"
        />
      }
      boardMaxPx={500}
    >
      {/* One persistent sheet dialog: content/title swap in place, the
          board is never unmounted. Start/Results are mandatory. */}
      <GameSheet
        open={sheet !== null}
        sheet={sheet ?? 'start'}
        title={sheetTitle}
        mandatory={sheet === 'start' || sheet === 'results'}
        onDismiss={
          sheet === 'pause' || sheet === 'help' || sheet === 'records'
            ? () => send({ type: 'back' })
            : undefined
        }
      >
        {sheetContent}
      </GameSheet>
    </StandardGameShell>
  )
}
