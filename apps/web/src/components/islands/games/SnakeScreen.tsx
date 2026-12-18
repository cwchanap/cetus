import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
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
  StartEyebrow,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import { ShellTools } from '@/components/games/standard/ShellTools'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'

interface SnakeProjected {
  length: number
  foodsEaten: number
}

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
 * HUD, sheets and D-pad; the shared `useBaseGameScreen` lifecycle (HPA-1292)
 * imports the browser initializer, mounts it on the shell's board host ref
 * and publishes `window.snakeGame`. The board (canvas + renderer + run) is
 * never unmounted while a sheet opens. Teardown disposes the session, runs
 * the initializer cleanup (render loop, keyboard/unload listeners, Pixi
 * renderer) once and clears the debug handle only if it still points at
 * this instance.
 */
export default function SnakeScreen({ signedIn }: { signedIn: boolean }) {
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
    gameId: GameID.SNAKE,
    signedIn,
    idleSnapshot: IDLE_SNAKE_SNAPSHOT,
    createProjector: createSnakeProjector,
    importInit: async () =>
      (await import('@/lib/games/snake/initFramework')).initSnakeGameFramework,
    windowKey: 'snakeGame',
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

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as SnakeStats | undefined
  const sheet = sheetState.sheet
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
        sheetTitle = 'Snake'
        sheetContent = (
          <StartSheet
            gameTitle="Snake"
            rules={SNAKE_RULES}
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
        <ShellTools
          onHelp={() => send({ type: 'openHelp' })}
          onRecords={openRecords}
          running={running}
          pausable={capabilities.pausable}
          onPause={handlePause}
        />
      }
      hud={[
        { label: 'Score', value: snapshot.score, id: 'snake-score' },
        {
          label: 'Time',
          // P4 (pilot mockups): Snake shows seconds with a unit.
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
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
          onPress={direction => init.current?.game.changeDirection(direction)}
          layout={{ up: 'up', down: 'down', left: 'left', right: 'right' }}
          disabled={!(running && sheet === null)}
        />
      }
      dockClassName="std-dock-touch-only"
      boardMaxPx={500}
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
