import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import {
  CHROMATIC_TIDE_RULES,
  type ChromaticTideColor,
  type ChromaticTideOutcome,
  type ChromaticTideState,
  type ChromaticTideStats,
} from '@cetus/games/chromatic-tide/types'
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
  StartEyebrow,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'

interface ChromaticTideProjected {
  movesUsed: number
  capturedCells: number
  territoryColor: ChromaticTideColor
}

const INITIAL_TIME = CHROMATIC_TIDE_RULES.duration

const TOTAL_CELLS = CHROMATIC_TIDE_RULES.rows * CHROMATIC_TIDE_RULES.cols

/** Dock color identity — the same hexes the route CSS paints cells with. */
const TIDE_DOCK_COLORS: Array<{
  color: ChromaticTideColor
  label: string
  swatch: string
}> = [
  { color: 'teal', label: '1 Teal', swatch: '#1fe3c0' },
  { color: 'amber', label: '2 Amber', swatch: '#f2b33d' },
  { color: 'magenta', label: '3 Magenta', swatch: '#ff3d8a' },
  { color: 'ice', label: '4 Ice', swatch: '#6fe3ff' },
  { color: 'green', label: '5 Green', swatch: '#5dff9f' },
]

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_CHROMATIC_TIDE_SNAPSHOT: GameSessionSnapshot<ChromaticTideProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: { movesUsed: 0, capturedCells: 0, territoryColor: 'teal' },
    result: null,
  }

/**
 * Project the Chromatic Tide HUD/dock fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`.
 */
function createChromaticTideProjector() {
  let cached: ChromaticTideProjected = IDLE_CHROMATIC_TIDE_SNAPSHOT.projected
  return (state: BaseGameState): ChromaticTideProjected => {
    const tideState = state as ChromaticTideState
    if (
      cached.movesUsed !== tideState.movesUsed ||
      cached.capturedCells !== tideState.capturedCells ||
      cached.territoryColor !== tideState.territoryColor
    ) {
      cached = {
        movesUsed: tideState.movesUsed,
        capturedCells: tideState.capturedCells,
        territoryColor: tideState.territoryColor,
      }
    }
    return cached
  }
}

function outcomeHeading(outcome: ChromaticTideOutcome): string {
  switch (outcome) {
    case 'cleared':
      return 'Tide complete'
    case 'timeout':
      return 'Time up'
    case 'playing':
      return 'Run complete'
  }
}

function outcomeLabel(outcome: ChromaticTideOutcome): string {
  switch (outcome) {
    case 'cleared':
      return 'Cleared'
    case 'timeout':
      return 'Timeout'
    case 'playing':
      return '—'
  }
}

const CHROMATIC_TIDE_RULES_TEXT = [
  'Your territory begins in the top-left corner',
  'Choose a new color to absorb matching cells along its edge',
  'Flood all 144 cells before the 90-second tide expires',
]

const CHROMATIC_TIDE_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Your territory begins in the top-left corner</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>
            Choose a new color to absorb matching cells along its edge
          </span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Flood all 144 cells before the 90-second tide expires</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Earn points for every new cell captured, clear efficiently for a move
        bonus, and remaining time adds to a completed board's score.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Press 1–5 to choose a color · the dock buttons (Teal, Amber, Magenta,
        Ice, Green) choose the same colors · the tide is nonpausable — time
        keeps running.
      </p>
    ),
  },
]

// Mockup dock styling (Signal Switch precedent). Balanced wrap: the ~30%
// basis puts three buttons on the first row and two on the second at
// 360–390px, and flex-grow lets the second row's buttons fill the row —
// min-w-max still keeps every complete label ("Magenta" + swatch) visible
// instead of clipping. The 30% basis is phone-only; the desktop dock (≥ md)
// resets to a zero basis so all five buttons share one row at equal width.
const dockButtonClasses = cn(
  'flex h-12 min-w-max grow basis-[30%] md:basis-0 select-none items-center justify-center gap-1.5 rounded-xl border-2',
  'border-cetus-accent/50 bg-cetus-accent/10 font-mono text-sm tracking-wide',
  'text-cetus-accent cursor-pointer touch-none transition-colors',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60',
  'disabled:pointer-events-none disabled:opacity-50'
)

/**
 * Chromatic Tide route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets and the always-visible 5-color dock; the shared
 * `useBaseGameScreen` lifecycle imports the browser initializer, mounts it
 * on the shell's board host and publishes `window.chromaticTideGame`
 * (nonpausable — Help/Records never pause; the number-key 1–5 shortcuts run
 * through the initializer's document handler guarded by `isGameKeyBlocked`,
 * so open sheets and the reward dialog never choose a color). The dock
 * buttons call `game.chooseColor` directly. Teardown disposes the session,
 * runs the initializer cleanup (keyboard/unload listeners, renderer) once
 * and clears the debug handle only if it still points at this instance.
 */
export default function ChromaticTideScreen({
  signedIn,
}: {
  signedIn: boolean
}) {
  const {
    boardRef,
    game,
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
    gameId: GameID.CHROMATIC_TIDE,
    signedIn,
    idleSnapshot: IDLE_CHROMATIC_TIDE_SNAPSHOT,
    createProjector: createChromaticTideProjector,
    importInit: async () =>
      (await import('@/lib/games/chromatic-tide/initFramework'))
        .initChromaticTideGameFramework,
    windowKey: 'chromaticTideGame',
  })

  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet
  const resultStats = snapshot.result?.stats as ChromaticTideStats | undefined
  const dockDisabled = !(running && sheet === null)
  const resultsStats = {
    moves: resultStats?.movesUsed ?? snapshot.projected.movesUsed,
    captured: `${resultStats?.capturedCells ?? snapshot.projected.capturedCells} / ${TOTAL_CELLS}`,
    timeLeft: `${resultStats?.secondsRemaining ?? Math.ceil(snapshot.timeRemaining)}s`,
  }

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Chromatic Tide'
        sheetContent = (
          <StartSheet
            gameTitle="Chromatic Tide"
            rules={CHROMATIC_TIDE_RULES_TEXT}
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
            sections={CHROMATIC_TIDE_HELP_SECTIONS}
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
        sheetTitle = resultStats
          ? outcomeHeading(resultStats.outcome)
          : 'Run complete'
        sheetContent = (
          <ResultsSheet
            outcome={outcomeLabel(resultStats?.outcome ?? 'playing')}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              { label: 'Moves', value: resultsStats.moves },
              { label: 'Cells captured', value: resultsStats.captured },
              { label: 'Time left', value: resultsStats.timeLeft },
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
      gameId={GameID.CHROMATIC_TIDE}
      title="Chromatic Tide"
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
        { label: 'Score', value: snapshot.score, id: 'chromatic-tide-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'chromatic-tide-time',
        },
        {
          label: 'Moves',
          value: snapshot.projected.movesUsed,
          id: 'chromatic-tide-moves',
        },
        {
          label: 'Captured',
          value: `${snapshot.projected.capturedCells} / ${TOTAL_CELLS}`,
          id: 'chromatic-tide-captured',
        },
      ]}
      // Authored 90s run — never a fixed constant.
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={
        /* The frozen e2e ids stay initializer-driven: the renderer mounts
           the flood-fill grid into #chromatic-tide-board and the live
           region carries the territory/outcome announcements. */
        <>
          <div
            id="chromatic-tide-board"
            className="grid h-full w-full gap-px sm:gap-1"
            aria-hidden="true"
          />
          <p
            id="chromatic-tide-status"
            className="sr-only"
            aria-live="polite"
          />
        </>
      }
      boardHostRef={boardRef}
      boardId="chromatic-tide-container"
      hint="Press 1–5 to choose a color · the dock buttons do the same"
      dock={
        /* Always-visible color dock on both viewports. DirectionPad
           precedent: clicked or Tab-focused, the buttons must not swallow
           1–5 steering; their own keys (Enter/Space) still block via the
           keydown preventDefault. */
        <div
          role="group"
          aria-label="Choose territory color"
          className="flex w-full flex-wrap justify-center gap-2"
        >
          {TIDE_DOCK_COLORS.map(({ color, label, swatch }) => {
            const isCurrent = snapshot.projected.territoryColor === color
            return (
              <button
                key={color}
                type="button"
                data-tide-color={color}
                data-game-key-passthrough=""
                className={cn(
                  dockButtonClasses,
                  isCurrent &&
                    'border-cetus-accent bg-cetus-accent/25 ring-2 ring-cetus-accent'
                )}
                disabled={dockDisabled}
                aria-pressed={isCurrent}
                aria-label={isCurrent ? `${label} — current territory` : label}
                onClick={() => game?.chooseColor(color)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' && event.key !== ' ') {
                    return
                  }
                  event.preventDefault()
                  if (event.repeat || dockDisabled) {
                    return
                  }
                  game?.chooseColor(color)
                }}
                onKeyUp={event => {
                  if (event.key !== 'Enter' && event.key !== ' ') {
                    return
                  }
                  // Firefox can synthesize a Space click on keyup even when
                  // keydown was prevented (DirectionPad.handleKeyUp
                  // precedent) — stop it or the color fires twice.
                  event.preventDefault()
                }}
              >
                <span
                  aria-hidden="true"
                  data-tide-swatch={color}
                  className="size-3 shrink-0 rounded-full"
                  style={{ backgroundColor: swatch }}
                />
                {label}
              </button>
            )
          })}
        </div>
      }
      dockClassName="std-dock-wide"
      hintLast
      boardAspect={1}
      boardMaxPx={560}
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
