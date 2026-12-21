import {
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import { DEFAULT_SUDOKU_CONFIG } from '@cetus/games/sudoku/SudokuGame'
import type {
  SudokuState,
  SudokuStats,
} from '@cetus/games/sudoku/frameworkTypes'
import { cn } from '@/lib/utils'
import { ShellTools } from '@/components/games/standard/ShellTools'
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
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'

interface SudokuProjected {
  difficulty: 'easy' | 'medium' | 'hard'
  /** Whole seconds elapsed — the game's own paused-aware clock. */
  elapsedSeconds: number
  filledCells: number
}

/** The one game accessor the projector consumes (SudokuGame exposes it). */
type ElapsedSource = { getElapsedTime(): number }

// Sudoku has no countdown: the timer counts up toward an effectively
// infinite duration, so the elapsed clock reads the game's own
// getElapsedTime() accessor (see the projector below).
const INITIAL_TIME = DEFAULT_SUDOKU_CONFIG.duration

/** Start-sheet option labels carry the clue count (HPA-1292 spec table). */
const CLUE_COUNTS = { easy: 40, medium: 30, hard: 20 } as const

const DIFFICULTY_OPTIONS: {
  value: SudokuProjected['difficulty']
  label: string
}[] = (['easy', 'medium', 'hard'] as const).map(difficulty => ({
  value: difficulty,
  label: `${capitalize(difficulty)} · ${CLUE_COUNTS[difficulty]}`,
}))

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_SUDOKU_SNAPSHOT: GameSessionSnapshot<SudokuProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: INITIAL_TIME,
  projected: { difficulty: 'medium', elapsedSeconds: 0, filledCells: 0 },
  result: null,
}

/**
 * Project the Sudoku HUD fields with a stable reference for unchanged
 * values — the session adapter requires it to keep `useSyncExternalStore`
 * from notifying on every fresh `getState()`. The elapsed clock reads the
 * game's own paused-aware `getElapsedTime()` (the timer floors against its
 * frozen `pausedTime` while paused and against the final snapshot after
 * end) — never the screen's `Date.now()` — so a pause between ticks shows
 * the true whole seconds. The session refreshes on the timer's
 * `time-update` plus the pause/resume/end events, so each of those moments
 * re-projects. Before the mount effect links the game, the state-derived
 * whole seconds serve (0 while idle).
 */
function createSudokuProjector(getGame: () => ElapsedSource | null) {
  let cached: SudokuProjected = IDLE_SUDOKU_SNAPSHOT.projected
  return (state: BaseGameState): SudokuProjected => {
    const sudokuState = state as SudokuState
    const elapsedSeconds =
      getGame()?.getElapsedTime() ??
      Math.max(0, INITIAL_TIME - sudokuState.timeRemaining)
    const filledCells = sudokuState.grid.cells
      .flat()
      .filter(cell => cell.value !== null).length
    if (
      cached.difficulty !== sudokuState.difficulty ||
      cached.elapsedSeconds !== elapsedSeconds ||
      cached.filledCells !== filledCells
    ) {
      cached = {
        difficulty: sudokuState.difficulty,
        elapsedSeconds,
        filledCells,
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

// Real scoring rule (computeAbsoluteScore): each fully completed row counts
// squared, plus the difficulty bonus that lands with the first placement.
const SUDOKU_RULES = [
  'Fill the grid so each row, column, and 3×3 box contains digits 1-9',
  'Click an empty cell to select it, then place a digit 1-9',
  'Use Backspace/Delete to clear a cell and P to pause',
]

const SUDOKU_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Click on any empty cell to select it, then type or tap a digit 1-9
            to fill it
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Each row, column, and 3×3 box must contain all digits 1-9</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Use Delete/Backspace to clear cells</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Your score updates live from the board: every fully completed row counts
        squared — rows completed × rows completed × 10 — plus the difficulty
        bonus, Easy 150, Medium 250, Hard 500. Rows with conflicting digits
        count as incomplete.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Click a cell to select it · Arrow keys move the selection · 1-9 place a
        digit · Backspace or Delete clears · P pauses · on touch, use the 1-9
        and Clear pad under the board.
      </p>
    ),
  },
]

// Mockup dock styling (Mine Grid precedent): compact squares that fit 390px.
const padButtonClasses = () =>
  cn(
    'h-12 min-w-0 select-none rounded-lg border font-bold transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60',
    'disabled:pointer-events-none disabled:opacity-50',
    'border-cetus-hairline bg-cetus-surface text-cetus-ink'
  )

interface PadButtonProps {
  label: string
  disabled: boolean
  onPress: () => void
  children: ReactNode
}

/**
 * One number-pad dock button (DirectionPad key contract): Space/Enter
 * activate exactly once on keydown (never on repeat), the keyup default is
 * always prevented (Firefox synthesizes a click otherwise), and the
 * passthrough marker keeps a clicked/focused pad button from swallowing
 * the game's own keys.
 */
function PadButton({ label, disabled, onPress, children }: PadButtonProps) {
  return (
    <button
      type="button"
      data-game-key-passthrough=""
      aria-label={label}
      disabled={disabled}
      className={padButtonClasses()}
      onClick={onPress}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') {
          return
        }
        event.preventDefault()
        if (disabled || event.repeat) {
          return
        }
        onPress()
      }}
      onKeyUp={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'Enter' && event.key !== ' ') {
          return
        }
        event.preventDefault()
      }}
    >
      {children}
    </button>
  )
}

/**
 * Sudoku route island on the standard game shell (HPA-1292). React owns
 * the HUD, sheets and the touch-only 1-9 + Clear dock; the shared
 * `useBaseGameScreen` lifecycle imports the browser initializer, mounts it
 * on the shell's square board host and publishes `window.sudokuGame`
 * (pausable true — P and the Pause tool reconcile through the sheet
 * reducer). Difficulty is the Start sheet's segmented option (idle
 * `game.newGame(difficulty)`); the dock calls `game.placeNumber` /
 * `game.clearSelectedCell` directly. Teardown disposes the session, runs
 * the initializer cleanup (cell/keyboard/unload listeners, renderer) once
 * and clears the debug handle only if it still points at this instance.
 */
export default function SudokuScreen({ signedIn }: { signedIn: boolean }) {
  // Live-clock source for the projector — kept pointed at the mounted game
  // below (null until the mount effect resolves; the fallback path serves
  // those first projections).
  const gameRef = useRef<ElapsedSource | null>(null)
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
    gameId: GameID.SUDOKU,
    signedIn,
    idleSnapshot: IDLE_SUDOKU_SNAPSHOT,
    createProjector: useCallback(
      () => createSudokuProjector(() => gameRef.current),
      []
    ),
    importInit: async () =>
      (await import('@/lib/games/sudoku/initFramework'))
        .initSudokuGameFramework,
    windowKey: 'sudokuGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }
  // After every render (the hook sets its init ref before committing the
  // session), re-point the projector's clock at the mounted game.
  useEffect(() => {
    gameRef.current = init.current?.game ?? null
  })
  const handlePause = () => {
    // The reducer never pauses on its own; the Pause tool pairs the sheet
    // event with its own pause call. Keyboard P reconciles instead.
    actions.pause()
    send({ type: 'pause' })
  }
  const handleResume = () => {
    send({ type: 'resume' })
  }
  // Idle-only preset swap through the portable handle: newGame() resets
  // through reset() → onGameReset → emitStateChange, so the projector
  // re-derives the difficulty (the checked segment follows) and the
  // initializer re-renders the fresh idle board. The game rejects live
  // runs; the idle guard keeps an eager fireEvent-style call a no-op too.
  const selectDifficulty = (difficulty: SudokuProjected['difficulty']) => {
    if (snapshot.status !== 'idle') {
      /* c8 ignore start -- defensive: the difficulty options are disabled
         unless idle, so a swap can only land in the one-commit
         pending-start window (the game also rejects live runs itself) */
      return
      /* c8 ignore stop */
    }
    init.current?.game.newGame(difficulty)
  }

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet
  const resultStats = snapshot.result?.stats as SudokuStats | undefined
  const outcomeLabel = resultStats?.isComplete ? 'Puzzle solved!' : 'Game Over'
  const dockDisabled = !(running && sheet === null)

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Sudoku'
        sheetContent = (
          <StartSheet
            gameTitle="Sudoku"
            rules={SUDOKU_RULES}
            option={
              <SegmentedOption
                label="Difficulty"
                name="sudoku-difficulty"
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
        sheetTitle = outcomeLabel
        sheetContent = (
          <ResultsSheet
            outcome={outcomeLabel}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                // Solved runs show the elapsed clock at completion; an
                // unfinished run never claims a solve time.
                label: 'Solved in',
                value: resultStats
                  ? resultStats.isComplete
                    ? formatTime(resultStats.timeElapsed)
                    : 'Unsolved'
                  : '—',
              },
              {
                label: 'Difficulty',
                value: capitalize(
                  resultStats?.difficulty ?? snapshot.projected.difficulty
                ),
              },
              {
                label: 'Score',
                value: snapshot.result?.score ?? snapshot.score,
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
      case 'help':
        sheetTitle = HELP_SHEET_DEFAULT_TITLE
        sheetContent = (
          <HelpSheet
            sections={SUDOKU_HELP_SECTIONS}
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
      gameId={GameID.SUDOKU}
      title="Sudoku"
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
        { label: 'Score', value: snapshot.score, id: 'sudoku-score' },
        {
          label: 'Time',
          value: formatTime(snapshot.projected.elapsedSeconds),
          id: 'sudoku-time',
        },
        {
          label: 'Filled',
          value: `${snapshot.projected.filledCells}/81`,
          id: 'sudoku-filled',
        },
      ]}
      board={null}
      boardHostRef={boardRef}
      // The frozen e2e id the renderer resolves and the coverage spec
      // relies on; the shell's square host sizes it.
      boardId="sudoku-container"
      hint="Click a cell · 1-9 places · Backspace clears · P pauses"
      dock={
        /* Touch-only 1-9 + Clear pad (the ticket's phone entry path):
           keyboard play stays on the physical keys. */
        <div className="grid w-full max-w-[24rem] grid-cols-5 gap-1.5">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit => (
            <PadButton
              key={digit}
              label={`Enter ${digit}`}
              disabled={dockDisabled}
              onPress={() => init.current?.game.placeNumber(digit)}
            >
              {digit}
            </PadButton>
          ))}
          <PadButton
            label="Clear cell"
            disabled={dockDisabled}
            onPress={() => init.current?.game.clearSelectedCell()}
          >
            Clear
          </PadButton>
        </div>
      }
      dockClassName="std-dock-touch-only"
      boardAspect={1}
      boardMaxPx={450}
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
