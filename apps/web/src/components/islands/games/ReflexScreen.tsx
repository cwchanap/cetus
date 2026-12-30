import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import type {
  ReflexState,
  ReflexStats,
} from '@cetus/games/reflex/frameworkTypes'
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
interface ReflexProjected {
  coins: number
  bombs: number
  accuracy: number
}

const INITIAL_TIME = 60

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_REFLEX_SNAPSHOT: GameSessionSnapshot<ReflexProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: INITIAL_TIME,
  projected: { coins: 0, bombs: 0, accuracy: 0 },
  result: null,
}

/**
 * Project the Reflex HUD fields with a stable reference for unchanged
 * values — the session adapter requires it to keep `useSyncExternalStore`
 * from notifying on every fresh `getState()` object. ReflexGame emits
 * `state-change` on every click, so the HUD updates live (same accuracy
 * formula the legacy panel used).
 */
function createReflexProjector() {
  let cached: ReflexProjected = IDLE_REFLEX_SNAPSHOT.projected
  return (state: BaseGameState): ReflexProjected => {
    const reflexState = state as ReflexState
    const accuracy =
      reflexState.totalClicks > 0
        ? Math.round(
            (reflexState.correctClicks / reflexState.totalClicks) * 100
          )
        : 0
    if (
      cached.coins !== reflexState.coinsCollected ||
      cached.bombs !== reflexState.bombsHit ||
      cached.accuracy !== accuracy
    ) {
      cached = {
        coins: reflexState.coinsCollected,
        bombs: reflexState.bombsHit,
        accuracy,
      }
    }
    return cached
  }
}

const REFLEX_RULES = [
  'Click gold coins to earn +10 points',
  'Avoid red bombs (-15 points) — missed coins cost -5',
  'Objects appear for 2 seconds in a 2:1 coin to bomb ratio',
]

// Help content lifted from the legacy sidebar cards (Rules / Scoring /
// Controls); Reflex is pausable, so no nonpausable warning applies.
const REFLEX_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Click gold coins to earn +10 points</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Avoid red bombs (-15 points)</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Missed coins cost -5 points</span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>Objects appear for 2 seconds</span>
        </li>
        <li>
          <span className="std-rule-no">05</span>
          <span>2:1 coin to bomb ratio</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Collect Coin +10 pts · Hit Bomb -15 pts · Miss Coin -5 pts. Focus on
        accuracy over speed, watch for bomb patterns and react quickly to
        maximize score.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>Click objects with the mouse · 12×12 grid · Pause from the toolbar.</p>
    ),
  },
]

/**
 * Reflex route island on the standard game shell (HPA-1292). React owns
 * the HUD, sheets and tools; the shared `useBaseGameScreen` lifecycle
 * imports the browser initializer, mounts it on the shell's board host
 * and publishes `window.reflexGame`. The Pixi canvas, its pointer
 * handler and the single rAF render loop stay initializer-owned. Teardown
 * disposes the session, runs the initializer cleanup once and clears the
 * debug handle only if it still points at this instance.
 */
export default function ReflexScreen({ signedIn }: { signedIn: boolean }) {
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
    gameId: GameID.REFLEX,
    signedIn,
    idleSnapshot: IDLE_REFLEX_SNAPSHOT,
    createProjector: createReflexProjector,
    importInit: async () =>
      (await import('@/lib/games/reflex/initFramework'))
        .initReflexGameFramework,
    windowKey: 'reflexGame',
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
  const resultStats = snapshot.result?.stats as ReflexStats | undefined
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
                // stats.accuracy (Task 1.5 contract), not the live
                // coins/totalClicks ratio.
                label: 'Accuracy',
                value: resultStats
                  ? `${Math.round(resultStats.accuracy)}%`
                  : `${snapshot.projected.accuracy}%`,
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
        sheetTitle = 'Reflex Coin Collection'
        sheetContent = (
          <StartSheet
            gameTitle="Reflex Coin Collection"
            rules={REFLEX_RULES}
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
            sections={REFLEX_HELP_SECTIONS}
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
      gameId={GameID.REFLEX}
      title="Reflex Coin Collection"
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
        { label: 'Score', value: snapshot.score, id: 'reflex-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'reflex-time',
        },
        {
          label: 'Coins',
          value: snapshot.projected.coins,
          id: 'reflex-coins',
        },
        {
          label: 'Accuracy',
          value: `${snapshot.projected.accuracy}%`,
          id: 'reflex-accuracy',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={null}
      boardHostRef={boardRef}
      // The frozen container id the renderer resolves by (init derives the
      // selector from the host element's id).
      boardId="game-canvas-container"
      boardAspect={1}
      boardMaxPx={520}
      hint="Click coins · avoid the bombs"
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
