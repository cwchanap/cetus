import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import { POTION_SORTER_PRESETS } from '@cetus/games/potion-sorter/levels'
import { hasLegalMove } from '@cetus/games/potion-sorter/puzzle'
import {
  POTION_TUBE_CAPACITY,
  type PotionSorterDifficulty,
  type PotionSorterState,
  type PotionSorterStats,
} from '@cetus/games/potion-sorter/types'
import { cn } from '@/lib/utils'
import { ShellTools } from '@/components/games/standard/ShellTools'
import { GameSheet } from '@/components/games/standard/GameSheet'
import {
  HELP_SHEET_DEFAULT_TITLE,
  HelpSheet,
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
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'

interface PotionSorterProjected {
  difficulty: PotionSorterDifficulty
  movesMade: number
  undosUsed: number
  /** Init parity: active run, still playable, no legal pour left. */
  deadEnded: boolean
  /** Live run has a pour in the undo history. */
  canUndo: boolean
}

// Static tube skeleton: PotionSorterRenderer updates these in place
// (visibility, layers, state attributes) and never recreates them.
const MAX_TUBES = Math.max(
  ...Object.values(POTION_SORTER_PRESETS).map(
    preset => preset.initialTubes.length
  )
)

const INITIAL_TIME = POTION_SORTER_PRESETS.medium.duration

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_POTION_SORTER_SNAPSHOT: GameSessionSnapshot<PotionSorterProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: {
      difficulty: 'medium',
      movesMade: 0,
      undosUsed: 0,
      deadEnded: false,
      canUndo: false,
    },
    result: null,
  }

/**
 * Project the Potion Sorter HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`.
 * The dead-end signal mirrors the initializer's legacy computation.
 */
function createPotionSorterProjector() {
  let cached: PotionSorterProjected = IDLE_POTION_SORTER_SNAPSHOT.projected
  return (state: BaseGameState): PotionSorterProjected => {
    const potionSorterState = state as PotionSorterState
    const deadEnded =
      potionSorterState.isActive &&
      potionSorterState.result === 'playing' &&
      !hasLegalMove(potionSorterState.tubes)
    // Successful pours push one history entry and successful undos pop one,
    // so movesMade − undosUsed is the live undo depth.
    const canUndo =
      potionSorterState.isActive &&
      !potionSorterState.isPaused &&
      !potionSorterState.isGameOver &&
      potionSorterState.result === 'playing' &&
      potionSorterState.movesMade > potionSorterState.undosUsed
    if (
      cached.difficulty !== potionSorterState.difficulty ||
      cached.movesMade !== potionSorterState.movesMade ||
      cached.undosUsed !== potionSorterState.undosUsed ||
      cached.deadEnded !== deadEnded ||
      cached.canUndo !== canUndo
    ) {
      cached = {
        difficulty: potionSorterState.difficulty,
        movesMade: potionSorterState.movesMade,
        undosUsed: potionSorterState.undosUsed,
        deadEnded,
        canUndo,
      }
    }
    return cached
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
}

// Option labels are exactly the preset names (Ruling R17); the per-preset
// clock (180/300/480s) lives in Help → Scoring.
const DIFFICULTY_OPTIONS: {
  value: PotionSorterDifficulty
  label: string
}[] = (['easy', 'medium', 'hard'] as const).map(difficulty => ({
  value: difficulty,
  label: capitalize(difficulty),
}))

const POTION_SORTER_RULES = [
  'Select a tube, then select a second tube to pour its top liquid',
  'Pour only onto an empty tube or a matching top liquid',
  'Complete every tube with four matching layers before the timer runs out',
]

const POTION_SORTER_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Select a tube, then select a second tube to pour its top liquid
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Pour only onto an empty tube or a matching top liquid</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>
            Stack four layers of one liquid into a tube to complete it
          </span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>Complete every tube before the timer runs out</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Solving banks the completion base: Easy 1,000 / Medium 2,000 / Hard
        3,000. Finish under twice the move target for 40 points per unused move,
        and each second remaining on the clock adds 5 points. Timing out scores
        zero. The clock is 180 seconds on Easy, 300 on Medium, and 480 on Hard.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Select a tube, then another, to pour · Undo reverses your last pour —
        when no legal pour remains it is highlighted, so use it to back out of a
        dead end · Pick the difficulty on the Start sheet.
      </p>
    ),
  },
]

// Mockup dock styling (Mine Grid precedent); dead-end emphasis carries the
// legacy `#undo-btn[data-dead-end='true']` presentation (2px border, bold,
// underline) driven by the same game signal.
const undoButtonClasses = (deadEnded: boolean) =>
  cn(
    'h-12 min-w-0 flex-1 select-none rounded-lg border font-medium transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60',
    'disabled:pointer-events-none disabled:opacity-50',
    deadEnded
      ? 'border-2 border-cetus-accent-2 bg-cetus-accent-2/10 font-bold underline text-cetus-accent-2'
      : 'border-cetus-hairline bg-cetus-surface text-cetus-ink-muted'
  )

/**
 * Potion Sorter route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets and Undo dock; the shared `useBaseGameScreen`
 * lifecycle imports the browser initializer, mounts it on the shell's
 * board host and publishes `window.potionSorterGame` (pausable false —
 * Help/Records never pause; time keeps running). Difficulty is the Start
 * sheet's segmented option (idle `game.newGame(difficulty)`); the dock
 * Undo button calls `game.undo()` directly and keeps the legacy
 * `data-dead-end` attribute/emphasis from the projected signal. The tube
 * listeners, the `#potion-sorter-status` announcer and the dead-end
 * board/render loop stay initializer-owned. Teardown disposes the
 * session, runs the initializer cleanup once and clears the debug handle
 * only if it still points at this instance.
 */
export default function PotionSorterScreen({
  signedIn,
}: {
  signedIn: boolean
}) {
  const {
    boardRef,
    game,
    init,
    snapshot,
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
    gameId: GameID.POTION_SORTER,
    signedIn,
    idleSnapshot: IDLE_POTION_SORTER_SNAPSHOT,
    createProjector: createPotionSorterProjector,
    importInit: async () =>
      (await import('@/lib/games/potion-sorter/initFramework'))
        .initPotionSorterGameFramework,
    windowKey: 'potionSorterGame',
  })

  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }
  // Idle-only preset swap straight through the portable handle: newGame()
  // resets through reset() → onGameReset → emitStateChange, so the
  // projector re-derives the difficulty (HUD denominators + timer fraction
  // follow) and the initializer re-renders the fresh tubes. The game
  // rejects live runs itself; the idle guard keeps an eager fireEvent-style
  // call a no-op too.
  const selectDifficulty = (difficulty: PotionSorterDifficulty) => {
    if (snapshot.status !== 'idle') {
      /* c8 ignore start -- defensive: the difficulty options are disabled
         unless idle, so a swap can only land in the one-commit
         pending-start window */
      return
      /* c8 ignore stop */
    }
    init.current?.game.newGame(difficulty)
  }

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet
  // HUD denominators and the timer fraction always derive from the
  // projected difficulty — the projector's word is the selected preset.
  const preset = POTION_SORTER_PRESETS[snapshot.projected.difficulty]
  const resultStats = snapshot.result?.stats as PotionSorterStats | undefined
  const outcomeLabel = resultStats
    ? getOutcomeLabel(resultStats.result)
    : 'Game Over'
  const dockDisabled = !(
    running &&
    sheet === null &&
    snapshot.projected.canUndo
  )

  // Dock Undo: direct game call with the legacy status parity — the
  // announcer only spoke when an undo actually happened.
  const handleUndo = () => {
    if (!game) {
      /* c8 ignore start -- defensive: the undo dock is disabled unless a
         run is live with no sheet, and a live run always has the game
         mounted */
      return
      /* c8 ignore stop */
    }
    if (game.undo()) {
      const status = document.getElementById('potion-sorter-status')
      if (status) {
        status.textContent = 'Last pour undone.'
      }
    }
  }

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Potion Sorter'
        sheetContent = (
          <StartSheet
            gameTitle="Potion Sorter"
            rules={POTION_SORTER_RULES}
            option={
              <SegmentedOption
                label="Difficulty"
                name="potion-sorter-difficulty"
                options={DIFFICULTY_OPTIONS}
                value={snapshot.projected.difficulty}
                onChange={selectDifficulty}
                disabled={game === null || snapshot.status !== 'idle'}
              />
            }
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
            sections={POTION_SORTER_HELP_SECTIONS}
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
            // Nonpausable: the clock keeps going behind the sheet — warn
            // only while a run is actually live (Records also opens from
            // Start/Results where it is not).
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
        sheetTitle = outcomeLabel
        sheetContent = (
          <ResultsSheet
            outcome={outcomeLabel}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Moves',
                value: resultStats?.movesMade ?? snapshot.projected.movesMade,
              },
              {
                label: 'Undos',
                value: resultStats?.undosUsed ?? snapshot.projected.undosUsed,
              },
              {
                label: 'Time left',
                value: formatTime(Math.ceil(snapshot.timeRemaining)),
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
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.POTION_SORTER}
      title="Potion Sorter"
      phase={snapshot.status}
      tools={
        <ShellTools
          onHelp={() => send({ type: 'openHelp' })}
          onRecords={openRecords}
          running={running}
          pausable={capabilities.pausable}
          onEndGame={handleEndGame}
          onRestart={handleRestart}
        />
      }
      hud={[
        { label: 'Score', value: snapshot.score, id: 'potion-sorter-score' },
        {
          label: 'Time',
          value: formatTime(Math.ceil(snapshot.timeRemaining)),
          id: 'potion-sorter-time',
        },
        {
          label: 'Moves',
          value: snapshot.projected.movesMade,
          id: 'potion-sorter-moves',
        },
        {
          label: 'Undos',
          value: snapshot.projected.undosUsed,
          id: 'potion-sorter-undos',
        },
      ]}
      // Active preset duration (180 / 300 / 480s) — never a fixed constant.
      timerFraction={snapshot.timeRemaining / preset.duration}
      board={
        // The frozen e2e ids the renderer resolves and the coverage spec
        // relies on; the static tube skeleton stays island markup.
        <>
          <div
            id="potion-sorter-board"
            className="potion-sorter-board"
            aria-label="Potion tubes"
          >
            {Array.from({ length: MAX_TUBES }, (_, index) => (
              <button
                type="button"
                className="potion-tube"
                data-tube-index={index}
                hidden
                key={index}
              >
                {Array.from({ length: POTION_TUBE_CAPACITY }, (_, layer) => (
                  <span
                    className="potion-layer"
                    aria-hidden="true"
                    key={layer}
                  />
                ))}
              </button>
            ))}
          </div>
          <p id="potion-sorter-status" className="sr-only" aria-live="polite" />
        </>
      }
      boardHostRef={boardRef}
      boardId="potion-sorter-container"
      hint="Click a tube, then another, to pour · Undo reverses a pour"
      dock={
        /* Always-visible Undo on both viewports: dead-end emphasis carries
           the legacy data-dead-end presentation. DirectionPad precedent:
           clicked or Tab-focused, the button must not swallow game keys —
           its own keys (Enter/Space) still activate it exactly once. */
        <button
          type="button"
          data-game-key-passthrough=""
          className={undoButtonClasses(snapshot.projected.deadEnded)}
          aria-label={
            snapshot.projected.deadEnded
              ? 'Undo last pour — dead end detected'
              : 'Undo last pour'
          }
          data-dead-end={snapshot.projected.deadEnded ? 'true' : 'false'}
          disabled={dockDisabled}
          onClick={handleUndo}
          onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== ' ') {
              return
            }
            event.preventDefault()
            if (event.repeat || dockDisabled) {
              return
            }
            handleUndo()
          }}
          onKeyUp={event => {
            if (event.key !== 'Enter' && event.key !== ' ') {
              return
            }
            // Firefox can synthesize a Space click on keyup even when
            // keydown was prevented (DirectionPad.handleKeyUp precedent) —
            // stop it or the undo fires twice.
            event.preventDefault()
          }}
        >
          Undo
        </button>
      }
      hintLast
      // R1: the wrapping tube grid exceeds the shell's ~260px degenerate
      // board floor whenever it wraps (Easy 2×, Hard up to 3× 184px rows) —
      // the square host's overflow:hidden would clip it, so the host height
      // follows the content instead.
      boardFit="auto"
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

function getOutcomeLabel(result: PotionSorterStats['result']): string {
  switch (result) {
    case 'solved':
      return 'Solved'
    case 'timeout':
      return 'Timeout'
    default:
      return 'Game Over'
  }
}
