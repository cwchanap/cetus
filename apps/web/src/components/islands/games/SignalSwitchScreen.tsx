import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import {
  SIGNAL_SWITCH_RULES,
  SIGNAL_SWITCH_SIGNALS,
  type SignalSwitchSignal,
  type SignalSwitchState,
  type SignalSwitchStats,
} from '@cetus/games/signal-switch/types'
import {
  SIGNAL_SWITCH_BASE_PASS_POINTS,
  SIGNAL_SWITCH_COMBO_BONUS_CAP,
  SIGNAL_SWITCH_COMBO_STEP_POINTS,
} from '@cetus/games/signal-switch/scoring'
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

interface SignalSwitchProjected {
  integrity: number
  combo: number
  /** Lanes online — drives the dock buttons' per-lane disabled state. */
  activeLaneCount: number
  /** Current gate signal per lane — drives the dock buttons' aria-labels. */
  gateSignals: SignalSwitchSignal[]
}

const INITIAL_TIME = SIGNAL_SWITCH_RULES.duration
const TOTAL_LANES = SIGNAL_SWITCH_RULES.laneUnlockSeconds.length
const STARTING_LANES = SIGNAL_SWITCH_RULES.laneUnlockSeconds.filter(
  unlockAt => unlockAt <= 0
).length
const COMBO_BONUS_MAX =
  SIGNAL_SWITCH_COMBO_BONUS_CAP * SIGNAL_SWITCH_COMBO_STEP_POINTS

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_SIGNAL_SWITCH_SNAPSHOT: GameSessionSnapshot<SignalSwitchProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: {
      integrity: SIGNAL_SWITCH_RULES.startingIntegrity,
      combo: 0,
      activeLaneCount: STARTING_LANES,
      gateSignals: ['cyan', 'cyan', 'cyan', 'cyan'],
    },
    result: null,
  }

/**
 * Project the Signal Switch HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`.
 */
function createSignalSwitchProjector() {
  let cached: SignalSwitchProjected = IDLE_SIGNAL_SWITCH_SNAPSHOT.projected
  return (state: BaseGameState): SignalSwitchProjected => {
    const signalState = state as SignalSwitchState
    if (
      cached.integrity !== signalState.integrity ||
      cached.combo !== signalState.combo ||
      cached.activeLaneCount !== signalState.activeLaneCount ||
      // cycleGate mutates gateSignals in place — compare by content, not
      // by reference.
      cached.gateSignals.join() !== signalState.gateSignals.join()
    ) {
      cached = {
        integrity: signalState.integrity,
        combo: signalState.combo,
        activeLaneCount: signalState.activeLaneCount,
        // Cache a COPY: the game keeps mutating its array in place, so a
        // cached reference would change both sides of the join() compare
        // above and freeze the accessible names after the first cycle.
        gateSignals: [...signalState.gateSignals],
      }
    }
    return cached
  }
}

/** Outcome headline inside the Results sheet (legacy overlay title). */
function outcomeTitle(outcome: SignalSwitchStats['outcome']): string {
  if (outcome === 'survived') {
    return 'SHIFT COMPLETE'
  }
  if (outcome === 'playing') {
    return 'SHIFT ENDED'
  }
  return 'SIGNAL LOST'
}

const SIGNAL_SWITCH_RULES_LIST = [
  'Switch each lane gate to match the incoming drone signal',
  'Lanes come online as the shift progresses — stay sharp',
  `Three crashes end the shift — survive the full ${INITIAL_TIME} seconds`,
]

// Help content lifted from the legacy sidebar cards (Rules / Scoring /
// Controls). The game is nonpausable, so the Help/Records sheets warn
// that time keeps running while a run is live.
const SIGNAL_SWITCH_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Drones speed down four lanes toward your gate line.</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>
            Switch each lane's gate to match the incoming drone signal.
          </span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Lanes come online as the shift progresses — stay sharp.</span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>
            Click a gate or press keys 1–4. Three crashes end the shift.
          </span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Each safe pass earns {SIGNAL_SWITCH_BASE_PASS_POINTS} points. Each combo
        step adds {SIGNAL_SWITCH_COMBO_STEP_POINTS} more points, up to a +
        {COMBO_BONUS_MAX} bonus. A mismatched signal costs integrity; at zero,
        systems fail.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: <p>Click a lane gate or press keys 1–4 to cycle its signal.</p>,
  },
]

const DOCK_BUTTON_CLASSES =
  'flex h-12 flex-1 select-none flex-col items-center justify-center gap-0.5 rounded-xl border-2 ' +
  'border-cetus-accent/50 bg-cetus-accent/10 font-mono text-xs tracking-wide ' +
  'text-cetus-accent cursor-pointer touch-none transition-colors ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60 ' +
  'disabled:pointer-events-none disabled:opacity-50'

/**
 * Signal Switch route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets, tools and the always-visible lane-gate dock; the
 * shared `useBaseGameScreen` lifecycle imports the browser initializer,
 * mounts it on the shell's board host and publishes
 * `window.signalSwitchGame`. The Pixi canvas, the 1–4 keyboard input
 * (guarded by `isGameKeyBlocked`), the polite live announcer and the
 * single rAF loop stay initializer-owned; the dock calls
 * `game.cycleGate(i)` directly. Teardown disposes the session, runs the
 * initializer cleanup once and clears the debug handle only if it still
 * points at this instance.
 */
export default function SignalSwitchScreen({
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
    gameId: GameID.SIGNAL_SWITCH,
    signedIn,
    idleSnapshot: IDLE_SIGNAL_SWITCH_SNAPSHOT,
    createProjector: createSignalSwitchProjector,
    importInit: async () =>
      (await import('@/lib/games/signal-switch/initFramework'))
        .initSignalSwitchGameFramework,
    windowKey: 'signalSwitchGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as SignalSwitchStats | undefined
  const sheet = sheetState.sheet
  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Signal Switch'
        sheetContent = (
          <StartSheet
            gameTitle="Signal Switch"
            rules={SIGNAL_SWITCH_RULES_LIST}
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
        sheetTitle = resultStats
          ? outcomeTitle(resultStats.outcome)
          : 'SIGNAL LOST'
        sheetContent = (
          <ResultsSheet
            outcome={sheetTitle}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Safe passes',
                value: resultStats?.safePasses ?? 0,
              },
              {
                label: 'Best combo',
                value: resultStats?.maxCombo ?? 0,
              },
              {
                // end() emits no final state change, so the projection
                // still holds the ended run's active-lane count.
                label: 'Lanes opened',
                value: snapshot.projected.activeLaneCount,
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
            sections={SIGNAL_SWITCH_HELP_SECTIONS}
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
      gameId={GameID.SIGNAL_SWITCH}
      title="Signal Switch"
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
        { label: 'Score', value: snapshot.score, id: 'signal-switch-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'signal-switch-time',
        },
        {
          label: 'Integrity',
          value: `${snapshot.projected.integrity}/${SIGNAL_SWITCH_RULES.startingIntegrity}`,
          id: 'signal-switch-integrity',
        },
        {
          label: 'Combo',
          value: `×${snapshot.projected.combo}`,
          id: 'signal-switch-combo',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={
        /* The frozen e2e ids stay initializer-driven: the renderer mounts
           the Pixi canvas into #signal-switch-canvas and the live region
           carries the lane/integrity announcements. */
        <>
          <div
            id="signal-switch-canvas"
            className="h-full w-full overflow-hidden rounded-lg bg-black/30"
          ></div>
          <p
            id="signal-switch-status"
            className="sr-only"
            aria-live="polite"
          ></p>
        </>
      }
      boardHostRef={boardRef}
      boardId="signal-switch-container"
      hint="Click a gate or press 1–4"
      dock={
        /* Always-visible lane gates on both viewports: locked lanes stay
           disabled until their unlock, mirroring the game's
           activeLaneCount. hintLast puts the desktop hint under the dock. */
        <div role="group" aria-label="Lane gates" className="flex w-full gap-2">
          {Array.from({ length: TOTAL_LANES }, (_, index) => {
            const signal = snapshot.projected.gateSignals[index]
            const meta = signal ? SIGNAL_SWITCH_SIGNALS[signal] : undefined
            const gateDisabled =
              !(running && sheet === null) ||
              index >= snapshot.projected.activeLaneCount
            return (
              <button
                key={index}
                type="button"
                data-signal-lane={index}
                /* DirectionPad precedent: clicked or Tab-focused, the gate
                   buttons must not swallow 1–4 steering; their own keys
                   (Enter/Space) still block via the keydown preventDefault. */
                data-game-key-passthrough=""
                className={DOCK_BUTTON_CLASSES}
                disabled={gateDisabled}
                aria-label={
                  meta
                    ? `Lane ${index + 1} gate, ${meta.label} ${meta.shapeName}`
                    : undefined
                }
                onClick={() => game?.cycleGate(index)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' && event.key !== ' ') {
                    return
                  }
                  event.preventDefault()
                  if (event.repeat || gateDisabled) {
                    return
                  }
                  game?.cycleGate(index)
                }}
                onKeyUp={event => {
                  if (event.key !== 'Enter' && event.key !== ' ') {
                    return
                  }
                  // Firefox can synthesize a Space click on keyup even when
                  // keydown was prevented (DirectionPad.handleKeyUp
                  // precedent) — stop it or the gate fires twice.
                  event.preventDefault()
                }}
              >
                <span className="flex items-center gap-1 leading-none">
                  <span>{`Lane ${index + 1}`}</span>
                  {meta ? <span aria-hidden="true">{meta.glyph}</span> : null}
                </span>
                {meta ? (
                  <span className="text-[10px] leading-none tracking-normal">
                    {meta.label}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      }
      hintLast
      boardAspect={20 / 9}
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
