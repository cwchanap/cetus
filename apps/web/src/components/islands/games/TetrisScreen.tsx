import {
  useEffect,
  useLayoutEffect,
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
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import { DEFAULT_TETRIS_CONFIG } from '@cetus/games/tetris/TetrisGame'
import type { TetrisState, TetrisStats } from '@cetus/games/tetris/types'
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
import type { TetrisInitResult } from '@/lib/games/tetris/initFramework'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

// Full well-plus-trays bounding rectangle: well frame 52% + gap 2% + side
// trays 22% of the board height = 76% width / height.
const TETRIS_BOARD_ASPECT = 0.76

type WindowWithTetrisGame = Window & { tetrisGame?: TetrisInitResult }

type StartingLevel = '1' | '5' | '10'

const STARTING_LEVEL_OPTIONS: { value: StartingLevel; label: string }[] = [
  { value: '1', label: '1' },
  { value: '5', label: '5' },
  { value: '10', label: '10' },
]

interface TetrisProjected {
  lines: number
  level: number
  maxConsecutiveLineClears: number
  holdReady: boolean
  holdUsed: boolean
}

/** Stable null-session default so SSR markup matches the migrated route. */
const IDLE_TETRIS_SNAPSHOT: GameSessionSnapshot<TetrisProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: DEFAULT_TETRIS_CONFIG.duration,
  projected: {
    lines: 0,
    level: DEFAULT_TETRIS_CONFIG.startingLevel,
    maxConsecutiveLineClears: 0,
    holdReady: false,
    holdUsed: false,
  },
  result: null,
}

/** Project HUD/Results fallback fields with a stable reference. */
function createTetrisProjector() {
  let cached: TetrisProjected = IDLE_TETRIS_SNAPSHOT.projected
  return (state: BaseGameState): TetrisProjected => {
    const s = state as TetrisState
    const maxConsecutiveLineClears = s.stats.maxConsecutiveLineClears
    const holdReady = s.isActive && !s.isPaused && !s.isGameOver && !s.holdUsed
    if (
      cached.lines !== s.lines ||
      cached.level !== s.level ||
      cached.maxConsecutiveLineClears !== maxConsecutiveLineClears ||
      cached.holdReady !== holdReady ||
      cached.holdUsed !== s.holdUsed
    ) {
      cached = {
        lines: s.lines,
        level: s.level,
        maxConsecutiveLineClears,
        holdReady,
        holdUsed: s.holdUsed,
      }
    }
    return cached
  }
}

const TETRIS_RULES = [
  'Complete a row to clear it and score points',
  'The landing outline shows where a form will drop',
  'Clear four rows at once for thirty times a single line',
]

const TETRIS_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Fill a complete row and it clears. Clear four rows at once for
            thirty times a single line.
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>
            The landing outline shows where the current form will land.
          </span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Hold swaps the current form once per form placement.</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        One line pays 40 × level; four lines pay 1 200 × level. Every 10 lines
        levels up and the forms drop faster.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Swipe sideways to move · Tap or ↑ to rotate · ↓ soft drop · Swipe down
        or Space to hard drop · C holds · P pauses.
      </p>
    ),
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
      <ol id="recent-dives" className="tetris-visits">
        {visits.map((visit, index) => {
          const stats = visit.stats as Partial<TetrisStats>
          const lines = stats.lines ?? 0
          return (
            <li key={visit.runId}>
              <span>
                Dive {visits.length - index} · {lines} line
                {lines === 1 ? '' : 's'} · lv {stats.level ?? 1}
              </span>
              <span className="tetris-visit-score">
                {visit.score.toLocaleString()}
              </span>
            </li>
          )
        })}
      </ol>
    </>
  )
}

/**
 * Tetris Challenge route island on the standard game shell (HPA-1291).
 * React owns the HUD, sheets, Start level option, Hold control, Pause
 * preferences and Records history/commissions via `useGameSession` +
 * `useGameSheets` + `useRunRecords` + `useVisitHistory`; the effect imports
 * the controller and awaits its init handle from mount(host, signal). The
 * full well-plus-trays board host stays mounted across sheets; teardown
 * disposes the session and aborts the controller's per-attempt lifetime.
 */
export default function TetrisScreen({ signedIn }: { signedIn: boolean }) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<TetrisInitResult | null>(null)
  const [session, setSession] = useState<GameSession<TetrisProjected> | null>(
    null
  )
  const [initError, setInitError] = useState(false)
  const [startError, setStartError] = useState(false)
  const startAcceptedRef = useRef(false)
  const [initAttempt, setInitAttempt] = useState(0)
  const [startingLevel, setStartingLevel] = useState<StartingLevel>('1')
  const [ghost, setGhost] = useState(true)
  const [glyphs, setGlyphs] = useState(false)
  const [sound, setSound] = useState(true)
  const [reducedMotion, setReducedMotion] = useState(false)
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_TETRIS_SNAPSHOT
  )

  useEffect(() => {
    let disposed = false
    let createdSession: GameSession<TetrisProjected> | null = null
    let createdInit: TetrisInitResult | null = null
    const controller = new AbortController()

    const mount = async () => {
      const container = boardRef.current
      if (!container) {
        return
      }
      try {
        const { mount: mountController } =
          await import('@/lib/games/tetris/controller')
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
          createTetrisProjector()
        )
        ;(window as WindowWithTetrisGame).tetrisGame = result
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
      const debugHandle = (window as WindowWithTetrisGame).tetrisGame
      if (debugHandle === createdInit) {
        delete (window as WindowWithTetrisGame).tetrisGame
      }
    }
  }, [initAttempt])

  // Apply board preferences / sound once the handle exists and whenever
  // they change; state lives in the island across runs.
  useEffect(() => {
    if (!session) {
      return
    }
    initRef.current?.setPreferences(ghost, glyphs, reducedMotion)
  }, [session, ghost, glyphs, reducedMotion])

  useEffect(() => {
    if (!session) {
      return
    }
    initRef.current?.setSound(sound)
  }, [session, sound])

  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setReducedMotion(true)
    }
  }, [])

  // A foreign dialog (the modal reward) owns the top layer while visible;
  // pause a live run so input cannot resolve behind it. Native dialog toggle
  // events replace the legacy overlay MutationObserver; the session/sheet
  // reconcile keeps the run paused after the reward closes.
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
    gameId: GameID.TETRIS,
    signedIn,
    recordsOpen: sheetState.sheet === 'records',
    result: snapshot.result,
    game: initRef.current?.game ?? null,
  })

  const { visits, best: visitBest } = useVisitHistory({
    game: initRef.current?.game ?? null,
    result: snapshot.result,
  })

  // Guest HUD Best comes from visit history; signed-in HUD Best stays the
  // remote personal record (never substituted with visit history).
  const hudBest = signedIn ? startBest : visitBest

  const handleStart = () => {
    if (startAcceptedRef.current) {
      return
    }
    captureBaseline()
    try {
      initRef.current?.game.setStartingLevel(Number(startingLevel))
      actions.reset()
      actions.start()
    } catch {
      try {
        actions.reset()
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
    actions.reset()
    send({ type: 'playAgain' })
  }
  const handleEndGame = () => {
    void initRef.current?.endGame()
  }
  const handleHold = () => {
    const current = initRef.current
    if (!current) {
      return
    }
    current.game.holdPiece()
    current.renderer.getApp()?.canvas.focus()
  }
  const retryInit = () => {
    setInitError(false)
    setInitAttempt(attempt => attempt + 1)
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as TetrisStats | undefined

  const sheet = sheetState.sheet
  useIsomorphicLayoutEffect(() => {
    if (sheet === 'start') {
      startAcceptedRef.current = false
    }
  }, [sheet])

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
          >
            <div className="std-prefs">
              <div className="std-pref-rows">
                <PreferenceToggle
                  id="ghost-btn"
                  label="Landing outline"
                  pressed={ghost}
                  onChange={setGhost}
                />
                <PreferenceToggle
                  id="glyphs-btn"
                  label="Form letters"
                  pressed={glyphs}
                  onChange={setGlyphs}
                />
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
                  onChange={setReducedMotion}
                />
              </div>
            </div>
          </PauseSheet>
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
                label: 'Lines cleared',
                value: resultStats?.lines ?? snapshot.projected.lines,
              },
              {
                label: 'Level reached',
                value: resultStats?.level ?? snapshot.projected.level,
              },
              {
                label: 'Longest clear streak',
                value: `×${resultStats?.maxConsecutiveLineClears ?? snapshot.projected.maxConsecutiveLineClears}`,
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
        sheetTitle = 'Tetris Challenge'
        sheetContent = (
          <StartSheet
            gameTitle="Tetris Challenge"
            rules={TETRIS_RULES}
            option={
              <SegmentedOption<StartingLevel>
                label="Starting level"
                name="tetris-starting-level"
                options={STARTING_LEVEL_OPTIONS}
                value={startingLevel}
                onChange={setStartingLevel}
                disabled={session === null}
              />
            }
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
            sections={TETRIS_HELP_SECTIONS}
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
              gameId={GameID.TETRIS}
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
      gameId={GameID.TETRIS}
      title="Tetris Challenge"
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
        { label: 'Score', value: snapshot.score, id: 'score' },
        {
          label: 'Lines',
          value: snapshot.projected.lines,
          id: 'lines',
        },
        {
          label: 'Level',
          value: snapshot.projected.level,
          id: 'level',
        },
        {
          label: 'Best',
          value: hudBest === null ? '—' : hudBest.toLocaleString(),
          id: 'tetris-best',
        },
      ]}
      board={
        <div className="tetris-board">
          <div className="plate-frame">
            {['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(
              corner => (
                <span
                  key={corner}
                  className={`corner ${corner}`}
                  aria-hidden="true"
                />
              )
            )}
            <div id="tetris-container" aria-label="Tetris playfield" />
            <div id="clear-flash" aria-hidden="true">
              {Array.from({ length: 20 }, (_, row) => (
                <span key={row} />
              ))}
            </div>
            <div id="line-feedback" className="line-feedback" role="status" />
          </div>
          <aside className="piece-trays" aria-label="Upcoming and held forms">
            <div className="piece-tray">
              <p className="piece-tray-label">Next</p>
              <canvas
                id="next-canvas"
                width={240}
                height={300}
                aria-label="Next three forms"
              />
            </div>
            <button
              type="button"
              id="hold-btn"
              className="piece-tray"
              title="Tap to hold (C)"
              aria-label="Hold piece"
              disabled={!snapshot.projected.holdReady}
              onClick={handleHold}
            >
              <span className="piece-tray-label">
                <span>Hold</span>
                <span
                  id="hold-state"
                  className={
                    snapshot.projected.holdUsed
                      ? 'piece-tray-state'
                      : 'piece-tray-state piece-tray-ready'
                  }
                >
                  {snapshot.projected.holdUsed ? 'Used' : 'Ready'}
                </span>
              </span>
              <canvas
                id="hold-canvas"
                width={240}
                height={140}
                aria-label="Held form"
              />
            </button>
          </aside>
        </div>
      }
      boardHostRef={boardRef}
      boardId="tetris-board"
      boardAspect={TETRIS_BOARD_ASPECT}
      boardMaxPx={506}
      hint="Swipe or arrows move · Tap / ↑ rotate · ↓ soft · Space drop · C hold · P pause"
    >
      <GameSheet
        open={sheet !== null}
        sheet={sheet ?? 'start'}
        title={sheetTitle}
        eyebrow={
          sheet === 'start' ? (
            <StartEyebrow
              best={
                (signedIn ? startBest : visitBest) === null
                  ? '—'
                  : String(signedIn ? startBest : visitBest)
              }
            />
          ) : undefined
        }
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
