import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import type {
  EvaderState,
  EvaderStats,
} from '@cetus/games/evader/frameworkTypes'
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
  timedRunHeadline,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import { ShellTools } from '@/components/games/standard/ShellTools'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'

/** HUD counters projected from the game state (Score/Time ride the snapshot). */
interface EvaderProjected {
  coins: number
  bombs: number
}

const INITIAL_TIME = 60

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_EVADER_SNAPSHOT: GameSessionSnapshot<EvaderProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: INITIAL_TIME,
  projected: { coins: 0, bombs: 0 },
  result: null,
}

/**
 * Project the Evader HUD fields with a stable reference for unchanged
 * values — the session adapter requires it to keep `useSyncExternalStore`
 * from notifying on every fresh `getState()` object.
 */
function createEvaderProjector() {
  let cached: EvaderProjected = IDLE_EVADER_SNAPSHOT.projected
  return (state: BaseGameState): EvaderProjected => {
    const evaderState = state as EvaderState
    if (
      cached.coins !== evaderState.coinsCollected ||
      cached.bombs !== evaderState.bombsHit
    ) {
      cached = {
        coins: evaderState.coinsCollected,
        bombs: evaderState.bombsHit,
      }
    }
    return cached
  }
}

const EVADER_RULES = [
  'Collect coins for +100 points',
  'Avoid bombs (-100 points)',
  'Survive the 60 second time limit',
]

// Help content lifted from the legacy sidebar cards (Rules / Scoring /
// Controls); Evader is pausable, so no nonpausable warning applies.
const EVADER_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Collect coins for +100 points</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Avoid bombs (-100 points)</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>60 second time limit</span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>2:1 bomb to coin ratio</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Collect Coin +100 pts · Hit Bomb -100 pts. Time your movements, watch
        patterns and stay centered.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Arrow keys or WASD move · on touch, use the on-screen D-pad · Pause from
        the toolbar.
      </p>
    ),
  },
]

/**
 * Evader route island on the standard game shell (HPA-1292). React owns
 * the HUD, sheets, tools and the touch DirectionPad dock; the shared
 * `useBaseGameScreen` lifecycle imports the browser initializer, mounts
 * it on the shell's board host and publishes `window.evaderGame`. The
 * Pixi canvas and the keyboard handlers stay initializer-owned (the
 * document keydown path is guarded by `isGameKeyBlocked`, the keyup
 * release never is). Teardown disposes the session, runs the initializer
 * cleanup once and clears the debug handle only if it still points at
 * this instance.
 */
export default function EvaderScreen({ signedIn }: { signedIn: boolean }) {
  const {
    boardRef,
    game,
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
    gameId: GameID.EVADER,
    signedIn,
    idleSnapshot: IDLE_EVADER_SNAPSHOT,
    createProjector: createEvaderProjector,
    importInit: async () =>
      (await import('@/lib/games/evader/initFramework'))
        .initEvaderGameFramework,
    windowKey: 'evaderGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }
  const handlePause = () => {
    // The reducer never pauses on its own; the Pause tool pairs the sheet
    // event with its own pause call.
    actions.pause()
    send({ type: 'pause' })
  }
  const handleResume = () => {
    send({ type: 'resume' })
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as EvaderStats | undefined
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
          />
        )
        break
      case 'results':
        sheetTitle = timedRunHeadline(snapshot.timeRemaining)
        sheetContent = (
          <ResultsSheet
            outcome={timedRunHeadline(snapshot.timeRemaining)}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Coins',
                value: resultStats?.coinsCollected ?? snapshot.projected.coins,
              },
              {
                label: 'Bombs hit',
                value: resultStats?.bombsHit ?? snapshot.projected.bombs,
              },
              {
                // Net coins = coins collected minus bombs hit — the
                // projection the Results stat carries.
                label: 'Net coins',
                value:
                  (resultStats?.coinsCollected ?? snapshot.projected.coins) -
                  (resultStats?.bombsHit ?? snapshot.projected.bombs),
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
        sheetTitle = 'Evader'
        sheetContent = (
          <StartSheet
            gameTitle="Evader"
            rules={EVADER_RULES}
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
            sections={EVADER_HELP_SECTIONS}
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
      gameId={GameID.EVADER}
      title="Evader"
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
        { label: 'Score', value: snapshot.score, id: 'evader-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'evader-time',
        },
        {
          label: 'Coins',
          value: snapshot.projected.coins,
          id: 'evader-coins',
        },
        {
          label: 'Bombs',
          value: snapshot.projected.bombs,
          id: 'evader-bombs',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={null}
      boardHostRef={boardRef}
      // The frozen container id the renderer resolves by (init derives the
      // selector from the host element's id).
      boardId="game-canvas-container"
      boardAspect={8 / 3}
      boardMaxPx={800}
      hint="Arrows / WASD move"
      // Touch D-pad (std-dock-touch-only hides it behind a fine pointer).
      // Presses hold while the pointer stays down; the layout maps the pad
      // onto the exact key strings the keyboard path uses.
      dock={
        <DirectionPad
          onPress={d => game?.pressKey(d, 'touch')}
          onRelease={d => game?.releaseKey(d, 'touch')}
          layout={{
            up: 'ArrowUp',
            down: 'ArrowDown',
            left: 'ArrowLeft',
            right: 'ArrowRight',
          }}
          disabled={!(running && sheet === null)}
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
