import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  createBaseGameSession,
  useGameSession,
  type GameSession,
} from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import {
  MINE_GRID_PRESETS,
  type MineGridDifficulty,
  type MineGridStats,
} from '@cetus/games/mine-grid/types'
import { cn } from '@/lib/utils'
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
import { useGameSheets } from '@/components/games/standard/useGameSheets'
import { useRunRecords } from '@/components/games/standard/useRunRecords'
import {
  createMineGridProjector,
  IDLE_MINE_GRID_SNAPSHOT,
  type MineGridProjected,
} from '@/lib/games/mine-grid/projector'
import type { MineGridInitResult } from '@/lib/games/mine-grid/initFramework'

// SSR-rendered then hydrated: useLayoutEffect warns during SSR, so fall
// back to useEffect on the server (as in StandardGameShell).
const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

type WindowWithMineGridGame = Window & {
  mineGridGame?: MineGridInitResult
}

type ActionMode = 'reveal' | 'flag'

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
}

// Outcome heading mapping preserved from the legacy island (Results).
function getOutcomeLabel(result: MineGridStats['result']): string {
  switch (result) {
    case 'cleared':
      return 'Cleared'
    case 'mine':
      return 'Mine Detonated'
    case 'timeout':
      return 'Timeout'
    default:
      return 'Game Over'
  }
}

// Start-sheet option labels carry the preset board size (HPA-1293 spec
// table: Difficulty: Easy / Medium / Hard).
const DIFFICULTY_OPTIONS: {
  value: MineGridDifficulty
  label: string
}[] = (['easy', 'medium', 'hard'] as const).map(difficulty => ({
  value: difficulty,
  label: `${capitalize(difficulty)} · ${MINE_GRID_PRESETS[difficulty].rows}×${MINE_GRID_PRESETS[difficulty].cols}`,
}))

const MINE_GRID_RULES = [
  'Reveal every safe cell before time runs out',
  'Numbers count the mines touching that cell',
  'Flag a mine with right-click or Flag mode',
]

// The real scoring rule from the model (calculateMineGridScore): only a
// cleared field scores; correct flags add, incorrect flags cost.
const MINE_GRID_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Reveal every safe cell before the preset time runs out</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>
            Numbers count the mines touching that cell — use them to locate the
            rest
          </span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>
            Flag suspected mines with Flag mode or right-click; a detonated mine
            or the timeout ends the run
          </span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Only a cleared field scores: each safe cell is worth 10 points, each
        correctly flagged mine 50, and every second left on the clock a 5-point
        bonus — each incorrect flag action costs 100 points.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Cell clicks follow the selected dock mode (Reveal or Flag — the Flag
        button only selects Flag mode) · Right-click always flags · Pick the
        difficulty on the Start sheet.
      </p>
    ),
  },
]

// Mockup dock segments (Reveal highlighted while selected); rendered on
// touch AND desktop for Mine Grid.
const dockButtonClasses = (pressed: boolean) =>
  cn(
    'h-12 min-w-0 flex-1 select-none rounded-lg border font-medium transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60',
    'disabled:pointer-events-none disabled:opacity-50',
    pressed
      ? 'border-cetus-accent bg-cetus-accent/10 text-cetus-accent'
      : 'border-cetus-hairline bg-cetus-surface text-cetus-ink-muted'
  )

/**
 * Mine Grid route island on the standard game shell (HPA-1293). React owns
 * the HUD, sheets and Reveal/Flag dock via `useGameSession` +
 * `useGameSheets` (pausable false — Help/Records never pause; time keeps
 * running); the effect imports the browser initializer, mounts it on the
 * shell's board host and publishes `window.mineGridGame`. Difficulty is
 * the Start sheet's segmented option (selectDifficulty while idle); the
 * dock switches the action mode while running. Right-click always flags
 * (initializer). No Pause tool and no End run tool — the game is
 * nonpausable. Teardown disposes the session, runs the initializer cleanup
 * once and clears the debug handle only if it still points at this
 * instance.
 */
export default function MineGridScreen({ signedIn }: { signedIn: boolean }) {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<MineGridInitResult | null>(null)
  const [session, setSession] = useState<GameSession<MineGridProjected> | null>(
    null
  )
  const [initError, setInitError] = useState(false)
  // Start-sheet error for a thrown actions.start() (retryable in place).
  const [startError, setStartError] = useState(false)
  // S2: true between an accepted start and the next Start-sheet render.
  const startAcceptedRef = useRef(false)
  // Re-running the mount effect re-runs initialization (Retry).
  const [initAttempt, setInitAttempt] = useState(0)
  const [actionMode, setActionMode] = useState<ActionMode>('reveal')
  const { snapshot, actions, capabilities } = useGameSession(
    session,
    IDLE_MINE_GRID_SNAPSHOT
  )

  // The initializer restores Reveal internally on every fresh idle
  // state-change; this effect is the backstop for idle transitions
  // initiated elsewhere (e.g. debug-handle restarts).
  useEffect(() => {
    if (snapshot.status === 'idle') {
      setActionMode('reveal')
    }
  }, [snapshot.status])

  useEffect(() => {
    let disposed = false
    let createdSession: GameSession<MineGridProjected> | null = null
    let init: MineGridInitResult | null = null

    const mount = async () => {
      const container = boardRef.current
      if (!container) {
        return
      }
      try {
        const { initMineGridGameFramework } =
          await import('@/lib/games/mine-grid/initFramework')
        if (disposed) {
          return
        }
        const result = await initMineGridGameFramework(container)
        if (disposed) {
          result?.cleanup()
          return
        }
        if (!result) {
          // Fatal renderer failure — surfaced through the Start sheet.
          setInitError(true)
          return
        }
        init = result
        initRef.current = result
        createdSession = createBaseGameSession(
          result.game,
          createMineGridProjector()
        )
        // E2E accessor (documented on MineGridInitResult): the session
        // adapter owns the finished result, so the read-only getter is
        // attached here, from the session this island created. Detached
        // clone per call (nested stats included): a debug caller must
        // not mutate what the app reads.
        result.getResult = () => {
          const finished = createdSession?.getCachedSnapshot().result ?? null
          return finished ? structuredClone(finished) : null
        }
        ;(window as WindowWithMineGridGame).mineGridGame = result
        setSession(createdSession)
      } catch {
        if (!disposed) {
          setInitError(true)
        }
      }
    }
    void mount()

    return () => {
      disposed = true
      createdSession?.dispose()
      initRef.current = null
      init?.cleanup()
      const debugHandle = (window as WindowWithMineGridGame).mineGridGame
      if (debugHandle === init) {
        delete (window as WindowWithMineGridGame).mineGridGame
      }
    }
  }, [initAttempt])

  const { state: sheetState, send } = useGameSheets({
    status: snapshot.status,
    // Mine Grid never pauses implicitly (nonpausable); Help/Records stay
    // open over live time.
    pausable: capabilities.pausable,
    pause: () => actions.pause(),
    resume: () => actions.resume(),
  })

  const {
    best,
    leaderboard,
    startBest,
    captureBaseline,
    recordDisplay,
    trackPendingSave,
  } = useRunRecords({
    gameId: GameID.MINE_GRID,
    signedIn,
    recordsOpen: sheetState.sheet === 'records',
    result: snapshot.result,
    game: initRef.current?.game ?? null,
  })

  // Start and Retry share one sequence — captureBaseline → reset → start
  // → `started`. The reset is UNCONDITIONAL: a thrown start can leave a
  // half-started run (BaseGame marks it active before the step that
  // throws — e.g. the timer start — and the failure may emit no event, so
  // the session's cached snapshot still reports idle and cannot be
  // probed); reset() on an already-idle game is a harmless no-op (it
  // recreates the initial state and re-emits idle). Retry and the initial
  // start share one catch, so a throwing reset cannot escape before the
  // error is set — the sheet keeps its actionable Retry.
  const handleStart = () => {
    // S2: one accepted start per attempt. Two Start activations can land
    // on the still-mounted Start button inside one batch (before the
    // sheet-close commit), and without this guard the second would reset
    // and start the just-started run AGAIN. A THROWN start never sets the
    // guard (Retry must keep working); it re-arms whenever the Start sheet
    // renders again (play again / restart), see the effect below.
    if (startAcceptedRef.current) {
      return
    }
    // The hook snapshots the pre-run best from its freshness verdict;
    // the value is computed here, BEFORE the run begins.
    captureBaseline()
    try {
      actions.reset()
      actions.start()
    } catch {
      // A start that threw after partially activating the game must not
      // reconcile as running and close the sheet behind a broken run.
      // Reset best-effort; the next attempt's leading reset remains the
      // recovery path even when this reset also throws.
      try {
        actions.reset()
      } catch {
        // Best-effort only — the next attempt leads with reset.
      }
      setStartError(true)
      return
    }
    startAcceptedRef.current = true
    setStartError(false)
    send({ type: 'started' })
  }
  const openRecords = () => {
    send({ type: 'openRecords' })
  }
  // Play again (Results): reset to the Start sheet — never a silent
  // auto-start. Mode returns to Reveal; the selected difficulty tier is
  // retained (the game keeps its preset through reset).
  const handlePlayAgain = () => {
    setActionMode('reveal')
    trackPendingSave()
    actions.reset()
    send({ type: 'playAgain' })
  }
  // Idle-only preset swap through the explicit handle: newGame() resets
  // through reset() → onGameReset → emitStateChange, so the projector
  // re-derives the difficulty (HUD denominators + timer fraction follow).
  // The handle rejects live runs; the idle guard keeps an eager
  // fireEvent-style call a no-op too.
  const selectDifficulty = (difficulty: MineGridDifficulty) => {
    if (snapshot.status !== 'idle') {
      return
    }
    if (initRef.current?.selectDifficulty(difficulty)) {
      setActionMode('reveal')
    }
  }
  const switchActionMode = (mode: ActionMode) => {
    // The dock is disabled unless running and unobscured; guard the
    // handle explicitly anyway so fireEvent-style clicks on a disabled
    // button stay a no-op (and a pre-init click cannot desync React from
    // the initializer's Reveal default).
    if (!initRef.current || snapshot.status !== 'running') {
      return
    }
    initRef.current.setActionMode(mode)
    setActionMode(mode)
  }
  const retryInit = () => {
    setInitError(false)
    setInitAttempt(attempt => attempt + 1)
  }

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet
  // S2: the accepted-start guard re-arms whenever the Start sheet renders
  // again (initial mount, play again / restart). The pre-commit double
  // click never passes through a render, so the guard still holds there.
  useIsomorphicLayoutEffect(() => {
    if (sheet === 'start') {
      startAcceptedRef.current = false
    }
  }, [sheet])
  // HUD denominators and the timer fraction always derive from the
  // projected difficulty — the projector's word is the selected preset.
  const preset = MINE_GRID_PRESETS[snapshot.projected.difficulty]
  const resultStats = snapshot.result?.stats as MineGridStats | undefined
  const outcomeLabel = resultStats
    ? getOutcomeLabel(resultStats.result)
    : 'Game Over'
  const dockDisabled = !(running && sheet === null)

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Mine Grid'
        sheetContent = (
          <StartSheet
            gameTitle="Mine Grid"
            rules={MINE_GRID_RULES}
            option={
              <SegmentedOption
                label="Difficulty"
                name="mine-grid-difficulty"
                options={DIFFICULTY_OPTIONS}
                value={snapshot.projected.difficulty}
                onChange={selectDifficulty}
                disabled={session === null || snapshot.status !== 'idle'}
              />
            }
            onStart={handleStart}
            startDisabled={session === null}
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
            sections={MINE_GRID_HELP_SECTIONS}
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
                label: 'Safe cells',
                value: snapshot.projected.revealedSafeCells,
              },
              {
                label: 'Correct flags',
                value: snapshot.projected.correctFlags,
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
            onPlayAgain={handlePlayAgain}
            onRecords={openRecords}
          />
        )
        break
      case 'pause':
        // Unreachable for a nonpausable game; a typed no-op keeps the
        // switch exhaustive without rendering a Pause tool.
        sheetContent = null
        break
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.MINE_GRID}
      title="Mine Grid"
      phase={snapshot.status}
      tools={
        <>
          {/* Rendered in every phase; the modal makes it inert while a
              sheet is open, so no phase guard is needed. */}
          <button
            type="button"
            aria-label="How to play"
            onClick={() => send({ type: 'openHelp' })}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
              <circle cx="12" cy="17" r=".5" fill="currentColor" />
            </svg>
          </button>
          <button type="button" aria-label="Records" onClick={openRecords}>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M8 21h8M12 17v4M17 4H7v6a5 5 0 0 0 10 0V4Z" />
              <path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3" />
            </svg>
          </button>
          {/* No Pause and no End run tool: the game is nonpausable and
              ends through gameplay only. */}
        </>
      }
      hud={[
        { label: 'Score', value: snapshot.score, id: 'mine-grid-score' },
        {
          label: 'Time',
          value: formatTime(Math.ceil(snapshot.timeRemaining)),
          id: 'mine-grid-time',
        },
        {
          label: 'Flags',
          value: `${snapshot.projected.flagsPlaced}/${preset.mines}`,
          id: 'mine-grid-flags',
        },
        {
          label: 'Safe',
          value: `${snapshot.projected.revealedSafeCells}/${preset.rows * preset.cols - preset.mines}`,
          id: 'mine-grid-safe',
        },
      ]}
      // Preset duration — never a fixed constant.
      timerFraction={snapshot.timeRemaining / preset.duration}
      board={
        // The frozen e2e/grid host id the renderer resolves and the
        // coverage spec relies on; the shell's square host sizes it.
        <div
          id="mine-grid-board"
          className="mine-grid-board"
          role="grid"
          aria-label="Mine Grid board"
        />
      }
      boardHostRef={boardRef}
      hint="Click reveal · Right-click flag"
      dock={
        <>
          <button
            type="button"
            className={dockButtonClasses(actionMode === 'reveal')}
            aria-pressed={actionMode === 'reveal'}
            disabled={dockDisabled}
            onClick={() => switchActionMode('reveal')}
          >
            Reveal
          </button>
          <button
            type="button"
            className={dockButtonClasses(actionMode === 'flag')}
            aria-pressed={actionMode === 'flag'}
            disabled={dockDisabled}
            onClick={() => switchActionMode('flag')}
          >
            Flag
          </button>
        </>
      }
      boardMaxPx={540}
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
