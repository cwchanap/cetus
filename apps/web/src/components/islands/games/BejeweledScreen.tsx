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
import type { BejeweledGame } from '@cetus/games/bejeweled/game'
import {
  DEFAULT_BEJEWELED_CONFIG,
  type BejeweledState,
  type BejeweledStats,
} from '@cetus/games/bejeweled/types'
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
import type { BejeweledInitResult } from '@/lib/games/bejeweled/init'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

const DURATION = DEFAULT_BEJEWELED_CONFIG.duration

interface BejeweledProjected {
  movesMade: number
  maxCombo: number
  totalMatches: number
  hintAvailable: boolean
}

/** Stable null-session default so SSR markup matches the migrated route. */
const IDLE_BEJEWELED_SNAPSHOT: GameSessionSnapshot<BejeweledProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: DURATION,
  projected: {
    movesMade: 0,
    maxCombo: 0,
    totalMatches: 0,
    hintAvailable: false,
  },
  result: null,
}

/**
 * Project the Bejeweled HUD fields with a stable reference. Best chain
 * reads the game's historic maxCombo (never the current combo) and Hint
 * availability reflects live state only.
 */
function createBejeweledProjector(game: BejeweledGame) {
  let cached: BejeweledProjected = IDLE_BEJEWELED_SNAPSHOT.projected
  return (state: BaseGameState): BejeweledProjected => {
    const bejeweledState = state as BejeweledState
    const stats = game.getGameStats()
    const hintAvailable =
      bejeweledState.isActive &&
      !bejeweledState.isPaused &&
      !bejeweledState.isAnimating
    if (
      cached.movesMade !== bejeweledState.movesMade ||
      cached.maxCombo !== stats.maxCombo ||
      cached.totalMatches !== stats.totalMatches ||
      cached.hintAvailable !== hintAvailable
    ) {
      cached = {
        movesMade: bejeweledState.movesMade,
        maxCombo: stats.maxCombo,
        totalMatches: stats.totalMatches,
        hintAvailable,
      }
    }
    return cached
  }
}

const BEJEWELED_RULES = [
  'Swap adjacent gems to line up three or more',
  'Chains multiply — each link raises the score',
  `Clear as many matches as you can in ${DURATION} seconds`,
]

const BEJEWELED_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            A swap holds only if it makes a line of three or more gems.
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Each chain link raises the multiplier for that cascade.</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Hint marks one legal swap on the board.</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Clearing gems scores points per gem, multiplied by the chain link. Your
        score is the total when the {DURATION}-second dive ends.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Tap to select · Drag to swap · Arrows move · Enter select · H hint · P
        pauses.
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
      <ol id="recent-dives" className="bejeweled-visits">
        {visits.map((visit, index) => {
          const stats = visit.stats as Partial<BejeweledStats>
          const moves = stats.movesMade ?? 0
          return (
            <li key={visit.runId}>
              <span>
                Dive {visits.length - index} · {moves} move
                {moves === 1 ? '' : 's'} · ×{stats.maxCombo ?? 0}
              </span>
              <span className="bejeweled-visit-score">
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
 * Bejeweled route island on the standard game shell (HPA-1291). React owns
 * the HUD, sheets, dock Hint row, Pause preferences and Records history /
 * commissions via `useGameSession` + `useGameSheets` + `useRunRecords` +
 * `useVisitHistory`; the effect imports the controller and awaits its init
 * handle from mount(host, signal). The board host
 * (`#bejeweled-container`) stays mounted across sheets; teardown disposes
 * the session and aborts the controller's per-attempt lifetime.
 */
export default function BejeweledScreen({ signedIn }: { signedIn: boolean }) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<BejeweledInitResult | null>(null)
  const [session, setSession] =
    useState<GameSession<BejeweledProjected> | null>(null)
  const [initError, setInitError] = useState(false)
  const [startError, setStartError] = useState(false)
  const startAcceptedRef = useRef(false)
  const [initAttempt, setInitAttempt] = useState(0)
  const [pace, setPace] = useState<'swift' | 'measured'>('swift')
  const [glyphs, setGlyphs] = useState(false)
  const [sound, setSound] = useState(true)
  const [reducedMotion, setReducedMotion] = useState(false)
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_BEJEWELED_SNAPSHOT
  )

  useEffect(() => {
    let disposed = false
    let createdSession: GameSession<BejeweledProjected> | null = null
    const controller = new AbortController()

    const mount = async () => {
      const container = boardRef.current
      if (!container) {
        return
      }
      try {
        const { mount: mountController } =
          await import('@/lib/games/bejeweled/controller')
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
        initRef.current = result
        createdSession = createBaseGameSession(
          result.game,
          createBejeweledProjector(result.game)
        )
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
    }
  }, [initAttempt])

  // Apply the selected board preferences / sound once the handle exists
  // and whenever they change; state lives in the island across runs.
  useEffect(() => {
    if (!session) {
      return
    }
    initRef.current?.setPreferences(pace, glyphs, reducedMotion)
  }, [session, pace, glyphs, reducedMotion])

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
  // pause a live run so moves cannot resolve behind it. Native dialog toggle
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
    gameId: GameID.BEJEWELED,
    signedIn,
    recordsOpen: sheetState.sheet === 'records',
    result: snapshot.result,
    game: initRef.current?.game ?? null,
  })

  const { visits, best: visitBest } = useVisitHistory({
    game: initRef.current?.game ?? null,
    result: snapshot.result,
  })

  // Start's personal-best line: signed-in uses the remote record only;
  // guests use the visit history (unknown stays an em dash).
  const startBestDisplay = signedIn ? startBest : visitBest

  const handleStart = () => {
    if (startAcceptedRef.current) {
      return
    }
    captureBaseline()
    try {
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
    initRef.current?.renderer.cancelAnimations()
    actions.reset()
    send({ type: 'playAgain' })
  }
  const handleEndGame = () => {
    void initRef.current?.endGame()
  }
  const retryInit = () => {
    setInitError(false)
    setInitAttempt(attempt => attempt + 1)
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as BejeweledStats | undefined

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
              <SegmentedOption<'swift' | 'measured'>
                label="Pace"
                name="bejeweled-pace"
                options={[
                  { value: 'swift', label: 'Swift' },
                  { value: 'measured', label: 'Measured' },
                ]}
                value={pace}
                onChange={setPace}
              />
              <p className="std-pref-note">
                Swift keeps swaps and cascades brief. Both paces give you sixty
                seconds.
              </p>
              <div className="std-pref-rows">
                <PreferenceToggle
                  id="glyphs-btn"
                  label="Pigment glyphs"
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
                label: 'Moves made',
                value: resultStats?.movesMade ?? snapshot.projected.movesMade,
              },
              {
                label: 'Best chain',
                value: `×${resultStats?.maxCombo ?? snapshot.projected.maxCombo}`,
              },
              {
                label: 'Matches cleared',
                value:
                  resultStats?.totalMatches ?? snapshot.projected.totalMatches,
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
        sheetTitle = 'Bejeweled'
        sheetContent = (
          <StartSheet
            gameTitle="Bejeweled"
            rules={BEJEWELED_RULES}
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
            sections={BEJEWELED_HELP_SECTIONS}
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
              gameId={GameID.BEJEWELED}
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
      gameId={GameID.BEJEWELED}
      title="Bejeweled"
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
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'time-remaining',
        },
        {
          label: 'Moves',
          value: snapshot.projected.movesMade,
          id: 'moves',
        },
        {
          label: 'Best chain',
          value: `×${snapshot.projected.maxCombo}`,
          id: 'max-combo',
        },
      ]}
      timerFraction={snapshot.timeRemaining / DURATION}
      board={
        <>
          <span className="corner top-left" aria-hidden="true" />
          <span className="corner top-right" aria-hidden="true" />
          <span className="corner bottom-left" aria-hidden="true" />
          <span className="corner bottom-right" aria-hidden="true" />
        </>
      }
      boardHostRef={boardRef}
      boardId="bejeweled-container"
      boardMaxPx={472}
      hint="Tap or drag gems · Arrows + Enter · H hint · P pause"
      hintLast
      dock={
        <div className="bejeweled-dock">
          <p className="bejeweled-notice" id="board-notice" role="status">
            Drag a gem onto its neighbour
          </p>
          <button
            type="button"
            id="hint-btn"
            className="bejeweled-action"
            title="Show a legal swap (H)"
            disabled={!snapshot.projected.hintAvailable}
            onClick={() => initRef.current?.hint()}
          >
            ✦ Hint
          </button>
        </div>
      }
    >
      <GameSheet
        open={sheet !== null}
        sheet={sheet ?? 'start'}
        title={sheetTitle}
        eyebrow={
          sheet === 'start' ? (
            <StartEyebrow
              best={startBestDisplay === null ? '—' : String(startBestDisplay)}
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
