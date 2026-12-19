import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  createHandleSession,
  useGameSession,
  type GameSession,
  type GameSessionSnapshot,
  type HandleSessionHandlers,
} from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import { GameEventEmitter, type BaseGameStats } from '@cetus/games'
import { SATELLITE_SYNC_LEVELS } from '@cetus/games/satellite-sync/levels'
import type {
  SatelliteSyncHandle,
  SatelliteSyncResultStats,
} from '@/lib/games/satellite-sync/init'
import { GameSheet } from '@/components/games/standard/GameSheet'
import {
  HELP_SHEET_DEFAULT_TITLE,
  HelpSheet,
  RecordLine,
  RecordsSheet,
  ResultsSheet,
  SaveStatusLine,
  StartEyebrow,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useGameSheets } from '@/components/games/standard/useGameSheets'
import { useRunRecords } from '@/components/games/standard/useRunRecords'

type WindowWithSatelliteSyncGame = Window & {
  satelliteSyncGame?: SatelliteSyncHandle
}

/** Minimal BaseGame-shaped bridge for the shared records lifecycle: the
 * initializer's runGuard token plays the runId role, and settled outcomes
 * are re-emitted as structured end events so superseded saves still refresh
 * Records after the UI has correctly dropped them from the session. */
type RunRecordsBridge = GameEventEmitter & {
  getRunId: () => number
}

interface SatelliteSyncProjected {
  level: number
  multiplier: number
}

// Idle timer projection rides the FIRST level's budget — never a hardcoded
// constant (the timer bar divides by the ACTIVE level's timeBudget).
const INITIAL_TIME = SATELLITE_SYNC_LEVELS[0].timeBudget

/** Overlay headlines byte-equal to the legacy initializer branches. */
const WIN_TITLE = 'MISSION COMPLETE!'
const FAIL_TITLE = "TIME'S UP!"

/** Stable null-session default so SSR markup matches the route. */
const IDLE_SATELLITE_SNAPSHOT: GameSessionSnapshot<SatelliteSyncProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: INITIAL_TIME,
  projected: { level: 1, multiplier: 1 },
  result: null,
}

const SATELLITE_RULES = [
  'Drag a satellite to aim its beam',
  'Release near a matching-color target to lock on',
  'Clear every target before the timer hits zero',
]

const SATELLITE_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Drag a satellite to aim its beam</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Release near a matching-color target to lock on</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Asteroids block the beam — find a clear path</span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>Lock targets quickly to build a combo multiplier</span>
        </li>
        <li>
          <span className="std-rule-no">05</span>
          <span>Clear every target before the timer hits zero</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <div className="std-rows">
        <div>
          <dt>Lock</dt>
          <dd>100 × combo</dd>
        </div>
        <div>
          <dt>Combo</dt>
          <dd>+0.5 per chain (max ×3)</dd>
        </div>
        <div>
          <dt>Level clear</dt>
          <dd>250 × level</dd>
        </div>
        <div>
          <dt>Time bonus</dt>
          <dd>×10 / sec left</dd>
        </div>
      </div>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Drag a satellite with pointer or touch · Keyboard: Q cycles satellites,
        ←/→ fine-aim, Enter/Space commits the lock.
      </p>
    ),
  },
]

/**
 * Satellite Sync route island on the standard game shell (HPA-1292, HANDLE
 * pattern — the nonpausable level-timer game, following Circuit Hacker and
 * Ice Slide). React owns the HUD, sheets and the title-row tools via
 * `useGameSession` + `createHandleSession`; the effect imports the browser
 * initializer, mounts it on the shell board host (`#game-canvas-container`)
 * and publishes `window.satelliteSyncGame`. The game is nonpausable — Help/
 * Records never pause, the level timer keeps running — and the manual stop
 * survives as the "End run" title-row tool: it returns straight to the
 * Start sheet with NO end outcome and zero POSTs. Finish ≠ submit: a
 * zero-point finish emits a local outcome with no save status (no save
 * line, zero POSTs), an eligible finish publishes run-token
 * pending → saved / unconfirmed, and a settlement arriving after the player
 * started a new run refreshes Records WITHOUT replacing the new run (the
 * island's uiRun gates; save failures stay inline in Results). Persistence
 * and achievement/challenge toasts stay owned by `saveGameScore` inside the
 * initializer — the session's end result is display-only. Teardown disposes
 * the session, runs the handle cleanup (renderer, pointer/keyboard
 * listeners) once and clears the debug handle only if it still points at
 * this instance.
 */
export default function SatelliteSyncScreen({
  signedIn,
}: {
  signedIn: boolean
}) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<SatelliteSyncHandle | null>(null)
  const handlersRef =
    useRef<HandleSessionHandlers<SatelliteSyncProjected> | null>(null)
  // Reference-stable projected object: reallocate only when the level or
  // combo multiplier actually changes (handle-session setProjected
  // compares by reference to keep no-change bursts from notifying).
  const projectedRef = useRef<SatelliteSyncProjected>({
    level: 1,
    multiplier: 1,
  })
  const [session, setSession] =
    useState<GameSession<SatelliteSyncProjected> | null>(null)
  // Start click guard while the async start() is in flight (a double click
  // cannot start twice).
  const [startPending, setStartPending] = useState(false)
  // Synchronous twin of startPending: a second activation in the same
  // tick (before React commits the disabled prop) must not reach the
  // handle — its rejection would clear the pending guard mid-start.
  const startPendingRef = useRef(false)
  // Start-sheet error for a thrown start() (retryable in place).
  const [startError, setStartError] = useState(false)
  const [initError, setInitError] = useState(false)
  // Re-running the mount effect re-runs initialization (Retry).
  const [initAttempt, setInitAttempt] = useState(0)
  // Results stats of the accepted run (captured from the outcome — the
  // game state may move on before the save settles).
  const [resultStats, setResultStats] =
    useState<SatelliteSyncResultStats | null>(null)
  // Results heading of the accepted run (byte-equal legacy overlay titles).
  const [outcomeTitle, setOutcomeTitle] = useState<string | null>(null)
  // Independent island UI run token (distinct from the initializer's
  // persistence runGuard): the run whose result the UI currently displays.
  // Invalidated on start click, play-again/idle and unmount; the
  // initializer tags each outcome with its originating runGuard token, so
  // a late save callback of a superseded run never replaces the displayed
  // result or reopens Results.
  const uiRunRef = useRef<number | null>(null)
  // True between a run's start and its accepted end outcome: the next
  // end outcome to arrive belongs to the live run.
  const awaitingEndRef = useRef(false)
  // Highest run token accepted so far; rejects a superseded run's late
  // callback from being mistaken for the live run's first result.
  const lastAcceptedRunRef = useRef(0)
  const recordsGameRef = useRef<RunRecordsBridge | null>(null)
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_SATELLITE_SNAPSHOT
  )
  const { state: sheetState, send } = useGameSheets({
    status: snapshot.status,
    // Satellite Sync never pauses implicitly (nonpausable); Help/Records
    // stay open over live play.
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
    gameId: GameID.SATELLITE_SYNC,
    signedIn,
    recordsOpen: sheetState.sheet === 'records',
    result: snapshot.result,
    game: recordsGameRef.current,
  })

  // The baseline captures at ACTUAL start (initializer onGameStart
  // callback), which lives inside the mount effect — read the latest
  // closure through a ref, never the mount-time snapshot.
  const captureBaselineRef = useRef(captureBaseline)
  useEffect(() => {
    captureBaselineRef.current = captureBaseline
  })

  // Legacy combo resets to ×1 on onComboReset, run end (win/fail) and the
  // manual stop. Level advances to min(level + 1, level count) on a clear.
  const resetMultiplier = () => {
    if (projectedRef.current.multiplier !== 1) {
      projectedRef.current = { ...projectedRef.current, multiplier: 1 }
    }
    handlersRef.current?.setProjected(projectedRef.current)
  }

  useEffect(() => {
    let disposed = false
    let handle: SatelliteSyncHandle | null = null
    const bundle = createHandleSession<SatelliteSyncProjected>({
      capabilities: { pausable: false, resettable: false },
      snapshot: IDLE_SATELLITE_SNAPSHOT,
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
        // init error, never leave Start permanently disabled.
        const { initializeSatelliteSync } =
          await import('@/lib/games/satellite-sync/init')
        if (disposed) {
          return
        }
        handle = await initializeSatelliteSync(container, {
          // The outcome (onRunEnded) is the single display path; the
          // legacy per-event callbacks stay wired for the initializer's
          // contract but no longer drive UI of their own.
          onGameStart: () => {
            // The run ACTUALLY started (the level timer is live): capture
            // the pre-run best, arm the end gate for this run and close
            // the Start sheet. A pending or failed start never sends
            // `started`.
            captureBaselineRef.current()
            bundle.handlers.onStart()
            awaitingEndRef.current = true
            uiRunRef.current = null
            setOutcomeTitle(null)
            setResultStats(null)
            setStartError(false)
            send({ type: 'started' })
          },
          onTimeUpdate: t => {
            bundle.handlers.onTime?.(t)
          },
          onScoreUpdate: score => {
            bundle.handlers.onScore?.(score)
          },
          onLock: info => {
            if (projectedRef.current.multiplier !== info.multiplier) {
              projectedRef.current = {
                ...projectedRef.current,
                multiplier: info.multiplier,
              }
            }
            bundle.handlers.setProjected(projectedRef.current)
          },
          onComboReset: () => {
            resetMultiplier()
          },
          onLevelClear: level => {
            const nextLevel = Math.min(level + 1, SATELLITE_SYNC_LEVELS.length)
            if (
              projectedRef.current.level !== nextLevel ||
              projectedRef.current.multiplier !== 1
            ) {
              projectedRef.current = { level: nextLevel, multiplier: 1 }
            }
            bundle.handlers.setProjected(projectedRef.current)
          },
          onFail: () => {},
          onWin: () => {},
          onRunEnded: outcome => {
            const resultStatsShape = {
              finalScore: outcome.score,
              timeElapsed: 0,
              gameCompleted: outcome.completed,
            } satisfies BaseGameStats
            const emitSettledEnd = () => {
              if (
                outcome.saveStatus !== 'saved' &&
                outcome.saveStatus !== 'unconfirmed'
              ) {
                return
              }
              recordsGame.emit('end', {
                score: outcome.score,
                stats: resultStatsShape,
                runId: outcome.runToken,
                save: { success: outcome.saveStatus === 'saved' },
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
              setOutcomeTitle(outcome.completed ? WIN_TITLE : FAIL_TITLE)
              setResultStats(outcome.resultStats)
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
              score: outcome.score,
              // Display-only projection into the session result shape;
              // never re-submitted, never a toast source.
              stats: resultStatsShape,
              saveStatus: outcome.saveStatus,
              saveCode: outcome.saveCode,
            })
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
      ;(window as WindowWithSatelliteSyncGame).satelliteSyncGame = handle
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
      const debugHandle = (window as WindowWithSatelliteSyncGame)
        .satelliteSyncGame
      if (debugHandle === handle) {
        delete (window as WindowWithSatelliteSyncGame).satelliteSyncGame
      }
    }
    // Mount-once effect (StrictMode-tolerant): the init callback closures
    // read refs, never stale render state.
  }, [initAttempt, send])

  // Start click → actual start are two steps: the click invalidates the UI
  // run token, resets the projection and parks the sheet in its pending
  // guard; `started` is sent only from the initializer's onGameStart
  // callback (level timer live). A rejected start is recoverable in place
  // (Retry re-runs the same sequence).
  const handleStart = () => {
    const handle = initRef.current
    if (!handle || session === null || startPendingRef.current) {
      return
    }
    // A run that already started (the sheet has not unmounted yet) must
    // not be started again: between start() resolving and the dialog
    // unmounting, the Start button flips enabled-again for one commit.
    if (session.getCachedSnapshot().status !== 'idle') {
      return
    }
    startPendingRef.current = true
    // Outcomes from any earlier run are stale from this instant.
    uiRunRef.current = null
    awaitingEndRef.current = false
    projectedRef.current = { level: 1, multiplier: 1 }
    handlersRef.current?.setProjected(projectedRef.current)
    setStartError(false)
    setStartPending(true)
    void handle
      .start()
      .catch(() => {
        setStartError(true)
      })
      .finally(() => {
        startPendingRef.current = false
        setStartPending(false)
      })
  }

  // The one intentional shell exception: the existing manual stop, kept
  // as a title-row tool while a run is live — never a pause. Satellite
  // Sync's stop fires NO end outcome and never submits: return straight
  // to the Start sheet (idle), combo reset, level kept (legacy semantics).
  const stopGame = () => {
    initRef.current?.stop()
    if (awaitingEndRef.current) {
      resetMultiplier()
      handlersRef.current?.onIdle?.()
      uiRunRef.current = null
      awaitingEndRef.current = false
    }
  }

  // Results' uniform "Play again": explicit idle — no lingering finished
  // status, no silent auto-start. Score/time/level/combo return to the
  // level-1 opening values while the run token invalidates, so a save
  // settling for the finished run cannot reopen Results.
  const handlePlayAgain = () => {
    // Track a still-pending save before invalidating the run token; its
    // late settlement is dropped from the session but must still refresh
    // the records lifecycle through the bridge.
    trackPendingSave()
    handlersRef.current?.onIdle?.()
    handlersRef.current?.onTime?.(INITIAL_TIME)
    projectedRef.current = { level: 1, multiplier: 1 }
    handlersRef.current?.setProjected(projectedRef.current)
    uiRunRef.current = null
    awaitingEndRef.current = false
    setOutcomeTitle(null)
    setResultStats(null)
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
  const result = snapshot.result

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Satellite Sync'
        sheetContent = (
          <StartSheet
            gameTitle="Satellite Sync"
            rules={SATELLITE_RULES}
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
            sections={SATELLITE_HELP_SECTIONS}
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
        sheetTitle = outcomeTitle ?? WIN_TITLE
        sheetContent = (
          <ResultsSheet
            outcome={outcomeTitle ?? 'Run complete'}
            score={result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Targets locked',
                value: resultStats?.targetsLocked ?? 0,
              },
              { label: 'Best combo', value: resultStats?.bestCombo ?? 0 },
              { label: 'Level reached', value: resultStats?.levelReached ?? 1 },
            ]}
            // The pre-run baseline only — a post-submit best refresh or a
            // stale-mark error never changes this line.
            record={
              <RecordLine
                display={recordDisplay(result)}
                score={result?.score ?? snapshot.score}
              />
            }
            // Undefined for non-posting completions (zero-point finish):
            // the save-status line renders nothing at all.
            saveStatus={
              result?.saveStatus === undefined ? undefined : (
                <SaveStatusLine
                  status={result.saveStatus}
                  code={result?.saveCode}
                  signedIn={signedIn}
                />
              )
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
      gameId={GameID.SATELLITE_SYNC}
      title="Satellite Sync"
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
              and no dock — the game is nonpausable and drag-driven. */}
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
          id: 'satellite-sync-score',
        },
        {
          label: 'Time',
          // The level timer reads seconds with a unit (e.g. 55s).
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'satellite-sync-time',
        },
        {
          label: 'Level',
          value: snapshot.projected.level,
          id: 'satellite-sync-level',
        },
        {
          label: 'Combo',
          value: `×${snapshot.projected.multiplier}`,
          id: 'satellite-sync-combo',
        },
      ]}
      // Active level's budget is the denominator — imported from the levels
      // array, never hardcoded (level 1 → 60, level 2 → 55, …).
      timerFraction={
        snapshot.timeRemaining /
        SATELLITE_SYNC_LEVELS[snapshot.projected.level - 1].timeBudget
      }
      board={
        // The frozen e2e host id the initializer resolves; the shell's
        // square host sizes it and the canvas fills it via CSS
        // (logical 520px scene untouched).
        <div ref={boardRef} id="game-canvas-container" />
      }
      hint="Drag a satellite to aim its beam · asteroids block the path"
      boardAspect={1}
      // The legacy board wrapper's cap: the 520px logical scene is never
      // upscaled past its natural size.
      boardMaxPx={520}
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
