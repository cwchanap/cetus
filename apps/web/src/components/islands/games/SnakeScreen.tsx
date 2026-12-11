import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  createBaseGameSession,
  useGameSession,
  type GameSession,
  type GameSessionSnapshot,
} from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState, GameEvent } from '@cetus/games'
import type { SnakeState, SnakeStats } from '@cetus/games/snake/types'
import { DirectionPad } from '@/components/games/standard/DirectionPad'
import { GameSheet } from '@/components/games/standard/GameSheet'
import {
  HELP_SHEET_DEFAULT_TITLE,
  HelpSheet,
  PauseSheet,
  RecordLine,
  RecordsSheet,
  ResultsSheet,
  SaveStatusLine,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import {
  UNKNOWN_BASELINE,
  resolveRecordDisplay,
} from '@/components/games/standard/recordDisplay'
import {
  captureBestBaseline,
  hasResolvedBest,
  useGameRecords,
  type BestBaseline,
} from '@/components/games/standard/useGameRecords'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useGameSheets } from '@/components/games/standard/useGameSheets'
import type { BestScoreResponse } from '@cetus/shared/api-dto'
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
        // E2E accessor (documented on SnakeInitResult): the session
        // adapter owns the finished result, so the read-only getter is
        // attached here, from the session this island created. Detached
        // clone per call (nested stats included): a debug caller must
        // not mutate what the app reads.
        result.getResult = () => {
          const finished = createdSession?.getCachedSnapshot().result ?? null
          return finished ? structuredClone(finished) : null
        }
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
  // never sees that settle through the snapshot (the adapter drops the
  // superseded run's late result), so the reset sets a DETERMINISTIC
  // stale mark over the pending saves tracked per runId below — the
  // threshold is the MAX pending score — and refreshes best-effort:
  // while the mark is set the Start best shows '—' and the next
  // baseline is 'unknown' — never a possibly outdated number. The mark
  // clears ONLY when a resolved error-free best refresh arrives with
  // NEW data (see lastJudgedRef) reaching at least the MAX pending
  // score (the POST committed, or a better record exists), or when
  // every tracked pending save has settled FAILED (the settle listener
  // drops failed runIds and recomputes the MAX — failing the maximum
  // must not clear the mark while a lower save is still pending, or
  // the next baseline could trust a best that save is about to beat).
  // A Records fetch that resolves below the pending score NEVER clears
  // the mark: it may have read server state from before the
  // still-pending POST committed. A smaller best keeps the mark; a
  // failed refresh keeps the old data object and never clears it.
  const [pendingSaves, setPendingSaves] = useState<ReadonlyMap<number, number>>(
    () => new Map()
  )
  const pendingScore =
    pendingSaves.size === 0 ? null : Math.max(...pendingSaves.values())
  // The resolved best.data object last judged against the mark,
  // initialized to the object present when the mark is set: only a
  // DIFFERENT data object is fresh evidence and gets judged. Object
  // identity — not the loading flag — makes this work whether or not
  // React commits an intermediate loading render (a fast refresh can
  // batch loading+success into a single render).
  const lastJudgedRef = useRef<BestScoreResponse | undefined>(undefined)
  // One freshness verdict shared by the Start display and the start
  // capture (they must never disagree): the stale mark poisons the
  // otherwise-resolved best — the capture sees null ('unknown') and the
  // display shows '—'.
  const resolvedBest = signedIn ? best : null
  const currentBest = pendingScore === null ? resolvedBest : null

  const handleStart = () => {
    baselineRef.current = captureBestBaseline(currentBest)
    actions.start()
    send({ type: 'started' })
  }
  // Every Records entry is this one wrapper, so the entry refresh is
  // effect-free — no effect watches the sheet for entry. Entering
  // Records never clears the stale mark by itself: a below-threshold
  // resolution may predate the pending POST's commit (see above).
  const openRecords = () => {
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
    // Track only positive signed-in saves: guests never fetch a best, and
    // a 0-point save can never clear the mark against a null best (the
    // judgment requires bestScore >= pendingScore with bestScore !== null),
    // so tracking either would poison every later baseline.
    if (finished?.saveStatus === 'pending' && signedIn && finished.score > 0) {
      // Re-baseline the judgment at the data object present now and
      // track this run's pending score by runId (still current here —
      // reset has not run yet).
      lastJudgedRef.current = best.data
      const runId = initRef.current?.game.getRunId()
      setPendingSaves(prev => {
        if (typeof runId !== 'number' || prev.get(runId) === finished.score) {
          return prev
        }
        const next = new Map(prev)
        next.set(runId, finished.score)
        return next
      })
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

  const sheet = sheetState.sheet
  // Stale-mark judgment: whenever the mark is set and a resolved
  // error-free best data object arrives that differs from the last
  // judged one (fresh evidence, independent of any committed loading
  // render), clear the mark iff the value reaches the MAX pending
  // score — the POST committed or a better record exists. A
  // below-threshold value keeps the mark even when it was fetched for
  // the Records sheet: that fetch may have read state from before the
  // pending POST committed, so it is not trusted evidence. A failed
  // refresh keeps the old data object, so it is never judged.
  useEffect(() => {
    if (pendingScore === null || !hasResolvedBest(best)) {
      return
    }
    if (best.data === lastJudgedRef.current) {
      return
    }
    lastJudgedRef.current = best.data
    if (best.data.bestScore !== null && best.data.bestScore >= pendingScore) {
      // The committed/better best covers every tracked pending save
      // (each at most the MAX), so the whole mark clears.
      setPendingSaves(new Map())
    }
  }, [best, pendingScore])

  // Superseded-run settlement: the session adapter drops a stale run's
  // structured end wholesale, so the snapshot settle effect above never
  // refreshes records for a run the player already replayed past. This
  // listener catches exactly those ends (runId no longer current):
  // refresh records now that the save has outcome-known settled — the
  // judgment above then clears the mark when the fresh best reaches
  // the MAX pending score. A FAILED superseded save will never land
  // its score, so its runId is dropped from the tracked pending saves
  // and the MAX recomputes: if it was the maximum but a lower save is
  // still pending, the mark (and this listener) survives at the lower
  // threshold until that save settles; it clears outright only when
  // no tracked save remains. Live-run ends are ignored here: the
  // snapshot effect owns their settle refresh.
  useEffect(() => {
    const game = initRef.current?.game
    if (!session || !game || pendingScore === null) {
      return
    }
    const onGameEnd = (event: GameEvent) => {
      const data = event.data
      if (
        !data ||
        typeof data.score !== 'number' ||
        typeof data.stats !== 'object' ||
        data.stats === null
      ) {
        return
      }
      const payload = data as {
        score: number
        runId?: number
        save?: { success?: boolean }
      }
      if (
        typeof payload.runId !== 'number' ||
        payload.runId === game.getRunId()
      ) {
        return
      }
      if (payload.save?.success !== true) {
        const failedRunId = payload.runId
        setPendingSaves(prev => {
          if (!prev.has(failedRunId)) {
            return prev
          }
          const next = new Map(prev)
          next.delete(failedRunId)
          return next
        })
      }
      refreshAll()
    }
    game.on('end', onGameEnd)
    return () => {
      game.off('end', onGameEnd)
    }
  }, [session, pendingScore, refreshAll])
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
            // The pre-run baseline only — a post-submit best refresh or a
            // stale-mark error never changes this line.
            record={
              <RecordLine
                display={resolveRecordDisplay(
                  baselineRef.current ?? UNKNOWN_BASELINE,
                  snapshot.result
                )}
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
