import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import {
  createPatternPulseConfig,
  type PatternPulseState,
  type PatternPulseStats,
} from '@cetus/games/pattern-pulse/types'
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

interface PatternPulseProjected {
  status: string
  sequenceLength: number
  mistakes: number
}

const INITIAL_TIME = 60

// Denominator for the HUD's `0/3` mistakes counter — the same config
// default the initializer plays with (no logic change).
const MISTAKE_LIMIT = createPatternPulseConfig().mistakeLimit

/** Idle/phase status text — same mapping the legacy HUD used. */
function statusText(state: PatternPulseState): string {
  if (state.outcome === 'timeout') {
    return 'TIME'
  }
  if (state.outcome === 'mistakes') {
    return 'SIGNAL LOST'
  }
  if (state.phase === 'idle') {
    return 'READY'
  }
  if (state.phase === 'watch') {
    return 'WATCH'
  }
  if (state.phase === 'input') {
    return 'REPEAT'
  }
  if (state.feedback === 'correct') {
    return 'CORRECT'
  }
  if (state.feedback === 'wrong') {
    return 'WRONG — WATCH AGAIN'
  }
  return 'READY'
}

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_PATTERN_PULSE_SNAPSHOT: GameSessionSnapshot<PatternPulseProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: {
      status: 'READY',
      sequenceLength: 3,
      mistakes: 0,
    },
    result: null,
  }

/**
 * Project the Pattern Pulse HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`.
 */
function createPatternPulseProjector() {
  let cached: PatternPulseProjected = IDLE_PATTERN_PULSE_SNAPSHOT.projected
  return (state: BaseGameState): PatternPulseProjected => {
    const patternPulseState = state as PatternPulseState
    const status = statusText(patternPulseState)
    const sequenceLength = patternPulseState.sequence.length
    const mistakes = patternPulseState.mistakes
    if (
      cached.status !== status ||
      cached.sequenceLength !== sequenceLength ||
      cached.mistakes !== mistakes
    ) {
      cached = { status, sequenceLength, mistakes }
    }
    return cached
  }
}

const PATTERN_PULSE_RULES_LIST = [
  'Watch the pads light up, then repeat the sequence',
  'Click the pads or press keys 1–4 to answer',
  'Three mistakes or running out of time ends the run',
]

// Help content lifted from the legacy sidebar cards (Rules / Scoring /
// Controls). The game is nonpausable, so the Help/Records sheets warn
// that time keeps running while a run is live.
const PATTERN_PULSE_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Watch the pads light up, then repeat the sequence.</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Click the pads or press keys 1–4 to answer.</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Each completed round adds one pad to the sequence.</span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>Three mistakes or running out of time ends the run.</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Each completed pad is worth 100 points. Answer quickly for a speed bonus
        of up to 200 points. Consecutive rounds add a +50 streak bonus each.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: <p>Click the pads — or press keys 1–4 — to repeat the pattern.</p>,
  },
]

/**
 * Pattern Pulse route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets and tools; the shared `useBaseGameScreen` lifecycle
 * imports the browser initializer, mounts it on the shell's board host and
 * publishes `window.patternPulseGame`. The 2×2 pads and the status line
 * are island markup in the board slot — the game board itself, not a dock
 * — and the renderer only toggles their data attributes. Teardown disposes
 * the session, runs the initializer cleanup (pad/keyboard listeners,
 * unload warning, renderer) once and clears the debug handle only if it
 * still points at this instance.
 */
export default function PatternPulseScreen({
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
    gameId: GameID.PATTERN_PULSE,
    signedIn,
    idleSnapshot: IDLE_PATTERN_PULSE_SNAPSHOT,
    createProjector: createPatternPulseProjector,
    importInit: async () =>
      (await import('@/lib/games/pattern-pulse/initFramework'))
        .initPatternPulseGameFramework,
    windowKey: 'patternPulseGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as PatternPulseStats | undefined
  const sheet = sheetState.sheet
  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Pattern Pulse'
        sheetContent = (
          <StartSheet
            gameTitle="Pattern Pulse"
            rules={PATTERN_PULSE_RULES_LIST}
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
        sheetTitle =
          resultStats?.outcome === 'timeout'
            ? 'TIME UP!'
            : resultStats?.outcome === 'mistakes'
              ? 'SIGNAL LOST!'
              : 'Run complete'
        sheetContent = (
          <ResultsSheet
            outcome={sheetTitle}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Rounds',
                value: resultStats?.completedRounds ?? 0,
              },
              {
                label: 'Best streak',
                value: resultStats?.maxStreak ?? 0,
              },
              {
                label: 'Longest pattern',
                value: resultStats?.longestSequence ?? 0,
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
            sections={PATTERN_PULSE_HELP_SECTIONS}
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
      gameId={GameID.PATTERN_PULSE}
      title="Pattern Pulse"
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
        { label: 'Score', value: snapshot.score, id: 'pattern-pulse-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'pattern-pulse-time',
        },
        {
          label: 'Length',
          value: snapshot.projected.sequenceLength,
          id: 'pattern-pulse-length',
        },
        {
          label: 'Mistakes',
          value: `${snapshot.projected.mistakes}/${MISTAKE_LIMIT}`,
          id: 'pattern-pulse-mistakes',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={
        /* The 2×2 pads + status line ARE the DOM game board — they fill the
           square board host; the renderer mounts into #pattern-pulse-board
           and only toggles the pads' data attributes. */
        <div className="flex h-full w-full flex-col">
          <div
            id="pattern-pulse-board"
            className="grid min-h-0 flex-1 grid-cols-2 gap-3 p-1.5"
            role="group"
            aria-label="Pattern Pulse signal pads"
          >
            <button
              type="button"
              className="pattern-pulse-pad"
              data-pattern-pad="0"
              data-game-key-passthrough=""
              aria-label="Pad 1, triangle"
            >
              <span aria-hidden="true">▲</span>
              <span>1</span>
            </button>
            <button
              type="button"
              className="pattern-pulse-pad"
              data-pattern-pad="1"
              data-game-key-passthrough=""
              aria-label="Pad 2, circle"
            >
              <span aria-hidden="true">●</span>
              <span>2</span>
            </button>
            <button
              type="button"
              className="pattern-pulse-pad"
              data-pattern-pad="2"
              data-game-key-passthrough=""
              aria-label="Pad 3, diamond"
            >
              <span aria-hidden="true">◆</span>
              <span>3</span>
            </button>
            <button
              type="button"
              className="pattern-pulse-pad"
              data-pattern-pad="3"
              data-game-key-passthrough=""
              aria-label="Pad 4, star"
            >
              <span aria-hidden="true">✦</span>
              <span>4</span>
            </button>
          </div>
          <p id="pattern-status" aria-live="polite">
            {snapshot.projected.status}
          </p>
        </div>
      }
      boardHostRef={boardRef}
      boardId="pattern-pulse-container"
      hint="Watch, then repeat — pads or keys 1–4"
      boardAspect={1}
      boardMaxPx={520}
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
