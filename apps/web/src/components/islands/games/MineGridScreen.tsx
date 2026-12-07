import { useEffect, useRef, useState } from 'react'
import {
  createBaseGameSession,
  useGameSession,
  type GameSession,
} from '@cetus/app-core'
import { Badge, Button, Card } from '@cetus/ui'
import {
  MINE_GRID_PRESETS,
  type MineGridDifficulty,
  type MineGridStats,
} from '@cetus/games/mine-grid/types'
import { GameScreen } from '@/components/games/GameScreen'
import {
  createMineGridProjector,
  IDLE_MINE_GRID_SNAPSHOT,
  INITIAL_TIME,
  type MineGridProjected,
} from '@/lib/games/mine-grid/projector'
import type { MineGridInitResult } from '@/lib/games/mine-grid/initFramework'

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

function getOutcomeTitle(result: MineGridStats['result']): string {
  switch (result) {
    case 'cleared':
      return 'GRID CLEARED!'
    case 'mine':
      return 'MINE DETONATED'
    case 'timeout':
      return 'TIMEOUT'
    default:
      return 'GAME OVER!'
  }
}

/**
 * Mine Grid route island (HPA-393 Stage 2). React owns the HUD, shared
 * buttons and overlay via `useGameSession`; the effect imports the browser
 * initializer, mounts it on the board ref and publishes
 * `window.mineGridGame`. The difficulty/mode buttons are controlled by the
 * island (HPA-1293): React renders their `aria-pressed`/disabled state and
 * forwards clicks through the explicit initializer handle
 * (`selectDifficulty`/`setActionMode`) — the initializer keeps the cell
 * listeners, unload warning and board rendering. Teardown disposes the
 * session, runs the initializer cleanup (cell listeners, unload warning,
 * renderer) once and clears the debug handle only if it still points at
 * this instance.
 */
export default function MineGridScreen() {
  const boardRef = useRef<HTMLDivElement>(null)
  const initRef = useRef<MineGridInitResult | null>(null)
  const [session, setSession] = useState<GameSession<MineGridProjected> | null>(
    null
  )
  const [initialized, setInitialized] = useState(false)
  const [actionMode, setActionMode] = useState<ActionMode>('reveal')
  const { snapshot, actions } = useGameSession(session, IDLE_MINE_GRID_SNAPSHOT)

  // The initializer restores Reveal internally on every fresh idle
  // state-change. Replay/reset mirror that explicitly (startRun/resetRun
  // — they can bypass an idle render); this effect is the backstop for
  // idle transitions initiated elsewhere (e.g. debug-handle restarts).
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
        return
      }
      init = result
      initRef.current = result
      setInitialized(true)
      createdSession = createBaseGameSession(
        result.game,
        createMineGridProjector()
      )
      ;(window as WindowWithMineGridGame).mineGridGame = result
      setSession(createdSession)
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
  }, [])

  const running = snapshot.status === 'running' || snapshot.status === 'paused'
  // BaseGame.start() clears a completed run itself, so a single start
  // covers both first run and post-game-over restart (legacy behavior).
  // That replay resets and starts synchronously — React can jump finished
  // → running without ever rendering the intermediate idle snapshot — so
  // mirror the initializer's internal Reveal reset here instead of
  // relying on the idle-status effect. A first start from idle keeps the
  // mode the user picked.
  const startRun = () => {
    if (snapshot.status === 'finished') {
      setActionMode('reveal')
    }
    actions.start()
  }
  // One reset only: onGameReset emits state-change, so the initializer's
  // derived control sync re-renders the fresh board and restores Reveal
  // mode while the session adapter refreshes to idle. The explicit set
  // keeps React in sync even when no idle render is observed (or the
  // session was already idle). Play Again goes through here too.
  const resetRun = () => {
    setActionMode('reveal')
    actions.reset()
  }
  // newGame() resets through reset() → onGameReset → emitStateChange —
  // the projector re-derives the difficulty and re-renders the board with
  // no manual sync. The handle rejects live runs, so a `true` return also
  // means the initializer restored Reveal internally.
  const selectDifficulty = (difficulty: MineGridDifficulty) => {
    if (initRef.current?.selectDifficulty(difficulty)) {
      setActionMode('reveal')
    }
  }
  const switchActionMode = (mode: ActionMode) => {
    // Guard the handle explicitly: fireEvent-style clicks reach a
    // disabled button's handler, and a pre-init selection would desync
    // React (Flag shown) from the initializer (which starts in Reveal).
    if (!initRef.current) {
      return
    }
    initRef.current.setActionMode(mode)
    setActionMode(mode)
  }

  const resultStats = snapshot.result?.stats as MineGridStats | undefined
  const overlayTitle = resultStats
    ? getOutcomeTitle(resultStats.result)
    : 'Game Over'
  const preset = MINE_GRID_PRESETS[snapshot.projected.difficulty]

  return (
    <GameScreen
      gameId="mine-grid"
      title="Mine Grid"
      description="Scan the field, flag hidden mines, and reveal every safe cell"
      icon="💣"
      board={
        <div className="w-[min(560px,calc(100vw-2rem))]">
          <div
            ref={boardRef}
            id="mine-grid-container"
            className="w-full max-w-[560px] aspect-square"
          >
            <div
              id="mine-grid-board"
              className="grid w-full h-full gap-1"
              role="grid"
              aria-label="Mine Grid board"
            />
          </div>
        </div>
      }
      statsProps={{
        score: snapshot.score,
        time: snapshot.timeRemaining,
        initialTime: INITIAL_TIME,
        children: (
          <>
            <Badge variant="outline" className="px-4 py-2">
              <span className="font-mono">
                Difficulty:{' '}
                <span id="difficulty">
                  {capitalize(snapshot.projected.difficulty)}
                </span>
              </span>
            </Badge>
            <Badge variant="outline" className="px-4 py-2">
              <span className="font-mono">
                Flags: <span id="flags">{snapshot.projected.flagsPlaced}</span>
              </span>
            </Badge>
            <Badge variant="outline" className="px-4 py-2">
              <span className="font-mono">
                Safe:{' '}
                <span id="safe-progress">
                  {snapshot.projected.revealedSafeCells} /{' '}
                  {preset.rows * preset.cols - preset.mines}
                </span>
              </span>
            </Badge>
          </>
        ),
      }}
      controlsProps={{
        showPause: false,
        showEnd: false,
        running,
        onStart: startRun,
        onReset: resetRun,
      }}
      sidebarExtras={
        <>
          <Card variant="glass" className="p-6">
            <h3 className="font-mono text-sm tracking-wide text-cetus-accent mb-4">
              ▸ DIFFICULTY
            </h3>
            {/* Controlled by the island (HPA-1293): clicks go through the
                        initializer handle (selectDifficulty swaps the idle
                        preset via game.newGame); React owns aria-pressed and
                        disabled — buttons stay disabled until the async mount
                        succeeds and while a run is live, so an eager pre-init
                        click would be silently lost. */}
            <div className="grid grid-cols-3 gap-2">
              {(['easy', 'medium', 'hard'] as const).map(difficulty => (
                <Button
                  key={difficulty}
                  id={`${difficulty}-btn`}
                  variant="outline"
                  size="sm"
                  aria-pressed={snapshot.projected.difficulty === difficulty}
                  disabled={!initialized || running}
                  onClick={() => selectDifficulty(difficulty)}
                  className="mine-grid-difficulty hover-glow-cyan"
                >
                  {capitalize(difficulty)}
                </Button>
              ))}
            </div>
          </Card>

          <Card variant="glass" className="p-6">
            <h3 className="font-mono text-sm tracking-wide text-cetus-accent mb-4">
              ▸ ACTION MODE
            </h3>
            {/* Controlled by the island (HPA-1293): clicks go through the
                        initializer handle; right-click on a cell always flags
                        regardless of this mode. Disabled until the async
                        mount resolves — a pre-init selection would leave Flag
                        visibly chosen while the initializer starts in
                        Reveal. */}
            <div className="flex gap-2">
              <Button
                id="reveal-mode-btn"
                variant="outline"
                size="sm"
                aria-pressed={actionMode === 'reveal'}
                disabled={!initialized}
                onClick={() => switchActionMode('reveal')}
                className="mine-grid-mode hover-glow-cyan"
              >
                Reveal
              </Button>
              <Button
                id="flag-mode-btn"
                variant="outline"
                size="sm"
                aria-pressed={actionMode === 'flag'}
                disabled={!initialized}
                onClick={() => switchActionMode('flag')}
                className="mine-grid-mode hover-glow-cyan"
              >
                Flag
              </Button>
            </div>
            <p className="mt-3 text-xs text-cetus-ink-muted">
              Right-click any cell to flag it regardless of the selected mode.
            </p>
          </Card>

          <Card variant="glass" className="p-6">
            <h3 className="font-mono text-sm tracking-wide text-cetus-accent mb-4">
              ▸ HOW TO PLAY
            </h3>
            <div className="space-y-2 text-sm text-cetus-ink">
              <p>Reveal every safe cell without detonating a mine.</p>
              <p>Use adjacent numbers to locate hidden mines.</p>
              <p>Flag suspected mines with Flag mode or right-click.</p>
            </div>
          </Card>

          <Card variant="glass" className="p-6">
            <h3 className="font-mono text-sm tracking-wide text-cetus-accent mb-4">
              ▸ SCORING
            </h3>
            <div className="space-y-2 text-sm text-cetus-ink">
              <p>Safe cells are worth points when the field is cleared.</p>
              <p>
                Correct flags add bonus points; incorrect flags cost points.
              </p>
              <p>Clear the grid quickly for a larger time bonus.</p>
            </div>
          </Card>
        </>
      }
      overlayProps={{
        open: snapshot.status === 'finished',
        score: snapshot.result?.score ?? 0,
        defaultTitle: overlayTitle,
        onButtonClick: resetRun,
      }}
      finalStats={
        <>
          <div className="text-lg text-cetus-ink">
            Outcome:{' '}
            <span id="final-outcome" className="text-cetus-accent">
              {resultStats ? getOutcomeLabel(resultStats.result) : '—'}
            </span>
          </div>
          <div className="text-lg text-cetus-ink">
            Difficulty:{' '}
            <span id="final-difficulty" className="text-cetus-accent-3">
              {resultStats ? capitalize(resultStats.difficulty) : 'Medium'}
            </span>
          </div>
          <div className="text-lg text-cetus-ink">
            Time:{' '}
            <span id="final-time" className="text-cetus-accent">
              {resultStats ? formatTime(resultStats.timeElapsed) : '00:00'}
            </span>
          </div>
          <div className="text-lg text-cetus-ink">
            Incorrect Flags:{' '}
            <span id="final-incorrect-flags" className="text-cetus-accent-2">
              {resultStats?.incorrectFlagActions ?? 0}
            </span>
          </div>
        </>
      }
    />
  )
}
