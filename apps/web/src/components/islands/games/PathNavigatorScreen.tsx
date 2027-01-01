import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import type {
  PathNavigatorState,
  PathNavigatorStats,
} from '@cetus/games/path-navigator/types'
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
  StartEyebrow,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import { ShellTools } from '@/components/games/standard/ShellTools'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'
import type { PathNavigatorDirection } from '@/lib/games/path-navigator/initFramework'

interface PathNavigatorProjected {
  level: number
  totalLevels: number
}

const INITIAL_TIME = 60

/** Hold-repeat cadence (ms) for the D-pad: ~12.5 steps/s while held. */
export const REPEAT_MS = 80

/** Stable null-session default so SSR markup matches the legacy route.
 * totalLevels 4 = the game's fixed GAME_LEVELS count (mirrors state). */
const IDLE_PATH_NAVIGATOR_SNAPSHOT: GameSessionSnapshot<PathNavigatorProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: { level: 1, totalLevels: 4 },
    result: null,
  }

/**
 * Project the Path Navigator HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()` object.
 */
function createPathNavigatorProjector() {
  let cached: PathNavigatorProjected = IDLE_PATH_NAVIGATOR_SNAPSHOT.projected
  return (state: BaseGameState): PathNavigatorProjected => {
    const navigatorState = state as PathNavigatorState
    if (
      cached.level !== navigatorState.currentLevel ||
      cached.totalLevels !== navigatorState.totalLevels
    ) {
      cached = {
        level: navigatorState.currentLevel,
        totalLevels: navigatorState.totalLevels,
      }
    }
    return cached
  }
}

const PATH_NAVIGATOR_RULES = [
  'Follow the cyan path from the start marker to the green goal',
  'Leaving the path ends the run instantly',
  'Clear all 4 levels before the 60-second timer runs out',
]

// Help content only (pure information); the note slot stays unused here.
const PATH_NAVIGATOR_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Follow the cyan path from the start marker to the green goal
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>
            Stay within the path boundaries — leaving the path ends the run
          </span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Clear all 4 levels before time runs out</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Each level pays its base points — 100, 200, 300, then 500 — plus a time
        bonus: (15 − level time) × the level's multiplier (×2, ×3, ×4, ×5),
        floored with a minimum of 0 — a level taking over 15 seconds earns no
        bonus.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Arrow keys or the on-screen D-pad move the runner · Pause from the
        toolbar.
      </p>
    ),
  },
]

/**
 * Path Navigator route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets, tools and the touch DirectionPad dock; the shared
 * `useBaseGameScreen` lifecycle imports the browser initializer, mounts it
 * on the shell's board host and publishes `window.pathNavigatorGame`. The
 * Pixi canvas and the guarded document keydown handler stay
 * initializer-owned; the D-pad holds a repeat interval per direction
 * (started on press, cleared on release/unmount/disable). Teardown disposes
 * the session, runs the initializer cleanup once and clears the debug
 * handle only if it still points at this instance.
 */
export default function PathNavigatorScreen({
  signedIn,
}: {
  signedIn: boolean
}) {
  const {
    boardRef,
    game,
    init,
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
    gameId: GameID.PATH_NAVIGATOR,
    signedIn,
    idleSnapshot: IDLE_PATH_NAVIGATOR_SNAPSHOT,
    createProjector: createPathNavigatorProjector,
    importInit: async () =>
      (await import('@/lib/games/path-navigator/initFramework'))
        .initPathNavigatorGameFramework,
    windowKey: 'pathNavigatorGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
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

  // Hold-repeat (HPA-1292): one immediate step on press, then a repeat
  // interval while the pad is held. The direction that started the hold
  // owns the interval (R14) — a release only stops it when it matches,
  // so overlapping pad presses cannot cancel each other's repeat.
  // DirectionPad releases on cancel, blur, disable and unmount; the
  // effects below clear the timer regardless so a held pad can never
  // leak an interval.
  const repeatRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const heldRef = useRef<PathNavigatorDirection | null>(null)
  const stopHold = useCallback((direction?: PathNavigatorDirection) => {
    if (direction !== undefined && heldRef.current !== direction) {
      return
    }
    if (repeatRef.current !== null) {
      clearInterval(repeatRef.current)
      repeatRef.current = null
    }
    heldRef.current = null
  }, [])
  const startHold = useCallback(
    (direction: PathNavigatorDirection) => {
      stopHold()
      heldRef.current = direction
      // Capture before the immediate step: that step itself may complete
      // the level. A later repeat then retires this hold instead of
      // steering the next level from its start point.
      const levelAtPress = init.current?.getState().currentLevel
      init.current?.movePlayer(direction)
      repeatRef.current = setInterval(() => {
        if (init.current?.getState().currentLevel !== levelAtPress) {
          stopHold()
          return
        }
        init.current?.movePlayer(direction)
      }, REPEAT_MS)
    },
    [init, stopHold]
  )

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet
  const dockDisabled = !(running && sheet === null)
  useEffect(() => {
    if (dockDisabled) {
      stopHold()
    }
  }, [dockDisabled, stopHold])
  useEffect(() => stopHold, [stopHold])

  const resultStats = snapshot.result?.stats as PathNavigatorStats | undefined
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
          />
        )
        break
      case 'results':
        sheetTitle = 'GAME OVER'
        sheetContent = (
          <ResultsSheet
            outcome="GAME OVER"
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Levels cleared',
                value: resultStats?.levelsCompleted ?? 0,
              },
              {
                label: 'Time bonus',
                value: resultStats?.timeBonusTotal ?? 0,
              },
              {
                // Session snapshot at end, formatted like the HUD Time.
                label: 'Time left',
                value: `${Math.ceil(snapshot.timeRemaining)}s`,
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
            onPlayAgain={handleRestart}
            onRecords={openRecords}
          />
        )
        break
      case 'start':
        sheetTitle = 'Path Navigator'
        sheetContent = (
          <StartSheet
            gameTitle="Path Navigator"
            rules={PATH_NAVIGATOR_RULES}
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
            sections={PATH_NAVIGATOR_HELP_SECTIONS}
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
      gameId={GameID.PATH_NAVIGATOR}
      title="Path Navigator"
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
      hud={[
        { label: 'Score', value: snapshot.score, id: 'path-navigator-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'path-navigator-time',
        },
        {
          label: 'Level',
          value: `${snapshot.projected.level}/${snapshot.projected.totalLevels}`,
          id: 'path-navigator-level',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={null}
      boardHostRef={boardRef}
      // The frozen container id the renderer resolves by (init derives the
      // selector from the host element's id).
      boardId="path-navigator-container"
      boardAspect={4 / 3}
      boardMaxPx={800}
      hint="Arrow keys move the runner"
      // Touch D-pad (std-dock-touch-only hides it behind a fine pointer).
      // Holding a direction repeats the shared 25px clamped cardinal step
      // via the initializer's movePlayer.
      dock={
        <DirectionPad
          onPress={startHold}
          onRelease={stopHold}
          layout={{ up: 'up', down: 'down', left: 'left', right: 'right' }}
          disabled={dockDisabled}
        />
      }
      dockClassName="std-dock-touch-only"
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
