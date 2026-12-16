import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  createBaseGameSession,
  useGameSession,
  type GameSession,
  type GameSessionSnapshot,
} from '@cetus/app-core'
import { Button } from '@cetus/ui'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import {
  DEFAULT_GAME2048_CONFIG,
  type Game2048,
} from '@cetus/games/2048/Game2048'
import type {
  Game2048Stats,
  Game2048State,
} from '@cetus/games/2048/frameworkTypes'
import { getTileColor } from '@cetus/games/2048/utils'
import { CommissionSection } from '@/components/games/standard/CommissionSection'
import { GameSheet } from '@/components/games/standard/GameSheet'
import {
  HELP_SHEET_DEFAULT_TITLE,
  HelpSheet,
  PauseSheet,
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
import {
  useVisitHistory,
  type VisitEntry,
} from '@/components/games/standard/useVisitHistory'
import type { Game2048Decision } from '@/lib/games/2048/decision'
import type { Game2048InitResult } from '@/lib/games/2048/initFramework'
import { setRewardReducedMotion } from '@/lib/reducedMotion'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

// The seven-rung ascent ladder the e2e milestone assertions walk.
const ladder = [64, 128, 256, 512, 1024, 2048, 4096]

type UndoBudget = '0' | '1' | '3'

const UNDO_OPTIONS: { value: UndoBudget; label: string }[] = [
  { value: '0', label: 'None' },
  { value: '1', label: 'One' },
  { value: '3', label: 'Three' },
]

interface Game2048Projected {
  maxTile: number
  moveCount: number
  mergeCount: number
  undosLeft: number
  undosUsed: number
  canUndo: boolean
}

type WindowWithGame2048 = Window & { game2048?: Game2048InitResult }

/** Stable null-session default so SSR markup matches the migrated route. */
const IDLE_GAME2048_SNAPSHOT: GameSessionSnapshot<Game2048Projected> = {
  status: 'idle',
  score: 0,
  timeRemaining: DEFAULT_GAME2048_CONFIG.duration,
  projected: {
    maxTile: 0,
    moveCount: 0,
    mergeCount: 0,
    undosLeft: DEFAULT_GAME2048_CONFIG.undos,
    undosUsed: 0,
    canUndo: false,
  },
  result: null,
}

/** Project HUD/Results fallback fields with a stable reference. */
function create2048Projector(game: Game2048) {
  let cached: Game2048Projected = IDLE_GAME2048_SNAPSHOT.projected
  return (state: BaseGameState): Game2048Projected => {
    const s = state as Game2048State
    const canUndo = game.canUndo()
    if (
      cached.maxTile !== s.maxTile ||
      cached.moveCount !== s.moveCount ||
      cached.mergeCount !== s.mergeCount ||
      cached.undosLeft !== s.undosLeft ||
      cached.undosUsed !== s.undosUsed ||
      cached.canUndo !== canUndo
    ) {
      cached = {
        maxTile: s.maxTile,
        moveCount: s.moveCount,
        mergeCount: s.mergeCount,
        undosLeft: s.undosLeft,
        undosUsed: s.undosUsed,
        canUndo,
      }
    }
    return cached
  }
}

const GAME2048_RULES = [
  'Slide every tile with a swipe or arrow keys',
  'Equal tiles join into their sum',
  'Reach 2048 — then keep going',
]

const GAME2048_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Every tile slides as far as it can in the chosen direction.
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>
            Equal tiles join into their sum; each tile joins once per move.
          </span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>
            Reach 2048, then keep going. If the board locks with an undo left,
            choose whether to undo or finish.
          </span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Each merge scores the new tile’s value. Undo subtracts the points from
        the last move.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: <p>Swipe or arrow keys / WASD slide · U undoes · P pauses.</p>,
  },
]

interface PreferenceToggleProps {
  id?: string
  label: string
  pressed: boolean
  onChange(pressed: boolean): void
}

function PreferenceToggle({
  id,
  label,
  pressed,
  onChange,
}: PreferenceToggleProps) {
  return (
    <button
      type="button"
      id={id}
      className="std-pref-row"
      aria-label={label}
      aria-pressed={pressed}
      onClick={() => onChange(!pressed)}
    >
      <span>{label}</span>
      <span className="std-label">{pressed ? 'On' : 'Off'}</span>
    </button>
  )
}

function VisitHistory({ visits }: { visits: VisitEntry[] }) {
  if (visits.length === 0) {
    return (
      <>
        <div className="std-sheet-top">
          <span className="std-kicker">Dives this visit</span>
        </div>
        <p id="empty-log" className="std-help-content">
          Nothing logged yet — your first dive gets a line here.
        </p>
      </>
    )
  }
  return (
    <>
      <div className="std-sheet-top">
        <span className="std-kicker">Dives this visit</span>
      </div>
      <ol id="recent-dives" className="game2048-visits">
        {visits.map((visit, index) => {
          const stats = visit.stats as Partial<Game2048Stats>
          const moves = stats.moveCount ?? 0
          const undosUsed = stats.undosUsed ?? 0
          return (
            <li key={visit.runId}>
              <span>
                Dive {visits.length - index} · Tile {stats.maxTile ?? 0} ·{' '}
                {moves} move{moves === 1 ? '' : 's'}
                {undosUsed > 0
                  ? ` · ${undosUsed} undo${undosUsed === 1 ? '' : 's'}`
                  : ''}
              </span>
              <span className="game2048-visit-score">
                {visit.score.toLocaleString()}
              </span>
            </li>
          )
        })}
      </ol>
    </>
  )
}

interface DecisionBodyProps {
  decision: Exclude<Game2048Decision, null>
  score: number
  maxTile: number
  moveCount: number
  mergeCount: number
  onKeepPlaying(): void
  onUndo(): void
  onFinish(): void
}

/**
 * 2048 decisions look like Results but are not completions (HPA-1291):
 * same score/stat presentation in the Pause slot with only the decision
 * actions — no Resume, P shortcut, Escape/backdrop dismissal, Play again,
 * save status or New best.
 */
function DecisionBody({
  decision,
  score,
  maxTile,
  moveCount,
  mergeCount,
  onKeepPlaying,
  onUndo,
  onFinish,
}: DecisionBodyProps) {
  return (
    <div className="std-sheet-body" data-decision={decision}>
      <div className="std-score-row">
        <div className="std-score-main">
          <span className="std-label">Score</span>
          <span className="std-score-value">{score}</span>
        </div>
      </div>
      <dl className="std-rows">
        <div>
          <dt>Highest tile</dt>
          <dd>{maxTile}</dd>
        </div>
        <div>
          <dt>Moves made</dt>
          <dd>{moveCount}</dd>
        </div>
        <div>
          <dt>Merges</dt>
          <dd>{mergeCount}</dd>
        </div>
      </dl>
      <div className="std-actions">
        {decision === 'win' && (
          <Button
            type="button"
            variant="primary"
            size="lg"
            className="h-13 w-full"
            onClick={onKeepPlaying}
          >
            Keep playing
          </Button>
        )}
        {decision === 'stuck' && (
          <Button
            type="button"
            variant="primary"
            size="lg"
            className="h-13 w-full"
            onClick={onUndo}
          >
            Undo last move
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          onClick={onFinish}
        >
          Finish
        </Button>
      </div>
    </div>
  )
}

/**
 * 2048 route island on the standard game shell (HPA-1291). React owns the
 * HUD, ladder/dock, decision and terminal sheets, Pause preferences and
 * Records history/commissions via `useGameSession` + `useGameSheets` +
 * `useRunRecords` + `useVisitHistory`. The synchronous decision pause and
 * acknowledged run ID live in the handle (web host, not shared game state);
 * the board host `#game-2048-container` stays mounted across sheets.
 */
export default function Game2048Screen({ signedIn }: { signedIn: boolean }) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<Game2048InitResult | null>(null)
  const [session, setSession] = useState<GameSession<Game2048Projected> | null>(
    null
  )
  const [initError, setInitError] = useState(false)
  const [startError, setStartError] = useState(false)
  const startAcceptedRef = useRef(false)
  const decisionActionRef = useRef(false)
  const [initAttempt, setInitAttempt] = useState(0)
  const [undos, setUndos] = useState<UndoBudget>('1')
  const [sound, setSound] = useState(true)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [decisionRevision, bumpDecision] = useReducer((n: number) => n + 1, 0)
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_GAME2048_SNAPSHOT
  )

  useEffect(() => {
    let disposed = false
    let createdSession: GameSession<Game2048Projected> | null = null
    let createdInit: Game2048InitResult | null = null
    const controller = new AbortController()

    const mount = async () => {
      const container = boardRef.current
      if (!container) {
        return
      }
      try {
        const { mount: mountController } =
          await import('@/lib/games/2048/controller')
        if (disposed) {
          controller.abort()
          return
        }
        const result = await mountController(container, controller.signal)
        if (disposed) {
          controller.abort()
          return
        }
        if (!result) {
          setInitError(true)
          controller.abort()
          return
        }
        createdInit = result
        initRef.current = result
        createdSession = createBaseGameSession(
          result.game,
          create2048Projector(result.game)
        )
        ;(window as WindowWithGame2048).game2048 = result
        setSession(createdSession)
      } catch {
        if (!disposed) {
          setInitError(true)
          controller.abort()
        }
      }
    }
    void mount()

    return () => {
      disposed = true
      createdSession?.dispose()
      initRef.current = null
      controller.abort()
      const debugHandle = (window as WindowWithGame2048).game2048
      if (debugHandle === createdInit) {
        delete (window as WindowWithGame2048).game2048
      }
    }
  }, [initAttempt])

  // Apply selected board preferences / sound / next-run undo budget once
  // the handle exists and whenever they change; state lives in the island.
  useEffect(() => {
    if (!session) {
      return
    }
    initRef.current?.setSound(sound)
  }, [session, sound])

  useEffect(() => {
    if (!session) {
      return
    }
    initRef.current?.setReducedMotion(reducedMotion)
  }, [session, reducedMotion])

  useEffect(() => {
    if (!session) {
      return
    }
    initRef.current?.game.setUndos(Number(undos))
  }, [session, undos])

  // Effective reduced motion: before an explicit in-mount toggle, follow the
  // live system media query (with listener); once toggled, the explicit value
  // wins for this mount. Never writes site-wide preferences.
  const explicitReducedMotionRef = useRef(false)
  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    const supportsEventListener =
      typeof media?.addEventListener === 'function' &&
      typeof media.removeEventListener === 'function'
    const supportsLegacyListener =
      typeof media?.addListener === 'function' &&
      typeof media.removeListener === 'function'
    const syncSystem = () => {
      if (!explicitReducedMotionRef.current) {
        setReducedMotion(media?.matches ?? false)
      }
    }
    syncSystem()
    if (media) {
      if (supportsEventListener) {
        media.addEventListener('change', syncSystem)
      } else if (supportsLegacyListener) {
        media.addListener(syncSystem)
      }
    }
    return () => {
      if (!media) {
        return
      }
      if (supportsEventListener) {
        media.removeEventListener('change', syncSystem)
      } else if (supportsLegacyListener) {
        media.removeListener(syncSystem)
      }
    }
  }, [])

  useEffect(() => {
    setRewardReducedMotion(reducedMotion)
  }, [reducedMotion])

  useEffect(
    () => () => {
      setRewardReducedMotion(null)
    },
    []
  )

  const handleReducedMotionChange = (enabled: boolean) => {
    explicitReducedMotionRef.current = true
    setReducedMotion(enabled)
  }

  // A foreign dialog (the modal reward) owns the top layer while visible;
  // pause a live run so input cannot resolve behind it.
  useEffect(() => {
    const onDialogToggle = (event: Event) => {
      const target = event.target
      if (!(target instanceof HTMLDialogElement)) {
        return
      }
      if (target.hasAttribute('data-game-sheet')) {
        return
      }
      const isOpening =
        event.type === 'beforetoggle'
          ? (event as Event & { newState?: string }).newState === 'open'
          : target.open
      if (!isOpening) {
        return
      }
      const state = initRef.current?.game.getState()
      if (state?.isActive && !state.isPaused && !state.isGameOver) {
        actions.pause()
      }
    }
    document.addEventListener('beforetoggle', onDialogToggle, true)
    document.addEventListener('toggle', onDialogToggle, true)
    return () => {
      document.removeEventListener('beforetoggle', onDialogToggle, true)
      document.removeEventListener('toggle', onDialogToggle, true)
    }
  }, [actions])

  const { state: sheetState, send } = useGameSheets({
    status: snapshot.status,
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
    saveSettledVersion,
    trackPendingSave,
  } = useRunRecords({
    gameId: GameID.GAME_2048,
    signedIn,
    recordsOpen: sheetState.sheet === 'records',
    result: snapshot.result,
    game: initRef.current?.game ?? null,
  })

  const { visits, best: visitBest } = useVisitHistory({
    game: initRef.current?.game ?? null,
    result: snapshot.result,
  })

  const hudBest = signedIn ? startBest : visitBest
  const decision = initRef.current?.getDecision() ?? null
  const sheet = sheetState.sheet
  const decisionActive = sheet === 'pause' && decision !== null

  useIsomorphicLayoutEffect(() => {
    if (sheet === 'start') {
      startAcceptedRef.current = false
    }
  }, [sheet])

  // On decision changes (including a win -> stuck acknowledgment while the
  // paused state itself is unchanged), keep focus on the new heading.
  useEffect(() => {
    if (decision === null) {
      return
    }
    const heading = document.querySelector<HTMLElement>(
      'dialog[data-game-sheet] .std-sheet-title'
    )
    heading?.focus({ preventScroll: true })
  }, [decision, decisionRevision])

  const resetCurrentRun = () => {
    const current = initRef.current
    if (current) {
      // Resets cancel any in-flight move animation and render the reset
      // board synchronously before the Start sheet shows.
      current.reset()
    } else {
      actions.reset()
    }
  }
  const handleStart = () => {
    if (startAcceptedRef.current) {
      return
    }
    captureBaseline()
    try {
      initRef.current?.game.setUndos(Number(undos))
      resetCurrentRun()
      actions.start()
    } catch {
      try {
        resetCurrentRun()
      } catch {
        // Best-effort only — the next attempt leads with reset.
      }
      setStartError(true)
      return
    }
    startAcceptedRef.current = true
    setStartError(false)
    send({ type: 'started' })
  }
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
  const handleRestart = () => {
    setStartError(false)
    trackPendingSave()
    initRef.current?.game.setUndos(Number(undos))
    resetCurrentRun()
    send({ type: 'playAgain' })
  }
  const finishRun = () => {
    const current = initRef.current
    if (!current) {
      return
    }
    void current.endGame().catch(error => {
      console.error('Game2048 end failed', error)
    })
  }
  const handleEndGame = () => {
    finishRun()
  }
  const handleDecisionKeepPlaying = () => {
    const current = initRef.current
    if (!current || decisionActionRef.current) {
      return
    }
    decisionActionRef.current = true
    try {
      const next = current.acknowledgeWin()
      if (next === 'stuck') {
        bumpDecision()
        return
      }
      const state = current.game.getState()
      if (
        state.isActive &&
        !state.isGameOver &&
        state.stuck &&
        !current.game.canUndo()
      ) {
        finishRun()
        bumpDecision()
        return
      }
      if (state.isActive && !state.isGameOver) {
        current.game.resume()
      }
      bumpDecision()
    } finally {
      decisionActionRef.current = false
    }
  }
  const handleDecisionUndo = () => {
    const current = initRef.current
    if (!current || decisionActionRef.current) {
      return
    }
    decisionActionRef.current = true
    try {
      current.undoFromDecision()
    } finally {
      decisionActionRef.current = false
    }
    bumpDecision()
  }
  const handleDecisionFinish = () => {
    if (decisionActionRef.current) {
      return
    }
    finishRun()
  }
  const handleUndo = () => {
    const current = initRef.current
    if (!current) {
      return
    }
    if (current.undo()) {
      current.renderer.getApp()?.canvas.focus({ preventScroll: true })
    }
  }
  const retryInit = () => {
    setInitError(false)
    setInitAttempt(attempt => attempt + 1)
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as Game2048Stats | undefined
  const maxTile = snapshot.projected.maxTile
  const nextTarget = ladder.find(value => value > maxTile) ?? null

  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'pause':
        if (decision !== null) {
          sheetTitle = decision === 'win' ? '2048 reached' : 'No moves left'
          sheetContent = (
            <DecisionBody
              decision={decision}
              score={snapshot.score}
              maxTile={maxTile}
              moveCount={snapshot.projected.moveCount}
              mergeCount={snapshot.projected.mergeCount}
              onKeepPlaying={handleDecisionKeepPlaying}
              onUndo={handleDecisionUndo}
              onFinish={handleDecisionFinish}
            />
          )
        } else {
          sheetTitle = 'Paused'
          sheetContent = (
            <PauseSheet
              onResume={handleResume}
              onRestart={handleRestart}
              onEndGame={handleEndGame}
              onHelp={() => send({ type: 'openHelp' })}
              resumeOnKeyP
            >
              <div className="std-prefs">
                <SegmentedOption<UndoBudget>
                  label="Undos per dive"
                  name="2048-undos"
                  options={UNDO_OPTIONS}
                  value={undos}
                  onChange={setUndos}
                />
                <p className="std-pref-note">Applies to the next dive.</p>
                <div className="std-pref-rows">
                  <PreferenceToggle
                    id="sound-btn"
                    label="Sound"
                    pressed={sound}
                    onChange={setSound}
                  />
                  <PreferenceToggle
                    id="motion-btn"
                    label="Reduced motion"
                    pressed={reducedMotion}
                    onChange={handleReducedMotionChange}
                  />
                </div>
              </div>
            </PauseSheet>
          )
        }
        break
      case 'results':
        sheetTitle = 'Run complete'
        sheetContent = (
          <ResultsSheet
            outcome="Run complete"
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Highest tile',
                value: resultStats?.maxTile ?? maxTile,
              },
              {
                label: 'Moves made',
                value: resultStats?.moveCount ?? snapshot.projected.moveCount,
              },
              {
                label: 'Merges',
                value: resultStats?.mergeCount ?? snapshot.projected.mergeCount,
              },
            ]}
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
        sheetTitle = '2048'
        sheetContent = (
          <StartSheet
            gameTitle="2048"
            rules={GAME2048_RULES}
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
            sections={GAME2048_HELP_SECTIONS}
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
          >
            <VisitHistory visits={visits} />
            <CommissionSection
              gameId={GameID.GAME_2048}
              signedIn={signedIn}
              recordsOpen={sheet === 'records'}
              saveSettledVersion={saveSettledVersion}
            />
          </RecordsSheet>
        )
        break
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.GAME_2048}
      title="2048"
      phase={snapshot.status}
      tools={
        <>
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
            <button
              type="button"
              id="pause-btn"
              aria-label="Pause"
              onClick={handlePause}
            >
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
        { label: 'Score', value: snapshot.score, id: 'score-display' },
        {
          label: 'Best',
          value: hudBest === null ? '—' : hudBest.toLocaleString(),
          id: 'game2048-best',
        },
        {
          label: 'Next tile',
          value: nextTarget === null ? 'Beyond the chart' : nextTarget,
          id: 'next-target',
        },
      ]}
      board={
        <>
          {['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(
            corner => (
              <span
                key={corner}
                className={`corner ${corner}`}
                aria-hidden="true"
              />
            )
          )}
          <div id="merge-feedback" className="mono" aria-hidden="true" />
        </>
      }
      boardHostRef={boardRef}
      boardId="game-2048-container"
      boardMaxPx={472}
      hint="Swipe or arrows move · U undo · P pause"
      hintLast
      dock={
        <div className="game2048-dock">
          <div className="game2048-ladder" aria-label="Highest tile milestones">
            {ladder.map(value => {
              const reached = maxTile >= value
              const isNext = value === nextTarget
              const color = `#${getTileColor(value)
                .toString(16)
                .padStart(6, '0')}`
              return (
                <span
                  key={value}
                  data-milestone={value}
                  title={String(value)}
                  aria-label={`${value}${reached ? ', reached' : ''}`}
                  style={{
                    background: reached ? color : 'transparent',
                    borderColor: reached
                      ? color
                      : isNext
                        ? '#22f5d0'
                        : '#26333d',
                  }}
                />
              )
            })}
          </div>
          <div className="game2048-row">
            <p id="board-warning" className="game2048-warning" />
            <button
              type="button"
              id="undo-btn"
              className="game2048-undo"
              title="Step back one move (U)"
              disabled={
                !snapshot.projected.canUndo || snapshot.status !== 'running'
              }
              style={{
                visibility:
                  snapshot.projected.undosLeft + snapshot.projected.undosUsed >
                  0
                    ? 'visible'
                    : 'hidden',
              }}
              onClick={handleUndo}
            >
              ↶ Undo ·{' '}
              <span id="undos-left">{snapshot.projected.undosLeft}</span>
            </button>
          </div>
          <p
            id="game-status"
            className="sr-only"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          />
        </div>
      }
    >
      <GameSheet
        open={sheet !== null}
        sheet={sheet ?? 'start'}
        title={sheetTitle}
        eyebrow={
          sheet === 'start' ? (
            <StartEyebrow best={hudBest === null ? '—' : String(hudBest)} />
          ) : undefined
        }
        mandatory={sheet === 'start' || sheet === 'results' || decisionActive}
        onDismiss={
          sheet === 'help' ||
          sheet === 'records' ||
          (sheet === 'pause' && decision === null)
            ? () => send({ type: 'back' })
            : undefined
        }
      >
        {sheetContent}
      </GameSheet>
    </StandardGameShell>
  )
}
