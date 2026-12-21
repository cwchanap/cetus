import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import {
  RHYTHM_REACTOR_RULES,
  type RhythmReactorState,
  type RhythmReactorStats,
} from '@cetus/games/rhythm-reactor/types'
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

interface RhythmReactorProjected {
  combo: number
  judgment: string
  stability: number
}

const INITIAL_TIME = RHYTHM_REACTOR_RULES.duration
const LANE_KEYS = ['D', 'F', 'J', 'K'] as const

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_RHYTHM_REACTOR_SNAPSHOT: GameSessionSnapshot<RhythmReactorProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: {
      combo: 0,
      judgment: 'READY',
      stability: RHYTHM_REACTOR_RULES.initialStability,
    },
    result: null,
  }

/**
 * Project the Rhythm Reactor HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`.
 */
function createRhythmReactorProjector() {
  let cached: RhythmReactorProjected = IDLE_RHYTHM_REACTOR_SNAPSHOT.projected
  return (state: BaseGameState): RhythmReactorProjected => {
    const rhythmState = state as RhythmReactorState
    const judgment = rhythmState.lastJudgment?.toUpperCase() ?? 'READY'
    if (
      cached.combo !== rhythmState.combo ||
      cached.judgment !== judgment ||
      cached.stability !== rhythmState.stability
    ) {
      cached = {
        combo: rhythmState.combo,
        judgment,
        stability: rhythmState.stability,
      }
    }
    return cached
  }
}

const RHYTHM_REACTOR_RULES_LIST = [
  'Beats fall down four lanes toward the reactor line',
  'Press D, F, J, or K when a beat reaches its lane',
  'Keep your combo alive and protect reactor stability',
]

// Help content lifted from the legacy sidebar cards (Rules / Scoring /
// Controls). The game is nonpausable, so the Help/Records sheets warn
// that time keeps running while a run is live.
const RHYTHM_REACTOR_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Beats fall down four lanes toward the reactor line.</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Press D, F, J, or K when a beat reaches its lane.</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>
            Tap a lane button on touch devices for the same timing window.
          </span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>Keep your combo alive and protect reactor stability.</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Perfect hits score 100 points; Good hits score 60. Combo milestones
        increase the score multiplier. Missed notes and stray presses reduce
        stability and accuracy.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>Press D, F, J, or K — or tap the lane buttons — to hit a beat.</p>
    ),
  },
]

const DOCK_BUTTON_CLASSES =
  'flex h-12 flex-1 select-none items-center justify-center rounded-xl border-2 ' +
  'border-cetus-accent/50 bg-cetus-accent/10 font-mono text-sm tracking-wide ' +
  'text-cetus-accent cursor-pointer touch-none transition-colors ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60 ' +
  'disabled:pointer-events-none disabled:opacity-50'

/**
 * Rhythm Reactor route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets, tools and the always-visible lane dock; the shared
 * `useBaseGameScreen` lifecycle imports the browser initializer, mounts it
 * on the shell's board host and publishes `window.rhythmReactorGame`. The
 * Pixi canvas, the D/F/J/K keyboard input (guarded by `isGameKeyBlocked`),
 * the polite live announcer and the single rAF loop stay
 * initializer-owned; the dock calls `game.hitLane(i)` directly. Teardown
 * disposes the session, runs the initializer cleanup once and clears the
 * debug handle only if it still points at this instance.
 */
export default function RhythmReactorScreen({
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
    gameId: GameID.RHYTHM_REACTOR,
    signedIn,
    idleSnapshot: IDLE_RHYTHM_REACTOR_SNAPSHOT,
    createProjector: createRhythmReactorProjector,
    importInit: async () =>
      (await import('@/lib/games/rhythm-reactor/initFramework'))
        .initRhythmReactorGameFramework,
    windowKey: 'rhythmReactorGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as RhythmReactorStats | undefined
  const sheet = sheetState.sheet
  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Rhythm Reactor'
        sheetContent = (
          <StartSheet
            gameTitle="Rhythm Reactor"
            rules={RHYTHM_REACTOR_RULES_LIST}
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
        sheetTitle = 'RHYTHM RUN COMPLETE'
        sheetContent = (
          <ResultsSheet
            outcome={sheetTitle}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Hits',
                value: resultStats?.hits ?? 0,
              },
              {
                label: 'Best combo',
                value: resultStats?.maxCombo ?? 0,
              },
              // One-decimal accuracy (legacy final-stat formatting).
              {
                label: 'Accuracy',
                value: `${(resultStats?.accuracy ?? 0).toFixed(1)}%`,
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
            sections={RHYTHM_REACTOR_HELP_SECTIONS}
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
      gameId={GameID.RHYTHM_REACTOR}
      title="Rhythm Reactor"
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
        { label: 'Score', value: snapshot.score, id: 'rhythm-reactor-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'rhythm-reactor-time',
        },
        {
          label: 'Combo',
          value: `×${snapshot.projected.combo}`,
          id: 'rhythm-reactor-combo',
        },
        {
          label: 'Stability',
          value: snapshot.projected.stability,
          id: 'rhythm-reactor-stability',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={
        /* The frozen e2e ids stay initializer-driven: the renderer mounts
           the Pixi canvas into #rhythm-reactor-canvas and the live region
           carries the judgment/miss announcements. */
        <>
          <div
            id="rhythm-reactor-canvas"
            className="h-full w-full overflow-hidden rounded-lg bg-black/30"
          ></div>
          <p
            id="rhythm-reactor-status"
            className="sr-only"
            aria-live="polite"
          ></p>
        </>
      }
      boardHostRef={boardRef}
      boardId="rhythm-reactor-container"
      hint="Hit beats with D, F, J, K"
      dock={
        /* Always-visible lane keys on both viewports; all four lanes are
           live for the whole run (the game rejects mistimed/unavailable
           lanes itself). hintLast puts the desktop hint under the dock. */
        <div
          role="group"
          aria-label="Rhythm lanes"
          className="flex w-full flex-wrap gap-2"
        >
          <span
            id="rhythm-reactor-judgment"
            className="w-full text-center font-mono text-xs font-bold tracking-widest text-cetus-accent"
          >
            {snapshot.projected.judgment}
          </span>
          {LANE_KEYS.map((laneKey, index) => {
            const laneDisabled = !(running && sheet === null)
            return (
              <button
                key={index}
                type="button"
                data-rhythm-lane={index}
                /* DirectionPad precedent: clicked or Tab-focused, the lane
                   buttons must not swallow D/F/J/K steering; their own keys
                   (Enter/Space) still block via the keydown preventDefault. */
                data-game-key-passthrough=""
                className={DOCK_BUTTON_CLASSES}
                disabled={laneDisabled}
                onClick={() => game?.hitLane(index)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' && event.key !== ' ') {
                    return
                  }
                  event.preventDefault()
                  if (event.repeat || laneDisabled) {
                    return
                  }
                  game?.hitLane(index)
                }}
                onKeyUp={event => {
                  if (event.key !== 'Enter' && event.key !== ' ') {
                    return
                  }
                  // Firefox can synthesize a Space click on keyup even when
                  // keydown was prevented (DirectionPad.handleKeyUp
                  // precedent) — stop it or the lane fires twice.
                  event.preventDefault()
                }}
              >
                {laneKey}
              </button>
            )
          })}
        </div>
      }
      hintLast
      boardAspect={40 / 21}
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
