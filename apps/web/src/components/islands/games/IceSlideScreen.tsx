import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  createHandleSession,
  useGameSession,
  type GameSession,
  type GameSessionSnapshot,
  type HandleSessionHandlers,
} from '@cetus/app-core'
import { Button } from '@cetus/ui'
import {
  createIceSlideDailyCompetitionKey,
  toIceSlideUtcDateKey,
} from '@cetus/games/ice-slide/daily'
import { ICE_SLIDE_EXPEDITION_RISK_MULTIPLIER_BPS } from '@cetus/games/ice-slide/expedition'
import type { IceSlidePlayableMode } from '@cetus/games/ice-slide/types'
import type {
  IceSlideHandle,
  IceSlideHudSnapshot,
  IceSlideResultStats,
} from '@/lib/games/ice-slide/init'
import { GameID } from '@cetus/shared/games'
import { GameEventEmitter, type BaseGameStats } from '@cetus/games'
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
import { ShellTools } from '@/components/games/standard/ShellTools'
import { useGameSheets } from '@/components/games/standard/useGameSheets'
import { useRunRecords } from '@/components/games/standard/useRunRecords'
import { createDailyLeaderboardController } from '@/lib/games/ice-slide/daily-leaderboard'

type WindowWithIceSlideGame = Window & {
  iceSlideGame?: IceSlideHandle
}

type IceSlideProjected = IceSlideHudSnapshot

/** Overlay headlines byte-equal to the legacy initializer branches. */
const WIN_TITLE = 'MISSION COMPLETE!'

/** Stable null-session default so SSR markup matches the route. */
const IDLE_ICE_SLIDE_SNAPSHOT: GameSessionSnapshot<IceSlideProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: 0,
  projected: { score: 0, level: 1, moves: 0, crystals: 0 },
  result: null,
}

const IDLE_PROJECTED: IceSlideProjected = {
  score: 0,
  level: 1,
  moves: 0,
  crystals: 0,
}

const MODE_LABELS: Record<IceSlidePlayableMode, string> = {
  campaign: 'Campaign',
  daily: 'Daily',
  expedition: 'Expedition',
}

const MODE_OPTIONS = (['campaign', 'daily', 'expedition'] as const).map(
  mode => ({ value: mode, label: MODE_LABELS[mode] })
)

const ICE_SLIDE_RULES = [
  'Slide with arrow keys / WASD or a swipe — you keep sliding until you hit a wall or rock',
  'Stop on the green goal to clear the stage; red holes reset it',
  'Pick Campaign, Daily, or Expedition on this sheet, then press Start',
]

const ICE_SLIDE_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Swipe or use arrow keys / WASD to slide</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>You keep sliding on ice until you hit a wall or rock</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Stop on the green goal to clear the level</span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>Avoid red holes — they reset the level</span>
        </li>
        <li>
          <span className="std-rule-no">05</span>
          <span>Collect cyan crystals for bonus points</span>
        </li>
        <li>
          <span className="std-rule-no">06</span>
          <span>Reset reloads the current level</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <>
        <div className="std-rows">
          <div>
            <dt>Level clear</dt>
            <dd>200 × level</dd>
          </div>
          <div>
            <dt>At/under-par moves</dt>
            <dd>×25 each step</dd>
          </div>
          <div>
            <dt>Crystal</dt>
            <dd>+50</dd>
          </div>
          <div>
            <dt>Time bonus</dt>
            <dd>×5 / sec under the completion budget (6:00; Daily 5:00)</dd>
          </div>
        </div>
        <p>
          Daily brief: five seeded stages reset at 00:00 UTC each day — earn
          Clear, Efficient, and seeded Bonus stars (each optional star adds
          +100), and finish within the 5:00 completion budget. Play Again
          retries the same daily run and seed.
        </p>
      </>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Swipe or use arrow keys / WASD to slide · Reset reloads the current
        level · Expeditions offer an Undo charge on the Safe route.
      </p>
    ),
  },
]

const expeditionRiskMultiplier = (
  ICE_SLIDE_EXPEDITION_RISK_MULTIPLIER_BPS / 10_000
).toFixed(2)

function currentUtcDailyKey(): string {
  return createIceSlideDailyCompetitionKey(toIceSlideUtcDateKey(new Date()))
}

/**
 * The Ice Slide Daily ranking, owned by the Records sheet's `children`
 * slot (HPA-1292): the controller lives for exactly one Records visit —
 * it loads the selected/finished Daily competition key on mount (null
 * key = a non-Daily context: the panel stays hidden) and hides itself on
 * cleanup, so a fetch settling after the sheet closed can never repopulate
 * a detached panel.
 */
function DailyRankingSection({
  dailyKey,
  refreshToken,
}: {
  dailyKey: string | null
  /** Increments on every accepted save settlement: an already-mounted
   * ranking reloads (a save can settle while Records is open — the sheet
   * blocks play, but Results offers Records while the POST is in flight). */
  refreshToken: number
}): ReactNode {
  const panelRef = useRef<HTMLDivElement>(null)
  const dateRef = useRef<HTMLSpanElement>(null)
  const signedOutRef = useRef<HTMLParagraphElement>(null)
  const loadingRef = useRef<HTMLParagraphElement>(null)
  const emptyRef = useRef<HTMLParagraphElement>(null)
  const unavailableRef = useRef<HTMLParagraphElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const controllerRef = useRef<ReturnType<
    typeof createDailyLeaderboardController
  > | null>(null)

  useEffect(() => {
    const panel = panelRef.current
    const date = dateRef.current
    const signedOut = signedOutRef.current
    const loading = loadingRef.current
    const empty = emptyRef.current
    const unavailable = unavailableRef.current
    const rows = rowsRef.current
    if (
      !panel ||
      !date ||
      !signedOut ||
      !loading ||
      !empty ||
      !unavailable ||
      !rows
    ) {
      /* c8 ignore start -- defensive: every ref is attached to this
         component's own JSX below, so React sets them all before effects
         run; the guards can only fire if the panel markup changed */
      return
      /* c8 ignore stop */
    }
    const controller = createDailyLeaderboardController({
      panel,
      date,
      signedOut,
      loading,
      empty,
      unavailable,
      rows,
    })
    controllerRef.current = controller
    return () => {
      controller.hide()
      controllerRef.current = null
    }
  }, [])

  useEffect(() => {
    const controller = controllerRef.current
    if (!controller) {
      /* c8 ignore start -- defensive: the mount effect above always creates
         the controller before this effect runs in the same commit */
      return
      /* c8 ignore stop */
    }
    if (dailyKey === null) {
      controller.hide()
    } else {
      void controller.load(dailyKey)
    }
  }, [dailyKey, refreshToken])

  return (
    <div
      ref={panelRef}
      id="daily-leaderboard"
      className="hidden rounded-2xl border border-cetus-hairline bg-cetus-surface p-4 backdrop-blur-sm"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-mono text-sm tracking-wide text-cetus-accent">
          ▸ DAILY RANKING
        </h3>
        <span
          ref={dateRef}
          id="daily-leaderboard-date"
          className="text-xs text-cetus-ink-muted"
        >
          —
        </span>
      </div>
      <p
        ref={signedOutRef}
        id="daily-leaderboard-signed-out"
        className="hidden mt-2 text-xs text-cetus-ink-muted"
      >
        Sign in to submit a ranked result. You can still view today's ranking.
      </p>
      <div aria-live="polite" aria-atomic="true">
        <p
          ref={loadingRef}
          id="daily-leaderboard-loading"
          className="mt-3 text-sm text-cetus-ink-muted"
        >
          Loading ranking…
        </p>
        <p
          ref={emptyRef}
          id="daily-leaderboard-empty"
          className="hidden mt-3 text-sm text-cetus-ink-muted"
        >
          No ranked finishes yet.
        </p>
        <p
          ref={unavailableRef}
          id="daily-leaderboard-unavailable"
          className="hidden mt-3 text-sm text-cetus-ink-muted"
        >
          Ranking is temporarily unavailable.
        </p>
      </div>
      <div
        ref={rowsRef}
        id="daily-leaderboard-rows"
        className="hidden mt-3 space-y-2"
      />
    </div>
  )
}

// Minimal BaseGame-shaped bridge for the shared records lifecycle: the
// initializer's runGuard token plays the runId role, and settled outcomes
// are re-emitted as structured end events so superseded saves still refresh
// Records after the UI has correctly dropped them from the session.
type RunRecordsBridge = GameEventEmitter & {
  getRunId: () => number
}

/**
 * Ice Slide route island on the standard game shell (HPA-1292, HANDLE
 * pattern — the nonpausable multi-mode game, following Circuit Hacker).
 * React owns the HUD, sheets and the title-row tools via `useGameSession` +
 * `createHandleSession`; the effect imports the browser initializer and
 * mounts it on the shell board host (`#game-canvas-container`) ALONE — the
 * Daily leaderboard moved into the Records sheet, so init no longer
 * depends on any leaderboard refs. The mode selector is the Start sheet's
 * `SegmentedOption` (idle-only per R16); a finished run's same-run replay
 * (Daily: same date, Expedition: same seed) stays a dedicated Start-sheet
 * action — `Play Again` / `Retry Seed` — while picking a mode and pressing
 * Start is always a FRESH run (new Daily draw / new Expedition seed). The
 * bespoke deep UI stays initializer-imperative over in-board markup:
 * stage-clear overlay, expedition route-choice overlay + summaries, meta
 * panels and the level Reset control. The game is nonpausable — Help/
 * Records never pause — and the manual stop survives as the "End run"
 * title-row tool. The island's UI run gates stay the single display path:
 * the first outcome of a live run is accepted by run token, a save
 * settling for the displayed run only re-renders the status line, and a
 * superseded run's late callbacks never reopen Results. Non-posting
 * completions (Daily stop, zero-point finish) render Results with no
 * save-status line and zero POSTs. Persistence and achievement/challenge
 * toasts stay owned by `saveGameScore` inside the initializer — the
 * session's end result is display-only. Teardown disposes the session,
 * runs the handle cleanup (renderer, pointer/keyboard listeners) once and
 * clears the debug handle only if it still points at this instance.
 */
export default function IceSlideScreen({
  signedIn,
  initialMode = 'campaign',
}: {
  signedIn: boolean
  initialMode?: IceSlidePlayableMode
}) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<IceSlideHandle | null>(null)
  const handlersRef = useRef<HandleSessionHandlers<IceSlideProjected> | null>(
    null
  )
  // Reference-stable projected object: reallocated only when a HUD value
  // actually changes (handle-session setProjected compares by reference).
  const projectedRef = useRef<IceSlideProjected>(IDLE_PROJECTED)
  const [session, setSession] = useState<GameSession<IceSlideProjected> | null>(
    null
  )
  // Start/replay click guard while the async start is in flight (Start
  // button and segmented option disabled; a double click cannot start
  // twice).
  const [startPending, setStartPending] = useState(false)
  // Synchronous twin of startPending: a second activation in the same
  // tick (before React commits the disabled prop) must not reach the
  // handle — its rejection would clear the pending guard mid-start.
  const startPendingRef = useRef(false)
  // Start-sheet error for a thrown actions start/replay (retryable in
  // place; the Retry re-runs a fresh start with the selected mode).
  const [startError, setStartError] = useState(false)
  const [initError, setInitError] = useState(false)
  // Re-running the mount effect re-runs initialization (Retry).
  const [initAttempt, setInitAttempt] = useState(0)
  // The mode the NEXT run will use (Start sheet's segmented value,
  // initial = the route's ?mode= param; idle-only selection per R16).
  const [mode, setMode] = useState<IceSlidePlayableMode>(initialMode)
  // The finished run's replay identity: which Start-sheet replay action is
  // on offer ('Retry Seed' for Expedition, 'Play Again' otherwise). Null
  // while no finished run is pending replay; cleared when a fresh run
  // starts.
  const [replayMode, setReplayMode] = useState<IceSlidePlayableMode | null>(
    null
  )
  // The competition key the Records sheet's Daily ranking shows: the
  // current/last Daily run's key once one exists, else the active UTC day
  // while Daily is the selected mode, else null (panel hidden).
  const [dailyKey, setDailyKey] = useState<string | null>(
    initialMode === 'daily' ? currentUtcDailyKey() : null
  )
  // Pinned Daily identity: the current/last Daily run's runKey, set when
  // a Daily run actually starts. Null means the Records key is
  // clock-derived and must be re-resolved at Records entry (an idle open
  // past UTC midnight shows the new day's ranking, not the mount-time
  // yesterday key).
  const dailyRunKeyRef = useRef<string | null>(null)
  // Increments on every accepted save settlement (saved/unconfirmed,
  // stale-after-replay included): the Records child reloads its ranking
  // even while already mounted.
  const [recordsRefreshToken, setRecordsRefreshToken] = useState(0)
  // Results stats of the accepted run (captured from the outcome — the
  // game state may move on before the save settles).
  const [resultStats, setResultStats] = useState<IceSlideResultStats | null>(
    null
  )
  // Results heading of the accepted run (the initializer's outcome title:
  // 'MISSION COMPLETE!' / 'RUN ENDED').
  const [outcomeTitle, setOutcomeTitle] = useState<string | null>(null)
  // Independent island UI run token (distinct from the initializer's
  // persistence runGuard): the run whose result the UI currently displays.
  // Invalidated on start/replay click, replay/idle and unmount; the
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
  // Bespoke imperative node (initializer-written, never state-driven):
  // the failRun error banner.
  const errorRef = useRef<HTMLDivElement>(null)
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_ICE_SLIDE_SNAPSHOT
  )
  const { state: sheetState, send } = useGameSheets({
    status: snapshot.status,
    pausable: capabilities.pausable,
    /* c8 ignore start -- defensive: the game is nonpausable (never pauses
       implicitly; Help/Records stay open over live play) so useGameSheets
       never invokes these adapters */
    pause: () => actions.pause(),
    resume: () => actions.resume(),
    /* c8 ignore stop */
  })

  const {
    best,
    leaderboard,
    startBest,
    captureBaseline,
    recordDisplay,
    trackPendingSave,
  } = useRunRecords({
    gameId: GameID.ICE_SLIDE,
    signedIn,
    recordsOpen: sheetState.sheet === 'records',
    result: snapshot.result,
    game: recordsGameRef.current,
  })

  // The baseline captures at ACTUAL start (when the initializer's start()
  // resolves), which lives inside the mount effect — read the latest
  // closure through a ref, never the mount-time snapshot.
  const captureBaselineRef = useRef(captureBaseline)
  useEffect(() => {
    captureBaselineRef.current = captureBaseline
  })

  const showError = (message: string) => {
    const el = errorRef.current
    if (el) {
      el.textContent = message
      el.classList.remove('hidden')
    }
  }

  const hideError = () => {
    errorRef.current?.classList.add('hidden')
  }

  const pushProjected = (patch: Partial<IceSlideProjected>) => {
    const current = projectedRef.current
    const next = { ...current, ...patch }
    const changed =
      next.score !== current.score ||
      next.level !== current.level ||
      next.moves !== current.moves ||
      next.crystals !== current.crystals
    if (changed) {
      projectedRef.current = next
      handlersRef.current?.setProjected(next)
    }
  }

  useEffect(() => {
    let disposed = false
    let handle: IceSlideHandle | null = null
    const bundle = createHandleSession<IceSlideProjected>({
      capabilities: { pausable: false, resettable: false },
      snapshot: IDLE_ICE_SLIDE_SNAPSHOT,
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
        const { initializeIceSlide } =
          await import('@/lib/games/ice-slide/init')
        if (disposed) {
          return
        }
        handle = await initializeIceSlide(container, {
          onGameStart: () => {
            // The run ACTUALLY started (the game timer is live): capture
            // the pre-run best, arm the end gate for this run and close
            // the Start sheet. A pending or failed start never sends
            // `started` (a renderer failure after this point rejects
            // start() and recovers through onError/onIdle + the Start
            // sheet's Retry). The replay offer of any earlier finished
            // run is consumed by this new run's identity.
            captureBaselineRef.current()
            bundle.handlers.onStart()
            awaitingEndRef.current = true
            uiRunRef.current = null
            setOutcomeTitle(null)
            setResultStats(null)
            setStartError(false)
            setReplayMode(null)
            const runMode = initRef.current?.getGame()?.getState().mode
            if (runMode === 'daily') {
              const runKey = initRef.current?.getGame()?.getState().runKey
              dailyRunKeyRef.current = runKey ?? null
              setDailyKey(runKey ?? currentUtcDailyKey())
            } else {
              setDailyKey(null)
            }
            send({ type: 'started' })
          },
          onMove: () => {},
          onCrystal: () => {},
          onLevelClear: () => {},
          onHazard: () => {},
          onScoreUpdate: () => {},
          onTimeUpdate: () => {},
          onWin: () => {},
          onHudSync: hud => {
            pushProjected(hud)
          },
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
              // The ranking child reloads on settlement even while the
              // Records sheet is already open (stale-after-replay too).
              setRecordsRefreshToken(token => token + 1)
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
              setOutcomeTitle(outcome.title)
              setResultStats(outcome.resultStats)
              const finishedMode = initRef.current?.getGame()?.getState().mode
              if (finishedMode) {
                setReplayMode(finishedMode)
              }
            } else if (uiRunRef.current !== outcome.runToken) {
              // Status replacement for a run the UI no longer displays
              // (e.g. the save landed after replay): ignore — must not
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
          onError: (_title, message) => {
            // Fatal mid-run failure (failRun): the initializer has already
            // torn the run down — show the message banner and return the
            // session to idle (the sheet machine then reopens Start).
            showError(message)
            bundle.handlers.onIdle?.()
            uiRunRef.current = null
            awaitingEndRef.current = false
            dailyRunKeyRef.current = null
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
      ;(window as WindowWithIceSlideGame).iceSlideGame = handle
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
      const debugHandle = (window as WindowWithIceSlideGame).iceSlideGame
      if (debugHandle === handle) {
        delete (window as WindowWithIceSlideGame).iceSlideGame
      }
    }
    // Mount-once effect (StrictMode-tolerant): the init callback closures
    // read refs, never stale render state.
  }, [initAttempt, send])

  // Start click = a FRESH run in the selected mode (new Daily draw at the
  // current UTC day, new Expedition seed). Two steps like Circuit Hacker:
  // the click invalidates the UI run token and the finished run's replay
  // offer, resets the projection and parks the sheet in its pending guard;
  // `started` is sent only from the initializer's onGameStart callback
  // (timer live). A rejected start is recoverable in place (Retry re-runs
  // the same sequence).
  const handleStart = () => {
    const handle = initRef.current
    if (!handle || session === null || startPendingRef.current) {
      return
    }
    /* c8 ignore start -- defensive: a retried activation can only land in
       the one-commit window between start() resolving and the dialog
       unmounting (the Start button flips enabled-again there); not
       drivable deterministically in tests */
    if (session.getCachedSnapshot().status !== 'idle') {
      return
    }
    /* c8 ignore stop */
    startPendingRef.current = true
    // Outcomes from any earlier run are stale from this instant, and its
    // replay offer is gone (a fresh start replaces the retry identity).
    // The pinned Daily key retires with it — a Daily start re-pins the
    // NEW run's key from onGameStart (I3).
    uiRunRef.current = null
    awaitingEndRef.current = false
    dailyRunKeyRef.current = null
    setReplayMode(null)
    projectedRef.current = { ...IDLE_PROJECTED }
    handlersRef.current?.setProjected(projectedRef.current)
    hideError()
    setStartError(false)
    setStartPending(true)
    void handle
      .start(mode)
      .catch(() => {
        setStartError(true)
      })
      .finally(() => {
        startPendingRef.current = false
        setStartPending(false)
      })
  }

  // Idle-only mode swap through the Start sheet's segmented option (R16):
  // Ice Slide has no idle board preview, so the selection only commits the
  // next run's mode; the Daily ranking key follows it (the pinned run key
  // when a Daily identity exists, else the active UTC day). R22: this IS
  // the Change Mode action — picking a different mode clears the finished
  // run's same-run replay offer, so Start becomes a fresh run in the
  // newly selected mode.
  const selectMode = (next: IceSlidePlayableMode) => {
    if (session === null || snapshot.status !== 'idle') {
      /* c8 ignore start -- defensive: the segmented option is disabled
         unless idle, so a swap can only land in the one-commit
         pending-start window */
      return
      /* c8 ignore stop */
    }
    if (next !== mode) {
      setReplayMode(null)
      // The finished run's identity is discarded with its replay offer
      // (I3): the pinned Daily key retires so a later idle Daily selection
      // resolves the ACTIVE UTC day instead of resurrecting the old date.
      dailyRunKeyRef.current = null
    }
    setMode(next)
    setDailyKey(
      next === 'daily' ? (dailyRunKeyRef.current ?? currentUtcDailyKey()) : null
    )
  }

  const stopGame = () => {
    // The one intentional shell exception: the existing manual stop, kept
    // as a title-row tool while a run is live — never a pause. Any live
    // run reports an outcome through onRunEnded (scoring stop, Daily and
    // Expedition stops, and a zero-point Campaign stop — which renders
    // Results without a save-status line) and transitions to finished;
    // the idle fallback only covers a stop on a non-playing run.
    initRef.current?.stop()
    if (awaitingEndRef.current) {
      handlersRef.current?.onIdle?.()
      uiRunRef.current = null
      awaitingEndRef.current = false
    }
  }

  // Results' uniform "Play again": explicit idle — no lingering finished
  // status, no silent auto-start. The Start sheet reopens with the
  // finished run's mode retained as the selection and its replay offer
  // (Play Again / Retry Seed) in place. This is the legacy Change Mode
  // surface, so it also clears the run's in-board meta panels and
  // summaries exactly like the legacy button did.
  const handleResultsPlayAgain = () => {
    // Track a still-pending save before invalidating the run token; its
    // late settlement is dropped from the session but must still refresh
    // the records lifecycle through the bridge.
    trackPendingSave()
    handlersRef.current?.onIdle?.()
    uiRunRef.current = null
    awaitingEndRef.current = false
    setOutcomeTitle(null)
    setResultStats(null)
    // A non-Daily replay offer carries no Daily identity (I3): retire the
    // pinned key. A Daily replay keeps it — the offer replays the same date.
    if (replayMode !== 'daily') {
      dailyRunKeyRef.current = null
    }
    setMode(previous => replayMode ?? previous)
    hideError()
    // The in-board meta panels return to hidden on the Change Mode
    // surface (the run summaries live in the Results sheet content and
    // unmount with it).
    for (const id of ['daily-meta', 'expedition-meta']) {
      document.getElementById(id)?.classList.add('hidden')
    }
    send({ type: 'playAgain' })
  }

  // Start sheet's same-run replay: Daily replays the same UTC date,
  // Expedition the same seed (Retry Seed), Campaign a fresh campaign run —
  // the initializer's playAgain() identity rules, untouched. `started`
  // comes from the initializer's onGameStart callback like a fresh start.
  const handleReplay = () => {
    const handle = initRef.current
    /* c8 ignore start -- defensive: the replay button is disabled while
       pending, and a finished run always leaves handle and session set */
    if (!handle || session === null || startPendingRef.current) {
      return
    }
    /* c8 ignore stop */
    /* c8 ignore start -- defensive: same one-commit window as handleStart
       (the replay button flips enabled-again between playAgain() resolving
       and the dialog unmounting); not drivable deterministically in tests */
    if (session.getCachedSnapshot().status !== 'idle') {
      return
    }
    /* c8 ignore stop */
    startPendingRef.current = true
    uiRunRef.current = null
    awaitingEndRef.current = false
    // A non-Daily replay discards the Daily identity (I3); a Daily replay
    // re-pins the same date from onGameStart.
    if (replayMode !== 'daily') {
      dailyRunKeyRef.current = null
    }
    trackPendingSave()
    handlersRef.current?.onIdle?.()
    projectedRef.current = { ...IDLE_PROJECTED }
    handlersRef.current?.setProjected(projectedRef.current)
    hideError()
    setStartError(false)
    setStartPending(true)
    void handle
      .playAgain()
      .catch(() => {
        setStartError(true)
      })
      .finally(() => {
        startPendingRef.current = false
        setStartPending(false)
      })
  }

  const openRecords = () => {
    // The clock-derived Daily key resolves at Records ENTRY, not island
    // mount: an idle open past UTC midnight must load the new day's
    // ranking. A pinned Daily run identity survives unchanged.
    if (mode === 'daily' && dailyRunKeyRef.current === null) {
      setDailyKey(currentUtcDailyKey())
    }
    send({ type: 'openRecords' })
  }

  const retryInit = () => {
    setInitError(false)
    setInitAttempt(attempt => attempt + 1)
  }

  // R21: the finished run's summaries (Daily stars / Expedition summary)
  // render inside the Results sheet; the initializer's finish-time writes
  // land before that sheet mounts, so they are re-issued once it exists.
  useEffect(() => {
    if (sheetState.sheet === 'results' && snapshot.result) {
      initRef.current?.refreshRunSummaries()
    }
  }, [sheetState.sheet, snapshot.result])

  const running = snapshot.status === 'running'

  // N1/C2: the shell sizes the ice-slide host from two measured custom
  // properties because the Pixi canvas is a replaced element whose
  // max-height:100% only resolves against a DEFINITE height chain — with
  // an auto-height host the percentage stayed indefinite, the canvas kept
  // its natural size and the flex column compressed the board wrapper
  // under the mode panels instead. Measure the visible non-board rows
  // (error banner, mode panels, reset button, plus their column gaps)
  // into --ice-slide-fixed and the width-scaled natural canvas height
  // into --ice-slide-natural: the CSS floor (240px board + the fixed
  // rows) then beats the viewport cap on short viewports, so the page
  // scrolls instead of overlapping the panels.
  useEffect(() => {
    const container = boardRef.current
    const boardArea = container?.parentElement
    const column = boardArea?.parentElement
    const host = column?.parentElement
    if (!container || !boardArea || !column || !host) {
      return
    }
    const measure = () => {
      let fixed = 0
      let visibleRows = 0
      for (const child of Array.from(column.children)) {
        if (!(child instanceof HTMLElement) || child === boardArea) {
          continue
        }
        if (child.getClientRects().length === 0) {
          continue
        }
        fixed += child.getBoundingClientRect().height
        visibleRows += 1
      }
      // gap-3: each visible row under the board adds one 12px column gap.
      fixed += visibleRows * 12
      // The canvas displays at its intrinsic bitmap size scaled by the
      // width constraint alone — the height the host must reach so the
      // board is never height-compressed while space allows. The +2 is
      // the host's own border under border-box sizing.
      let boardHeight = 240
      const canvas = container.querySelector('canvas')
      if (canvas !== null && canvas.width > 0 && canvas.height > 0) {
        const scale = Math.min(1, host.clientWidth / canvas.width)
        boardHeight = canvas.height * scale
      }
      host.style.setProperty('--ice-slide-fixed', `${fixed}px`)
      host.style.setProperty(
        '--ice-slide-natural',
        `${fixed + boardHeight + 2}px`
      )
    }
    measure()
    // The initializer replaces the canvas when it rebuilds the renderer
    // for a new grid size; the mode panels and error banner resize and
    // show/hide imperatively during the run.
    const mutations = new MutationObserver(measure)
    mutations.observe(container, { childList: true })
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        mutations.disconnect()
      }
    }
    const resizes = new ResizeObserver(measure)
    resizes.observe(host)
    for (const child of Array.from(column.children)) {
      if (child instanceof HTMLElement && child !== boardArea) {
        resizes.observe(child)
      }
    }
    return () => {
      mutations.disconnect()
      resizes.disconnect()
    }
  }, [running])

  const sheet = sheetState.sheet
  const result = snapshot.result

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Ice Slide'
        sheetContent = (
          <StartSheet
            gameTitle="Ice Slide"
            rules={ICE_SLIDE_RULES}
            option={
              <>
                {replayMode !== null && (
                  <Button
                    id="play-again-btn"
                    type="button"
                    variant="outline"
                    size="lg"
                    className="w-full"
                    onClick={handleReplay}
                    disabled={startPending}
                  >
                    {replayMode === 'expedition' ? 'Retry Seed' : 'Play Again'}
                  </Button>
                )}
                {replayMode === 'expedition' && (
                  <Button
                    id="new-expedition-btn"
                    type="button"
                    variant="outline"
                    size="lg"
                    className="w-full"
                    onClick={handleStart}
                    disabled={startPending}
                  >
                    New Expedition
                  </Button>
                )}
                <SegmentedOption
                  label="Mode"
                  name="ice-slide-mode"
                  options={MODE_OPTIONS}
                  value={mode}
                  onChange={selectMode}
                  disabled={
                    session === null ||
                    startPending ||
                    snapshot.status !== 'idle'
                  }
                />
              </>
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
            sections={ICE_SLIDE_HELP_SECTIONS}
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
            // Nonpausable: play keeps going behind the sheet — warn only
            // while a run is actually live (Records also opens from
            // Start/Results where it is not).
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            // The Daily ranking lives here (HPA-1292): the child owns the
            // leaderboard controller and loads the selected/finished Daily
            // competition key.
            onBack={() => send({ type: 'back' })}
          >
            <DailyRankingSection
              dailyKey={dailyKey}
              refreshToken={recordsRefreshToken}
            />
          </RecordsSheet>
        )
        break
      case 'results':
        sheetTitle = outcomeTitle ?? WIN_TITLE
        sheetContent = (
          <>
            {/* R21: end-of-run summaries are Results-sheet content (above
                the stats) — the initializer re-issues its finish-time
                writes once this sheet mounts (refreshRunSummaries). The
                ids stay frozen; the writes stay imperative. */}
            <div
              id="run-final-stage-result"
              className="hidden text-left text-sm text-cetus-ink"
            >
              <div
                id="run-final-heading"
                className="mb-2 font-mono text-cetus-accent"
              >
                Daily stars
              </div>
              <div id="run-final-clear">— Clear</div>
              <div id="run-final-efficient">— Efficient</div>
              <div id="run-final-bonus">— Bonus</div>
            </div>
            <div
              id="expedition-summary"
              className="hidden mb-4 text-left text-sm text-cetus-ink"
            >
              <div className="mb-2 font-mono text-cetus-accent">
                Expedition summary
              </div>
              <div className="space-y-1 text-xs text-cetus-ink-muted">
                <div>
                  Seed:{' '}
                  <span
                    id="expedition-summary-seed"
                    className="font-mono text-cetus-ink"
                  >
                    —
                  </span>
                </div>
                <div id="expedition-summary-progress">0 / 6 stages</div>
                <div id="expedition-summary-stars">0 / 18 stars</div>
                <div>
                  Moves: <span id="expedition-summary-moves">0</span>
                </div>
                <div>
                  Crystals: <span id="expedition-summary-crystals">0</span>
                </div>
                <div id="expedition-summary-attempts">Falls 0 · Resets 0</div>
                <div>
                  Time: <span id="expedition-summary-time">0:00</span>
                </div>
              </div>
            </div>
            <ResultsSheet
              outcome={outcomeTitle ?? 'Run complete'}
              score={result?.score ?? snapshot.score}
              stats={[
                {
                  label: 'Levels cleared',
                  value: resultStats
                    ? `${resultStats.levelsCleared} / ${resultStats.stagesTotal}`
                    : '—',
                },
                {
                  label: 'Moves vs par',
                  value: resultStats
                    ? `${resultStats.movesVsPar.moves} vs ${resultStats.movesVsPar.par}`
                    : '—',
                },
                { label: 'Crystals', value: resultStats?.crystals ?? 0 },
              ]}
              // The pre-run baseline only — a post-submit best refresh or a
              // stale-mark error never changes this line.
              record={
                <RecordLine
                  display={recordDisplay(result)}
                  score={result?.score ?? snapshot.score}
                />
              }
              // Undefined for non-posting completions (Daily stop, zero-point
              // finish): the save-status line renders nothing at all.
              saveStatus={
                result?.saveStatus === undefined ? undefined : (
                  <SaveStatusLine
                    status={result.saveStatus}
                    code={result?.saveCode}
                    signedIn={signedIn}
                  />
                )
              }
              onPlayAgain={handleResultsPlayAgain}
              onRecords={openRecords}
            />
          </>
        )
        break
      /* c8 ignore start -- unreachable: the game is nonpausable and
         renders no Pause tool; a typed no-op keeps the switch exhaustive */
      case 'pause':
        sheetContent = null
        break
      /* c8 ignore stop */
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.ICE_SLIDE}
      title="Ice Slide"
      phase={snapshot.status}
      tools={
        <>
          {/* ShellTools for Help/Records (O2 — the R24/R25 keyboard
              contract lives there); pausable=false renders no Pause
              tool. The modal makes the row inert while a sheet is open. */}
          <ShellTools
            onHelp={() => send({ type: 'openHelp' })}
            onRecords={openRecords}
            running={running}
            pausable={false}
          />
          {/* End run ONLY while a run is live (the mockup's one intentional
              exception): preserves the existing manual stop. No Pause tool
              and no dock — the game is nonpausable and swipe-driven. */}
          {running && (
            <button
              type="button"
              aria-label="End run"
              data-game-key-passthrough=""
              onKeyDown={event => {
                if (event.key !== 'Enter' && event.key !== ' ') {
                  return
                }
                event.preventDefault()
                if (event.repeat) {
                  return
                }
                stopGame()
              }}
              onKeyUp={event => {
                if (event.key !== 'Enter' && event.key !== ' ') {
                  return
                }
                event.preventDefault()
              }}
              onClick={stopGame}
            >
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
          value: snapshot.projected.score,
          id: 'ice-slide-score',
        },
        {
          label: 'Level',
          value: snapshot.projected.level,
          id: 'ice-slide-level',
        },
        {
          label: 'Moves',
          value: snapshot.projected.moves,
          id: 'ice-slide-moves',
        },
        {
          label: 'Crystals',
          value: snapshot.projected.crystals,
          id: 'ice-slide-crystals',
        },
      ]}
      // Elapsed-clock game: no countdown bar.
      timerFraction={null}
      board={
        <div className="flex min-h-0 w-full flex-1 flex-col gap-3">
          <div className="relative flex w-full min-h-0 flex-1 flex-col">
            <div
              ref={boardRef}
              id="game-canvas-container"
              className="flex min-h-[240px] w-full flex-1 items-center justify-center rounded-lg bg-black/30"
            />

            {/* Stage-clear overlay: initializer-imperative (bespoke). */}
            <div
              id="stage-clear-overlay"
              className="absolute inset-0 z-40 hidden flex items-center justify-center rounded-lg bg-black/90 p-4"
            >
              <div className="w-full max-w-md rounded-2xl border border-cetus-accent/50 bg-cetus-surface p-6 text-center shadow-2xl">
                <h2
                  id="stage-clear-title"
                  className="cetus-wordmark cetus-wordmark--glow text-2xl"
                >
                  Stage clear
                </h2>
                <p id="stage-clear-score" className="mt-2 text-cetus-accent">
                  +0
                </p>
                <div className="mt-5 space-y-2 text-left text-sm text-cetus-ink">
                  <div id="stage-clear-clear">— Clear</div>
                  <div id="stage-clear-efficient">— Efficient</div>
                  <div id="stage-clear-bonus">— Bonus</div>
                </div>
                <Button
                  id="stage-clear-continue-btn"
                  type="button"
                  // Game keys must not be swallowed by this control's
                  // (possibly stale) focus — the board lock owns input
                  // gating while the overlay is up.
                  data-game-key-passthrough=""
                  className="mt-6 w-full"
                  size="lg"
                >
                  Continue
                </Button>
              </div>
            </div>

            {/* Expedition route-choice overlay: initializer-imperative. */}
            <div
              id="expedition-route-choice-overlay"
              className="absolute inset-0 z-50 hidden flex items-center justify-center rounded-lg bg-black/90 p-4"
            >
              <div className="w-full max-w-md rounded-2xl border border-cetus-accent/50 bg-cetus-surface p-6 text-center shadow-2xl">
                <h2 className="cetus-wordmark cetus-wordmark--glow text-2xl">
                  Choose your route
                </h2>
                <p className="mt-2 text-sm text-cetus-ink-muted">
                  Pick a protocol for the next stage.
                </p>
                <div className="mt-5 grid gap-3">
                  {/* No React onClick: the initializer wires these clicks
                      (tracked listeners) — Signal Switch gate precedent. */}
                  <Button
                    id="expedition-safe-btn"
                    type="button"
                    data-game-key-passthrough=""
                  >
                    Safe Cache — Gain 1 Undo charge · next stage ×1.00
                  </Button>
                  <Button
                    id="expedition-risk-btn"
                    type="button"
                    data-game-key-passthrough=""
                  >
                    Risk Protocol — Extra bonus objective · next stage ×
                    {expeditionRiskMultiplier}
                  </Button>
                </div>
              </div>
            </div>
          </div>

          {/* Legacy message-only error banner (initializer failRun writes
              it imperatively — not state-driven). */}
          <div
            ref={errorRef}
            id="game-error"
            className="hidden rounded-md border border-amber-700/50 bg-amber-950/40 px-3 py-2 text-center text-sm text-amber-400"
          />

          {/* Daily meta panel: initializer-imperative (bespoke). Same
              classes as Card variant="glass" — a plain div so the
              imperative visibility writes need no React state. */}
          <div
            id="daily-meta"
            className="hidden rounded-2xl border border-cetus-hairline bg-cetus-surface p-4 backdrop-blur-sm"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <div className="font-mono text-sm text-cetus-accent">
                Daily <span id="daily-date">—</span>
              </div>
              <div id="daily-reset" className="text-xs text-cetus-ink-muted">
                —
              </div>
              <div
                id="daily-stage-progress"
                className="w-full text-xs font-mono text-cetus-ink-muted"
              >
                Stage 1 / 5
              </div>
            </div>
            <div className="mt-3 grid gap-1 text-xs text-cetus-ink-muted sm:grid-cols-3">
              <span id="daily-objective-clear">Clear the stage</span>
              <span id="daily-objective-efficient">Efficient: —</span>
              <span id="daily-objective-bonus">Bonus: —</span>
            </div>
          </div>

          {/* Expedition meta panel: initializer-imperative (bespoke). */}
          <div
            id="expedition-meta"
            className="hidden rounded-2xl border border-cetus-hairline bg-cetus-surface p-4 backdrop-blur-sm"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <div className="font-mono text-sm text-cetus-accent">
                Expedition <span id="expedition-seed">—</span>
              </div>
              <div
                id="expedition-stage-progress"
                className="w-full text-xs font-mono text-cetus-ink-muted"
              >
                Stage 1 / 6
              </div>
            </div>
            <div className="mt-3 grid gap-1 text-xs text-cetus-ink-muted sm:grid-cols-2">
              <span id="expedition-stars">Stars 0 / —</span>
              <span id="expedition-attempts">Falls 0 · Resets 0</span>
            </div>
            <div className="mt-3 grid gap-1 text-xs text-cetus-ink-muted sm:grid-cols-3">
              <span id="expedition-objective-clear">Clear the stage</span>
              <span id="expedition-objective-efficient">Efficient: —</span>
              <span id="expedition-objective-bonus">Bonus: —</span>
            </div>
            {/* No React onClick: init-wired; the initializer imperatively
                toggles this button's disabled state + label. */}
            <Button
              id="expedition-undo-btn"
              type="button"
              variant="outline"
              size="sm"
              disabled
              data-game-key-passthrough=""
              className="mt-3"
            >
              Undo (0)
            </Button>
          </div>

          {/* Level Reset control (initializer-guarded): reloads the
              current stage while a run is live. */}
          {running && (
            <Button
              id="reset-btn"
              type="button"
              variant="outline"
              size="sm"
              data-game-key-passthrough=""
              className="self-start"
              onClick={() => initRef.current?.resetLevel()}
            >
              Reset level
            </Button>
          )}
        </div>
      }
      hint="Swipe or use arrow keys / WASD to slide · reach the goal in the fewest moves"
      // Square-ish dynamic canvas (setupPixiJS caps it at natural size and
      // scales down); the in-board meta panels + summaries make the content
      // taller than the square (R1: 576px canvas + ~300px panels ≫ the
      // 260px floor). The host height is the measured natural content
      // height capped by the viewport chrome budget and floored at the
      // 240px usable board plus those panels — short viewports scroll the
      // page instead of compressing the board under the panels (N1/C2;
      // the generic auto-fit contract stays uncapped so DOM-card boards
      // like Potion Sorter Hard never clip).
      boardFit="ice-slide"
      // The legacy board wrapper's max width (max-w-xl).
      boardMaxPx={576}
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
