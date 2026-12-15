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
import { DEFAULT_BUBBLE_SHOOTER_CONFIG } from '@cetus/games/bubble-shooter/BubbleShooterGame'
import type {
  BubbleShooterState,
  BubbleShooterStats,
} from '@cetus/games/bubble-shooter/types'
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
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useGameSheets } from '@/components/games/standard/useGameSheets'
import { useRunRecords } from '@/components/games/standard/useRunRecords'
import {
  useVisitHistory,
  type VisitEntry,
} from '@/components/games/standard/useVisitHistory'
import type { BubbleShooterInitResult } from '@/lib/games/bubble-shooter/initFramework'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

const { rowAddInterval, shooterY, bubbleRadius, gameHeight, gameWidth } =
  DEFAULT_BUBBLE_SHOOTER_CONFIG
const limitPercent = ((shooterY - bubbleRadius * 5) / gameHeight) * 100

interface BubbleProjected {
  released: number
  chain: number
}

/** Stable null-session default so SSR markup matches the migrated route. */
const IDLE_BUBBLE_SNAPSHOT: GameSessionSnapshot<BubbleProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: DEFAULT_BUBBLE_SHOOTER_CONFIG.duration,
  projected: { released: 0, chain: 0 },
  result: null,
}

/** Stable projection: same reference while Released/Chain are unchanged. */
function createBubbleProjector() {
  let cached: BubbleProjected = IDLE_BUBBLE_SNAPSHOT.projected
  return (state: BaseGameState): BubbleProjected => {
    const bubbleState = state as BubbleShooterState
    if (
      cached.released !== bubbleState.bubblesPopped ||
      cached.chain !== bubbleState.largestCombo
    ) {
      cached = {
        released: bubbleState.bubblesPopped,
        chain: bubbleState.largestCombo,
      }
    }
    return cached
  }
}

const BUBBLE_RULES = [
  'Point to aim, then click or tap the plate to fire',
  `The colony grows a row every ${rowAddInterval} shots`,
  'Clear orbs before the colony reaches the collection limit',
]

const BUBBLE_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Match three or more orbs of one pigment. Any bubbles left without a
            connection to the ceiling fall too.
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Bank a shot off the glass to reach around a cluster.</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>
            A new row arrives every {rowAddInterval} shots — keep the colony
            above the collection limit.
          </span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Each orb released adds 10 points; clearing the whole colony adds 1000.
        Your score is the total when the run ends.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Point to aim · Click or tap to fire · ← → aim · Space fires · P pauses.
      </p>
    ),
  },
]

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
      <ol id="recent-dives" className="bubble-visits">
        {visits.map((visit, index) => {
          const stats = visit.stats as Partial<BubbleShooterStats>
          return (
            <li key={visit.runId}>
              <span>
                Dive {visits.length - index} · {Math.round(stats.accuracy ?? 0)}
                % on target · ×{stats.largestCombo ?? 0}
              </span>
              <span className="bubble-visit-score">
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
 * Bubble Shooter route island on the standard game shell (HPA-1291). React
 * owns the HUD, sheets, preview dock and Records history via
 * `useGameSession` + `useGameSheets` + `useRunRecords` + `useVisitHistory`;
 * the effect imports the controller and awaits its init handle from
 * mount(host, signal). The board host (`#game-container`) stays mounted
 * across sheets; teardown disposes the session and aborts the controller's
 * per-attempt lifetime (the controller cleans the handle once, even late).
 */
export default function BubbleShooterScreen({
  signedIn,
}: {
  signedIn: boolean
}) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<BubbleShooterInitResult | null>(null)
  const [session, setSession] = useState<GameSession<BubbleProjected> | null>(
    null
  )
  const [initError, setInitError] = useState(false)
  const [startError, setStartError] = useState(false)
  const startAcceptedRef = useRef(false)
  const [initAttempt, setInitAttempt] = useState(0)
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_BUBBLE_SNAPSHOT
  )

  useEffect(() => {
    let disposed = false
    let createdSession: GameSession<BubbleProjected> | null = null
    const controller = new AbortController()

    const mount = async () => {
      const container = boardRef.current
      if (!container) {
        return
      }
      try {
        const { mount: mountController } =
          await import('@/lib/games/bubble-shooter/controller')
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
          createBubbleProjector()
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

  // A foreign dialog (the modal reward) owns the top layer while visible;
  // pause a live run so a projectile cannot resolve behind it. Native
  // dialog toggle events replace the legacy overlay MutationObserver; the
  // session/sheet reconcile keeps the run paused after the reward closes.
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
      const state = initRef.current?.getState()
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
    trackPendingSave,
  } = useRunRecords({
    gameId: GameID.BUBBLE_SHOOTER,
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
  const retryInit = () => {
    setInitError(false)
    setInitAttempt(attempt => attempt + 1)
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as BubbleShooterStats | undefined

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
                label: 'Orbs released',
                value:
                  resultStats?.bubblesPopped ?? snapshot.projected.released,
              },
              {
                label: 'Largest chain',
                value: `×${resultStats?.largestCombo ?? snapshot.projected.chain}`,
              },
              {
                label: 'Accuracy',
                value: `${Math.round(resultStats?.accuracy ?? 0)}%`,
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
        sheetTitle = 'Bubble Shooter'
        sheetContent = (
          <StartSheet
            gameTitle="Bubble Shooter"
            rules={BUBBLE_RULES}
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
            sections={BUBBLE_HELP_SECTIONS}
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
          </RecordsSheet>
        )
        break
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.BUBBLE_SHOOTER}
      title="Bubble Shooter"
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
          label: 'Released',
          value: snapshot.projected.released,
          id: 'bubbles-popped',
        },
        {
          label: 'Chain',
          value: `×${snapshot.projected.chain}`,
          id: 'largest-combo',
        },
        {
          label: 'Best',
          value: hudBest === null ? '—' : hudBest.toLocaleString(),
          id: 'bubble-best',
        },
      ]}
      board={
        <>
          <span className="corner top-left" aria-hidden="true" />
          <span className="corner top-right" aria-hidden="true" />
          <span className="corner bottom-left" aria-hidden="true" />
          <span className="corner bottom-right" aria-hidden="true" />
          <div
            className="collection-limit"
            style={{ top: `${limitPercent}%` }}
            aria-hidden="true"
          >
            <span>Collection limit</span>
          </div>
        </>
      }
      boardHostRef={boardRef}
      boardId="game-container"
      boardAspect={gameWidth / gameHeight}
      boardMaxPx={460}
      hint="Point to aim · Click or tap to fire · P to pause"
      hintLast
      dock={
        <div className="bubble-tray">
          <canvas
            id="current-bubble"
            width={64}
            height={64}
            role="img"
            aria-label="Bubble in hand"
          />
          <canvas
            id="next-bubble"
            width={48}
            height={48}
            role="img"
            aria-label="Next bubble"
          />
          <span className="bubble-tray-label">In hand · Next</span>
          {running ? (
            <button
              type="button"
              id="end-btn"
              className="tray-action"
              onClick={handleEndGame}
            >
              End dive
            </button>
          ) : undefined}
        </div>
      }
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
        {sheetContent}
      </GameSheet>
    </StandardGameShell>
  )
}
