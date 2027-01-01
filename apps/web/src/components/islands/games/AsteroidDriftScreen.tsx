import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import {
  ASTEROID_DRIFT_RULES,
  type AsteroidDriftOutcome,
  type AsteroidDriftState,
  type AsteroidDriftStats,
} from '@cetus/games/asteroid-drift/types'
import { DirectionPad } from '@/components/games/standard/DirectionPad'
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
import { ShellTools } from '@/components/games/standard/ShellTools'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'

interface AsteroidDriftProjected {
  orbs: number
  speed: number
}

const INITIAL_TIME = ASTEROID_DRIFT_RULES.duration

/** Outcome headline for the Results sheet (legacy overlay title). */
function outcomeTitle(outcome: AsteroidDriftOutcome): string {
  if (outcome === 'survived') {
    return 'DRIFT COMPLETE'
  }
  if (outcome === 'expired' || outcome === 'playing') {
    return 'DRIFT ENDED'
  }
  return 'SHIP LOST'
}

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_ASTEROID_DRIFT_SNAPSHOT: GameSessionSnapshot<AsteroidDriftProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: { orbs: 0, speed: 0 },
    result: null,
  }

/**
 * Project the Asteroid Drift HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`.
 * Same formulas as the legacy syncHud.
 */
function createAsteroidDriftProjector() {
  let cached: AsteroidDriftProjected = IDLE_ASTEROID_DRIFT_SNAPSHOT.projected
  return (state: BaseGameState): AsteroidDriftProjected => {
    const driftState = state as AsteroidDriftState
    const speed = Math.round(
      Math.hypot(driftState.player.velocityX, driftState.player.velocityY)
    )
    if (cached.orbs !== driftState.orbsCollected || cached.speed !== speed) {
      cached = { orbs: driftState.orbsCollected, speed }
    }
    return cached
  }
}

const ASTEROID_DRIFT_RULES_LIST = [
  'Hold arrows or WASD to thrust — the ship drifts with momentum',
  'Grab energy orbs before they fade for bonus score',
  `Survive the full ${ASTEROID_DRIFT_RULES.duration} seconds to win`,
]

// Help content lifted from the legacy sidebar cards (Rules / Scoring /
// Controls). The game is nonpausable, so the Help/Records sheets warn
// that time keeps running while a run is live.
const ASTEROID_DRIFT_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Hold arrows or WASD to thrust — the ship drifts with momentum.
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Asteroids pour in from every edge as the run ramps up.</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Grab energy orbs before they fade for bonus score.</span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>
            Survive the full {ASTEROID_DRIFT_RULES.duration} seconds to win.
          </span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Survival earns {ASTEROID_DRIFT_RULES.survivalPointsPerSecond} points per
        second. Each energy orb adds {ASTEROID_DRIFT_RULES.orbPoints} points. An
        asteroid collision ends the run immediately.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>Hold Arrows or WASD to thrust · on touch, hold the on-screen D-pad.</p>
    ),
  },
]

/**
 * Asteroid Drift route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets, tools and the touch-only DirectionPad dock; the
 * shared `useBaseGameScreen` lifecycle imports the browser initializer,
 * mounts it on the shell's board host and publishes
 * `window.asteroidDriftGame`. The Pixi canvas, the arrows/WASD handlers
 * (guarded by `isGameKeyBlocked`), the polite live announcer and the
 * single rAF loop stay initializer-owned; the dock calls
 * `game.pressDirection`/`releaseDirection` directly. Teardown disposes the
 * session, runs the initializer cleanup once and clears the debug handle
 * only if it still points at this instance.
 */
export default function AsteroidDriftScreen({
  signedIn,
}: {
  signedIn: boolean
}) {
  const {
    boardRef,
    game,
    snapshot,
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
    gameId: GameID.ASTEROID_DRIFT,
    signedIn,
    idleSnapshot: IDLE_ASTEROID_DRIFT_SNAPSHOT,
    createProjector: createAsteroidDriftProjector,
    importInit: async () =>
      (await import('@/lib/games/asteroid-drift/initFramework'))
        .initAsteroidDriftGameFramework,
    windowKey: 'asteroidDriftGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as AsteroidDriftStats | undefined
  const sheet = sheetState.sheet
  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Asteroid Drift'
        sheetContent = (
          <StartSheet
            gameTitle="Asteroid Drift"
            rules={ASTEROID_DRIFT_RULES_LIST}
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
      case 'results':
        sheetTitle = resultStats
          ? outcomeTitle(resultStats.outcome)
          : 'SHIP LOST'
        sheetContent = (
          <ResultsSheet
            outcome={sheetTitle}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Survived',
                value: `${resultStats?.survivalSeconds ?? 0}s`,
              },
              {
                label: 'Orbs',
                value: resultStats?.orbsCollected ?? 0,
              },
              {
                // Same unit/format as the HUD Speed (rounded px/s).
                label: 'Top speed',
                value: resultStats?.maxSpeed ?? 0,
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
      /* c8 ignore start -- unreachable: the game is nonpausable and
         renders no Pause tool; a typed no-op keeps the switch exhaustive */
      case 'pause':
        sheetContent = null
        break
      /* c8 ignore stop */
      case 'help':
        sheetTitle = HELP_SHEET_DEFAULT_TITLE
        sheetContent = (
          <HelpSheet
            // Nonpausable: warn only while a run is live (Help also opens
            // from Start where no timer runs).
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            sections={ASTEROID_DRIFT_HELP_SECTIONS}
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
            // Nonpausable: the clock keeps going behind the sheet.
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            onBack={() => send({ type: 'back' })}
          />
        )
        break
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.ASTEROID_DRIFT}
      title="Asteroid Drift"
      phase={snapshot.status}
      tools={
        <ShellTools
          onHelp={() => send({ type: 'openHelp' })}
          onRecords={openRecords}
          running={running}
          pausable={false}
          onEndGame={handleEndGame}
          onRestart={handleRestart}
        />
      }
      hud={[
        {
          label: 'Score',
          value: snapshot.score,
          id: 'asteroid-drift-score',
        },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'asteroid-drift-time',
        },
        {
          label: 'Orbs',
          value: snapshot.projected.orbs,
          id: 'asteroid-drift-orbs',
        },
        {
          label: 'Speed',
          value: snapshot.projected.speed,
          id: 'asteroid-drift-speed',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={
        /* The frozen e2e ids stay initializer-driven: the renderer mounts
           the Pixi canvas into #asteroid-drift-canvas and the live region
           carries the drift/orb announcements. */
        <>
          <div
            id="asteroid-drift-canvas"
            className="h-full w-full overflow-hidden rounded-lg bg-black/30"
          ></div>
          <p
            id="asteroid-drift-status"
            className="sr-only"
            aria-live="polite"
          ></p>
        </>
      }
      boardHostRef={boardRef}
      boardId="asteroid-drift-container"
      hint="Arrows / WASD thrust"
      dock={
        /* Touch D-pad (hidden for fine pointers via std-dock-touch-only):
           holds call the game's press/release directly — the same direction
           constants the keyboard path maps to. */
        <DirectionPad
          onPress={direction => game?.pressDirection(direction, 'touch')}
          onRelease={direction => game?.releaseDirection(direction, 'touch')}
          layout={{ up: 'up', down: 'down', left: 'left', right: 'right' }}
          labels={{
            up: 'Thrust up',
            down: 'Thrust down',
            left: 'Thrust left',
            right: 'Thrust right',
          }}
          disabled={!(running && sheet === null)}
        />
      }
      dockClassName="std-dock-touch-only"
      boardAspect={5 / 3}
      boardMaxPx={800}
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
