import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import { formatTime } from '@cetus/games/memory-matrix/utils'
import type {
  MemoryMatrixState,
  MemoryMatrixStats,
} from '@cetus/games/memory-matrix/frameworkTypes'
import { ShellTools } from '@/components/games/standard/ShellTools'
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
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'

interface MemoryMatrixProjected {
  matchedPairs: number
  totalPairs: number
  accuracy: number
  matchesFound: number
  totalAttempts: number
}

const INITIAL_TIME = 60

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_MEMORY_MATRIX_SNAPSHOT: GameSessionSnapshot<MemoryMatrixProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: {
      matchedPairs: 0,
      totalPairs: 24,
      accuracy: 0,
      matchesFound: 0,
      totalAttempts: 0,
    },
    result: null,
  }

/**
 * Project the Memory Matrix HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`.
 */
function createMemoryMatrixProjector() {
  let cached: MemoryMatrixProjected = IDLE_MEMORY_MATRIX_SNAPSHOT.projected
  return (state: BaseGameState): MemoryMatrixProjected => {
    const memoryMatrixState = state as MemoryMatrixState
    if (
      cached.matchedPairs !== memoryMatrixState.matchedPairs ||
      cached.totalPairs !== memoryMatrixState.totalPairs ||
      cached.accuracy !== memoryMatrixState.accuracy ||
      cached.matchesFound !== memoryMatrixState.matchesFound ||
      cached.totalAttempts !== memoryMatrixState.totalAttempts
    ) {
      cached = {
        matchedPairs: memoryMatrixState.matchedPairs,
        totalPairs: memoryMatrixState.totalPairs,
        accuracy: memoryMatrixState.accuracy,
        matchesFound: memoryMatrixState.matchesFound,
        totalAttempts: memoryMatrixState.totalAttempts,
      }
    }
    return cached
  }
}

const MEMORY_MATRIX_RULES_TEXT = [
  'Click cards to flip them and find matching shape pairs',
  'Match all 24 pairs before the 60-second timer runs out',
  'Clear the whole grid to win — only the win pays the time bonus',
]

const MEMORY_MATRIX_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Click on cards to flip them over</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>
            Find matching pairs of shapes — matched pairs stay revealed
          </span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Match all pairs before time runs out</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Per match: +100 points. Win bonus: +5 per second left. The grid holds 24
        pairs — the maximum score is 2,700 points.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Click or tap a card to flip it · Tab to a card and press Enter or Space
        to flip it · the matrix is nonpausable — the 60-second timer keeps
        running.
      </p>
    ),
  },
]

/**
 * Memory Matrix route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets and tools; the shared `useBaseGameScreen` lifecycle
 * imports the browser initializer, mounts it on the shell's 4/3 board host
 * and publishes `window.memoryMatrixGame`. The card grid sizes fluidly
 * inside the host (the legacy fixed 640×480 style is gone), and its card
 * elements own focus while a sheet is open (modal focus containment), so no
 * extra key guard is needed. The game is nonpausable — Help/Records never
 * pause, time keeps running — and the legacy End Game control survives as
 * the "End run" title-row tool (Quick Math precedent). Teardown disposes
 * the session, runs the initializer cleanup (card listeners, unload
 * warning, renderer) once and clears the debug handle only if it still
 * points at this instance.
 */
export default function MemoryMatrixScreen({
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
    gameId: GameID.MEMORY_MATRIX,
    signedIn,
    idleSnapshot: IDLE_MEMORY_MATRIX_SNAPSHOT,
    createProjector: createMemoryMatrixProjector,
    importInit: async () =>
      (await import('@/lib/games/memory-matrix/initFramework'))
        .initMemoryMatrixGameFramework,
    windowKey: 'memoryMatrixGame',
  })

  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet
  const resultStats = snapshot.result?.stats as MemoryMatrixStats | undefined
  const resultsStats = {
    pairsFound: `${resultStats?.matchesFound ?? snapshot.projected.matchedPairs}/${snapshot.projected.totalPairs}`,
    accuracy: `${Math.round(resultStats?.accuracy ?? snapshot.projected.accuracy)}%`,
    attempts: resultStats?.totalAttempts ?? snapshot.projected.totalAttempts,
  }

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Memory Matrix'
        sheetContent = (
          <StartSheet
            gameTitle="Memory Matrix"
            rules={MEMORY_MATRIX_RULES_TEXT}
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
            // Nonpausable: warn only while a run is live (Help also opens
            // from Start where no timer runs), matching RecordsSheet.
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            sections={MEMORY_MATRIX_HELP_SECTIONS}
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
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            onBack={() => send({ type: 'back' })}
          />
        )
        break
      case 'results':
        // M2: a manual end with time remaining is a neutral completion —
        // only a natural expiry says the timer ran out.
        sheetTitle = resultStats
          ? resultStats.gameWon
            ? 'Victory'
            : snapshot.timeRemaining > 0
              ? 'Run complete'
              : "Time's up"
          : 'Run complete'
        sheetContent = (
          <ResultsSheet
            outcome={
              resultStats?.gameWon
                ? 'Victory'
                : snapshot.timeRemaining > 0
                  ? 'Run complete'
                  : 'Time up'
            }
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              { label: 'Pairs found', value: resultsStats.pairsFound },
              { label: 'Accuracy', value: resultsStats.accuracy },
              { label: 'Attempts', value: resultsStats.attempts },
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
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.MEMORY_MATRIX}
      title="Memory Matrix"
      phase={snapshot.status}
      tools={
        <>
          <ShellTools
            onHelp={() => send({ type: 'openHelp' })}
            onRecords={openRecords}
            running={running}
            pausable={false}
          />
          {/* End run ONLY while a run is live: preserves the legacy End
              Game manual stop (the shell's one intentional exception). No
              Pause tool and no dock — the game is nonpausable. */}
          {running && (
            <button type="button" aria-label="End run" onClick={handleEndGame}>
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
        { label: 'Score', value: snapshot.score, id: 'memory-matrix-score' },
        {
          label: 'Time',
          value: formatTime(Math.ceil(snapshot.timeRemaining)),
          id: 'memory-matrix-time',
        },
        {
          label: 'Pairs',
          value: `${snapshot.projected.matchedPairs}/${snapshot.projected.totalPairs}`,
          id: 'memory-matrix-pairs',
        },
        {
          label: 'Accuracy',
          value: `${snapshot.projected.accuracy}%`,
          id: 'memory-matrix-accuracy',
        },
      ]}
      // Authored 60s run — never a fixed constant.
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={
        /* The frozen e2e id stays initializer-driven: the renderer mounts
           the 6×8 card grid into #memory-board. Fluid h-full/w-full sizing
           replaces the fixed 640×480 style so the grid scales inside the
           4/3 host instead of overflowing 390px phones. */
        <div
          id="memory-board"
          className="grid h-full w-full grid-cols-8 grid-rows-6 gap-2 rounded-lg border-2 border-cetus-hairline bg-black/50 p-2"
        />
      }
      boardHostRef={boardRef}
      boardId="memory-matrix-container"
      boardAspect={4 / 3}
      boardMaxPx={640}
      hint="Click or tap cards to flip"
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
