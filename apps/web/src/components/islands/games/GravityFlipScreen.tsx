import type { ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import {
  GRAVITY_FLIP_RULES,
  type GravityFlipOutcome,
  type GravityFlipState,
  type GravityFlipStats,
} from '@cetus/games/gravity-flip/types'
import { GRAVITY_FLIP_STAR_POINTS } from '@cetus/games/gravity-flip/scoring'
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

interface GravityFlipProjected {
  gravityLabel: string
  distance: number
  stars: number
  flips: number
}

const INITIAL_TIME = GRAVITY_FLIP_RULES.duration

/** Outcome headline inside the Results sheet title (legacy outcomeTitle). */
function outcomeTitle(outcome: GravityFlipOutcome): string {
  if (outcome === 'survived') {
    return 'Run complete'
  }
  return outcome === 'playing' ? 'Run ended' : 'Gravity lost'
}

/** Outcome line in the Results sheet outcome slot (legacy outcomeLabel). */
function outcomeLabel(outcome: GravityFlipOutcome): string {
  if (outcome === 'survived') {
    return 'Survived'
  }
  return outcome === 'playing' ? 'Ended early' : 'Collision'
}

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_GRAVITY_FLIP_SNAPSHOT: GameSessionSnapshot<GravityFlipProjected> = {
  status: 'idle',
  score: 0,
  timeRemaining: INITIAL_TIME,
  projected: {
    gravityLabel: 'FLOOR ↓',
    distance: 0,
    stars: 0,
    flips: 0,
  },
  result: null,
}

/**
 * Project the Gravity Flip HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`.
 * Same formulas as the legacy syncHud.
 */
function createGravityFlipProjector() {
  let cached: GravityFlipProjected = IDLE_GRAVITY_FLIP_SNAPSHOT.projected
  return (state: BaseGameState): GravityFlipProjected => {
    const gravityState = state as GravityFlipState
    const gravityLabel =
      gravityState.gravity === 'down' ? 'FLOOR ↓' : 'CEILING ↑'
    const distance = Math.floor(gravityState.distance)
    if (
      cached.gravityLabel !== gravityLabel ||
      cached.distance !== distance ||
      cached.stars !== gravityState.starsCollected ||
      cached.flips !== gravityState.flips
    ) {
      cached = {
        gravityLabel,
        distance,
        stars: gravityState.starsCollected,
        flips: gravityState.flips,
      }
    }
    return cached
  }
}

const GRAVITY_FLIP_RULES_TEXT = [
  'Auto-run through the corridor while gravity pulls toward a rail',
  'Flip gravity to avoid spikes, gaps, and moving hazards',
  'Collect stars for bonus points, then survive the full minute',
]

const GRAVITY_FLIP_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>
            Auto-run through the corridor while gravity pulls toward a rail
          </span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>Flip gravity to avoid spikes, gaps, and moving hazards</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>
            Collect stars for bonus points, then survive the full minute
          </span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Distance earns points as the world scrolls. Each collected star adds{' '}
        {GRAVITY_FLIP_STAR_POINTS} points. A collision ends the run immediately.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Space or ↑/↓ flips gravity · tapping the canvas flips too · the dock
        Flip button is always within reach.
      </p>
    ),
  },
]

// Mockup dock styling (Signal Switch precedent); the single button fills
// the dock row.
const flipButtonClasses = cn(
  'h-12 min-w-0 flex-1 select-none rounded-xl border-2 font-mono text-sm tracking-wide',
  'border-cetus-accent/50 bg-cetus-accent/10 text-cetus-accent',
  'cursor-pointer touch-none transition-colors',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60',
  'disabled:pointer-events-none disabled:opacity-50'
)

/**
 * Gravity Flip route island on the standard game shell (HPA-1292). React
 * owns the HUD, sheets and Flip dock; the shared `useBaseGameScreen`
 * lifecycle imports the browser initializer, mounts it on the shell's
 * board host and publishes `window.gravityFlipGame` (pausable false —
 * Help/Records never pause; time keeps running). Space/Arrow flips run
 * through the initializer's document handler guarded by
 * `isGameKeyBlocked`, so open sheets and the reward dialog never flip;
 * canvas taps keep flipping. Teardown disposes the session, runs the
 * initializer cleanup (rAF loop, listeners, Pixi renderer) once and
 * clears the debug handle only if it still points at this instance.
 */
export default function GravityFlipScreen({ signedIn }: { signedIn: boolean }) {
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
    gameId: GameID.GRAVITY_FLIP,
    signedIn,
    idleSnapshot: IDLE_GRAVITY_FLIP_SNAPSHOT,
    createProjector: createGravityFlipProjector,
    importInit: async () =>
      (await import('@/lib/games/gravity-flip/initFramework'))
        .initGravityFlipGameFramework,
    windowKey: 'gravityFlipGame',
  })

  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const running = snapshot.status === 'running'
  const sheet = sheetState.sheet
  const resultStats = snapshot.result?.stats as GravityFlipStats | undefined
  const outcomeHeading = resultStats
    ? outcomeTitle(resultStats.outcome)
    : 'Gravity lost'
  const dockDisabled = !(running && sheet === null)
  const resultsStats = {
    distance: resultStats?.distance ?? snapshot.projected.distance,
    stars: resultStats?.starsCollected ?? snapshot.projected.stars,
    flips: resultStats?.flips ?? snapshot.projected.flips,
  }

  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Gravity Flip'
        sheetContent = (
          <StartSheet
            gameTitle="Gravity Flip"
            rules={GRAVITY_FLIP_RULES_TEXT}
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
            sections={GRAVITY_FLIP_HELP_SECTIONS}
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
        sheetTitle = outcomeHeading
        sheetContent = (
          <ResultsSheet
            outcome={outcomeLabel(resultStats?.outcome ?? 'collision')}
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              { label: 'Distance', value: resultsStats.distance },
              { label: 'Stars', value: resultsStats.stars },
              { label: 'Flips', value: resultsStats.flips },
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
      gameId={GameID.GRAVITY_FLIP}
      title="Gravity Flip"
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
        { label: 'Score', value: snapshot.score, id: 'gravity-flip-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'gravity-flip-time',
        },
        {
          label: 'Stars',
          value: snapshot.projected.stars,
          id: 'gravity-flip-stars',
        },
        {
          label: 'Distance',
          value: snapshot.projected.distance,
          id: 'gravity-flip-distance',
        },
      ]}
      // Authored 60s run — never a fixed constant.
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={
        /* The frozen e2e ids stay initializer-driven: the renderer mounts
           the Pixi canvas into #gravity-flip-canvas and the live region
           carries the gravity/outcome announcements. */
        <>
          <div
            id="gravity-flip-canvas"
            className="h-full w-full overflow-hidden rounded-lg bg-black/30"
          ></div>
          <p
            id="gravity-flip-status"
            className="sr-only"
            aria-live="polite"
          ></p>
        </>
      }
      boardHostRef={boardRef}
      boardId="gravity-flip-container"
      hint="Space / ↑ / ↓ flip · tap the canvas"
      dock={
        /* Always-visible flip on both viewports. DirectionPad precedent:
           clicked or Tab-focused, the button must not swallow game keys —
           its own keys (Enter/Space) still flip exactly once. */
        <button
          type="button"
          data-game-key-passthrough=""
          className={flipButtonClasses}
          aria-label={`Flip gravity (pulling to the ${snapshot.projected.gravityLabel === 'FLOOR ↓' ? 'floor' : 'ceiling'})`}
          disabled={dockDisabled}
          onClick={() => game?.flipGravity()}
          onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== ' ') {
              return
            }
            event.preventDefault()
            if (event.repeat || dockDisabled) {
              return
            }
            game?.flipGravity()
          }}
          onKeyUp={event => {
            if (event.key !== 'Enter' && event.key !== ' ') {
              return
            }
            // Firefox can synthesize a Space click on keyup even when
            // keydown was prevented (DirectionPad.handleKeyUp precedent) —
            // stop it or the flip fires twice.
            event.preventDefault()
          }}
        >
          Flip gravity
        </button>
      }
      hintLast
      boardAspect={5 / 2}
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
