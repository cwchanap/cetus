import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  createHandleSession,
  useGameSession,
  type GameSession,
  type GameSessionResult,
  type GameSessionSnapshot,
  type HandleSessionHandlers,
} from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import { GameEventEmitter } from '@cetus/games'
import { DIFFICULTY_CONFIGS } from '@cetus/games/circuit-hacker/utils'
import type {
  CircuitHackerStats,
  Difficulty,
  RunEndReason,
} from '@cetus/games/circuit-hacker/types'
import { GameSheet } from '@/components/games/standard/GameSheet'
import {
  HELP_SHEET_DEFAULT_TITLE,
  HelpSheet,
  RecordLine,
  RecordsSheet,
  ResultsSheet,
  SaveStatusLine,
  SegmentedOption,
  StartEyebrow,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useGameSheets } from '@/components/games/standard/useGameSheets'
import { useRunRecords } from '@/components/games/standard/useRunRecords'
import type { CircuitHackerHandle } from '@/lib/games/circuit-hacker/init'

type WindowWithCircuitHackerGame = Window & {
  circuitHackerGame?: CircuitHackerShellHandle
}

/** The island attaches the read-only `getResult` E2E accessor to the
 * initializer's handle (typed like the other pilots' init results). */
type CircuitHackerShellHandle = CircuitHackerHandle & {
  getResult?: () => GameSessionResult | null
}

interface CircuitHackerProjected {
  rotations: number
}

// Minimal BaseGame-shaped bridge for the shared records lifecycle: the
// initializer's runGuard token plays the runId role, and settled outcomes
// are re-emitted as structured end events so superseded saves still refresh
// Records after the UI has correctly dropped them from the session.
type RunRecordsBridge = GameEventEmitter & {
  getRunId: () => number
}

const DEFAULT_TIER: Difficulty = 'medium'
const IDLE_DURATION = DIFFICULTY_CONFIGS[DEFAULT_TIER].duration

/** Stable null-session default so SSR markup matches the route. */
const IDLE_CIRCUIT_SNAPSHOT: GameSessionSnapshot<CircuitHackerProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: IDLE_DURATION,
  projected: { rotations: 0 },
  result: null,
}

// Start-sheet segments carry the tier board size (HPA-1293 spec table:
// Difficulty: 5×5 / 7×7 / 9×9 / 11×11, default Medium).
const DIFFICULTY_OPTIONS = (['easy', 'medium', 'hard', 'expert'] as const).map(
  difficulty => ({
    value: difficulty,
    label: `${DIFFICULTY_CONFIGS[difficulty].rows} × ${DIFFICULTY_CONFIGS[difficulty].cols}`,
  })
)

const CIRCUIT_RULES = [
  'Tap a tile to rotate it 90°',
  'Connect the source to every core',
  'Fewer rotations and more time left score more',
]

// Real scoring rule from the model (computeFinalScore): only a solved
// circuit scores.
const CIRCUIT_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Tap or click a tile to rotate it 90° clockwise</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>
            Open a path from the source to every core before the timer runs out
            — powered wires glow cyan
          </span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Source nodes, cores and blockers are locked</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Only a solved circuit scores: 1000 base + 15 per second left + 25 per
        unused rotation (a budget of twice the rotatable tiles), all multiplied
        by the tier's multiplier — ×1 Easy up to ×5 Expert.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Click or tap a tile to rotate it · Pick the board size on the Start
        sheet.
      </p>
    ),
  },
]

function tierLabel(difficulty: Difficulty): string {
  const tier = DIFFICULTY_CONFIGS[difficulty]
  return `${tier.rows} × ${tier.cols}`
}

// Results heading: the outcome title's intent in sentence case (solved runs
// power the circuit; manual stops and timeouts fail the run).
function outcomeHeading(reason?: RunEndReason): string {
  switch (reason) {
    case 'manual':
      return 'Game over'
    case 'timeout':
      return "Time's up"
    default:
      return 'Circuit powered!'
  }
}

/**
 * Circuit Hacker route island on the standard game shell (HPA-1293, third
 * pilot). React owns the HUD, sheets and the title-row tools via
 * `useGameSession` + `createHandleSession`; the effect imports the browser
 * initializer, mounts it on the shell board host (`#game-canvas-container`)
 * and publishes `window.circuitHackerGame`. Difficulty is the Start sheet's
 * segmented option (tier retained across runs; the idle timer projection
 * follows it). The game is nonpausable — Help/Records never pause, time
 * keeps running — and the manual stop survives as the "End run" title-row
 * tool (a failed outcome through the real onEnd, never a pause). The
 * island's UI run gates stay the single display path: the first outcome of
 * a live run is accepted by run token, a save settling for the displayed
 * run only re-renders the status line, and a superseded run's late
 * callbacks never reopen Results. Persistence and achievement/challenge
 * toasts stay owned by `saveGameScore` inside the initializer — the
 * session's end result is display-only. Teardown disposes the session,
 * runs the handle cleanup (renderer, pointer listener) once and clears the
 * debug handle only if it still points at this instance.
 */
export default function CircuitHackerScreen({
  signedIn,
}: {
  signedIn: boolean
}) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<CircuitHackerShellHandle | null>(null)
  const handlersRef =
    useRef<HandleSessionHandlers<CircuitHackerProjected> | null>(null)
  // Reference-stable projected object: reallocate only when the rotation
  // count actually changes (handle-session setProjected compares by
  // reference to keep no-change bursts from notifying).
  const projectedRef = useRef<CircuitHackerProjected>({ rotations: 0 })
  const [session, setSession] =
    useState<GameSession<CircuitHackerProjected> | null>(null)
  // startPending while the async start() is in flight (Start button and
  // segmented option disabled; a double click cannot start twice).
  const [startPending, setStartPending] = useState(false)
  // Synchronous twin of startPending: a second activation in the same
  // tick (before React commits the disabled prop) must not reach the
  // handle — its rejection would clear the pending guard mid-start.
  const startPendingRef = useRef(false)
  // Start-sheet error for a thrown actions.start() (retryable in place).
  const [startError, setStartError] = useState(false)
  const [initError, setInitError] = useState(false)
  // Re-running the mount effect re-runs initialization (Retry).
  const [initAttempt, setInitAttempt] = useState(0)
  const [tier, setTier] = useState<Difficulty>(DEFAULT_TIER)
  // Results heading of the accepted run (GameSessionResult carries no
  // title/reason; set through the run gates alongside the session result).
  const [outcomeTitle, setOutcomeTitle] = useState<string | null>(null)
  // Independent island UI run token (distinct from the initializer's
  // persistence runGuard): the run whose result the UI currently displays.
  // Invalidated on start click, replay/idle and unmount; the initializer
  // tags each outcome with its originating runGuard token, so a late save
  // callback of a superseded run never replaces the displayed result or
  // reopens Results.
  const uiRunRef = useRef<number | null>(null)
  // True between a run's onStart and its accepted end outcome: the next
  // end outcome to arrive belongs to the live run.
  const awaitingEndRef = useRef(false)
  // Highest run token accepted so far; rejects a superseded run's late
  // callback from being mistaken for the live run's first result.
  const lastAcceptedRunRef = useRef(0)
  const recordsGameRef = useRef<RunRecordsBridge | null>(null)
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_CIRCUIT_SNAPSHOT
  )
  const { state: sheetState, send } = useGameSheets({
    status: snapshot.status,
    // Circuit Hacker never pauses implicitly (nonpausable); Help/Records
    // stay open over live time.
    pausable: capabilities.pausable,
    pause: () => actions.pause(),
    resume: () => actions.resume(),
  })

  const {
    best,
    leaderboard,
    startBest,
    captureBaseline,
    recordDisplay,
    trackPendingSave,
  } = useRunRecords({
    gameId: GameID.CIRCUIT_HACKER,
    signedIn,
    recordsOpen: sheetState.sheet === 'records',
    result: snapshot.result,
    game: recordsGameRef.current,
  })

  // The baseline captures at ACTUAL start (initializer onStart callback),
  // which lives inside the mount effect — read the latest closure through
  // a ref, never the mount-time snapshot.
  const captureBaselineRef = useRef(captureBaseline)
  useEffect(() => {
    captureBaselineRef.current = captureBaseline
  })

  useEffect(() => {
    let disposed = false
    let handle: CircuitHackerShellHandle | null = null
    const bundle = createHandleSession<CircuitHackerProjected>({
      capabilities: { pausable: false, resettable: false },
      snapshot: IDLE_CIRCUIT_SNAPSHOT,
    })
    const recordsGame: RunRecordsBridge = Object.assign(
      new GameEventEmitter(),
      { getRunId: () => uiRunRef.current ?? 0 }
    )

    const mount = async () => {
      const container = boardRef.current
      if (!container) {
        return
      }
      try {
        // INSIDE the try: a rejected chunk load must surface the retryable
        // init error, never leave Start permanently disabled (final review
        // F3).
        const { initializeCircuitHackerGame } =
          await import('@/lib/games/circuit-hacker/init')
        if (disposed) {
          return
        }
        handle = await initializeCircuitHackerGame(container, {
          onTimeUpdate: t => {
            bundle.handlers.onTime?.(t)
          },
          onRotation: n => {
            if (projectedRef.current.rotations !== n) {
              projectedRef.current = { rotations: n }
            }
            bundle.handlers.setProjected(projectedRef.current)
          },
          onStart: () => {
            // The run ACTUALLY started: capture the pre-run best, arm the
            // end gate for this run and close the Start sheet. A pending
            // or failed start never sends `started`.
            captureBaselineRef.current()
            bundle.handlers.onStart()
            awaitingEndRef.current = true
            uiRunRef.current = null
            setOutcomeTitle(null)
            setStartError(false)
            send({ type: 'started' })
          },
          onEnd: (stats, outcome) => {
            const emitSettledEnd = () => {
              if (
                outcome.saveStatus !== 'saved' &&
                outcome.saveStatus !== 'unconfirmed'
              ) {
                return
              }
              recordsGame.emit('end', {
                score: stats.finalScore,
                stats,
                runId: outcome.runToken,
                save: {
                  success: outcome.saveStatus === 'saved',
                  code: outcome.saveCode,
                },
              })
            }
            if (awaitingEndRef.current) {
              // First outcome of the live run: accept only a newer run
              // token, so a superseded run's late callback can never come
              // back as a new result.
              if (outcome.runToken <= lastAcceptedRunRef.current) {
                emitSettledEnd()
                return
              }
              awaitingEndRef.current = false
              uiRunRef.current = outcome.runToken
              lastAcceptedRunRef.current = outcome.runToken
            } else if (uiRunRef.current !== outcome.runToken) {
              // Status replacement for a run the UI no longer displays
              // (e.g. the save landed after Play again): ignore — must not
              // reopen Results or flip the session back to finished. The
              // records bridge still observes the settlement.
              emitSettledEnd()
              return
            }
            emitSettledEnd()
            bundle.handlers.onEnd({
              score: stats.finalScore,
              // Display-only projection into the session result shape;
              // never re-submitted, never a toast source. The shared
              // BaseGameStats fields are populated explicitly (same
              // mapping as the native Circuit Hacker controller):
              // CircuitHackerStats itself carries neither.
              stats: {
                ...stats,
                timeElapsed:
                  DIFFICULTY_CONFIGS[stats.difficulty].duration -
                  stats.secondsRemaining,
                gameCompleted: stats.solved,
              },
              saveStatus: outcome.saveStatus,
              saveCode: outcome.saveCode,
            })
            setOutcomeTitle(outcomeHeading(outcome.reason))
          },
        })
      } catch {
        if (!disposed) {
          // Fatal renderer failure — surfaced through the Start sheet.
          setInitError(true)
        }
        return
      }
      if (disposed) {
        handle.cleanup()
        return
      }
      initRef.current = handle
      handlersRef.current = bundle.handlers
      recordsGameRef.current = recordsGame
      // E2E accessor (documented on the shell handle type): the session
      // owns the finished result, so the read-only getter is attached
      // here, from the session this island created. Detached clone per
      // call (nested stats included): a debug caller must not mutate
      // what the app reads.
      handle.getResult = () => {
        const finished = bundle.session.getCachedSnapshot().result
        return finished ? structuredClone(finished) : null
      }
      ;(window as WindowWithCircuitHackerGame).circuitHackerGame = handle
      setSession(bundle.session)
    }
    void mount()

    return () => {
      disposed = true
      // Dispose the UI run gate: a late initializer callback (a save
      // settlement, thrown-save path included) must not pass the result
      // gate after disposal.
      uiRunRef.current = null
      awaitingEndRef.current = false
      lastAcceptedRunRef.current = 0
      bundle.session.dispose()
      initRef.current?.cleanup()
      initRef.current = null
      handlersRef.current = null
      if (recordsGameRef.current === recordsGame) {
        recordsGameRef.current = null
      }
      const debugHandle = (window as WindowWithCircuitHackerGame)
        .circuitHackerGame
      if (debugHandle === handle) {
        delete (window as WindowWithCircuitHackerGame).circuitHackerGame
      }
    }
  }, [initAttempt, send])

  // Start click → actual start are two steps: the click invalidates the UI
  // run token, resets the projection and parks the sheet in its pending
  // guard; `started` is sent only from the initializer's onStart callback
  // when setupPixiJS settled and the game loop runs. A rejected start is
  // recoverable in place (Retry re-runs the same sequence).
  const handleStart = () => {
    const handle = initRef.current
    if (!handle || session === null || startPendingRef.current) {
      return
    }
    startPendingRef.current = true
    // Outcomes from any earlier run are stale from this instant.
    uiRunRef.current = null
    awaitingEndRef.current = false
    projectedRef.current = { rotations: 0 }
    handlersRef.current?.setProjected(projectedRef.current)
    setStartError(false)
    setStartPending(true)
    void handle
      .start(tier)
      .catch(() => {
        setStartError(true)
      })
      .finally(() => {
        startPendingRef.current = false
        setStartPending(false)
      })
  }

  // Idle-only tier swap through the Start sheet's segmented option: the
  // timer projection follows the selected tier's duration; rotations and
  // score stay at their idle zeros.
  const selectTier = (difficulty: Difficulty) => {
    if (session === null || snapshot.status !== 'idle') {
      return
    }
    setTier(difficulty)
    handlersRef.current?.onTime?.(DIFFICULTY_CONFIGS[difficulty].duration)
  }

  const stopGame = () => {
    // The one intentional shell exception: the existing manual stop, kept
    // as a title-row tool while a run is live. A failed/manual outcome
    // through the real onEnd — never a pause.
    initRef.current?.stop()
  }

  // Play again (Results): explicit idle — no lingering finished status;
  // score/time/rotations reset to the retained tier's initial values while
  // the run token invalidates, so a save settling for the finished run
  // cannot reopen Results. Never a silent auto-start.
  const handlePlayAgain = () => {
    // Track a still-pending save before invalidating the run token; its
    // late settlement is dropped from the session but must still refresh
    // the records lifecycle through the bridge.
    trackPendingSave()
    handlersRef.current?.onIdle?.()
    handlersRef.current?.onTime?.(DIFFICULTY_CONFIGS[tier].duration)
    projectedRef.current = { rotations: 0 }
    handlersRef.current?.setProjected(projectedRef.current)
    uiRunRef.current = null
    awaitingEndRef.current = false
    setOutcomeTitle(null)
    send({ type: 'playAgain' })
  }

  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const retryInit = () => {
    setInitError(false)
    setInitAttempt(attempt => attempt + 1)
  }

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet
  const tierConfig = DIFFICULTY_CONFIGS[tier]
  const resultStats = snapshot.result?.stats as CircuitHackerStats | undefined
  const heading =
    outcomeTitle ??
    (resultStats && !resultStats.solved ? 'Game over' : 'Circuit powered!')

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Circuit Hacker'
        sheetContent = (
          <StartSheet
            gameTitle="Circuit Hacker"
            rules={CIRCUIT_RULES}
            option={
              <SegmentedOption
                label="Difficulty"
                name="circuit-hacker-difficulty"
                options={DIFFICULTY_OPTIONS}
                value={tier}
                onChange={selectTier}
                disabled={
                  session === null || startPending || snapshot.status !== 'idle'
                }
              />
            }
            onStart={handleStart}
            startDisabled={session === null}
            startPending={startPending}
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
            // Nonpausable: warn only while a run is actually live (Help
            // also opens from the idle Start sheet — same gate as Records).
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            sections={CIRCUIT_HELP_SECTIONS}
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
            // Nonpausable: the clock keeps going behind the sheet — warn
            // only while a run is actually live (Records also opens from
            // Start/Results where it is not).
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            onBack={() => send({ type: 'back' })}
          />
        )
        break
      case 'results':
        sheetTitle = heading
        sheetContent = (
          <ResultsSheet
            outcome={heading}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Time left',
                value: `${resultStats?.secondsRemaining ?? 0}s`,
              },
              { label: 'Rotations', value: resultStats?.rotationsUsed ?? 0 },
              {
                label: 'Difficulty',
                value: tierLabel(resultStats?.difficulty ?? tier),
              },
            ]}
            // The pre-run baseline only — a post-submit best refresh or a
            // stale-mark error never changes this line.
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
            onPlayAgain={handlePlayAgain}
            onRecords={openRecords}
          />
        )
        break
      case 'pause':
        // Unreachable for a nonpausable game; a typed no-op keeps the
        // switch exhaustive without rendering a Pause tool.
        sheetContent = null
        break
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.CIRCUIT_HACKER}
      title="Circuit Hacker"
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
          {/* End run ONLY while a run is live (the mockup's one intentional
              exception): preserves the existing manual stop. No Pause tool
              and no dock — the game is nonpausable and click-driven. */}
          {running && (
            <button type="button" aria-label="End run" onClick={stopGame}>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <rect
                  x="7"
                  y="7"
                  width="10"
                  height="10"
                  rx="1.5"
                  fill="currentColor"
                  stroke="none"
                />
              </svg>
            </button>
          )}
        </>
      }
      hud={[
        {
          label: 'Score',
          // 0 until earned; the terminal score comes from the result.
          value: snapshot.result?.score ?? snapshot.score,
          id: 'circuit-hacker-score',
        },
        {
          label: 'Time',
          // P4 (pilot mockups): the HUD timer reads seconds with a unit
          // (e.g. 177s); the Results 'Time left' stat is already seconds.
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'circuit-hacker-time',
        },
        {
          label: 'Rotations',
          value: snapshot.projected.rotations,
          id: 'circuit-hacker-rotations',
        },
      ]}
      // Tier-based denominator — never a fixed constant.
      timerFraction={snapshot.timeRemaining / tierConfig.duration}
      board={
        // The frozen e2e host id the initializer resolves and the coverage
        // spec relies on; the shell's square host sizes it and the canvas
        // fills it via CSS (logical 48px tiles untouched).
        <div
          ref={boardRef}
          id="game-canvas-container"
          className="circuit-board"
        />
      }
      hint="Click a tile to rotate · Power every core before time runs out"
      // Clamp by NATURAL board size (final review F9): the tier's logical
      // grid is cols × 48px — Easy (240px) must never upscale past its
      // natural size (240/336/432/528 per tier).
      boardMaxPx={tierConfig.cols * 48}
    >
      {/* One persistent sheet dialog: content/title swap in place, the
          board is never unmounted. Start/Results are mandatory. */}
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
          sheet === 'help' || sheet === 'records'
            ? () => send({ type: 'back' })
            : undefined
        }
      >
        {sheetContent}
      </GameSheet>
    </StandardGameShell>
  )
}
