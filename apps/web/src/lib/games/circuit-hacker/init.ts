// src/lib/games/circuit-hacker/init.ts
import { CircuitHackerGame } from '@cetus/games/circuit-hacker/game'
import {
    setupPixiJS,
    renderGrid,
    pointerToCell,
    cleanup as rendererCleanup,
    type RendererState,
} from './renderer'
import { DIFFICULTY_CONFIGS } from '@cetus/games/circuit-hacker/utils'
import type {
    Difficulty,
    CircuitHackerStats,
    RunEndReason,
} from '@cetus/games/circuit-hacker/types'
import { saveGameScore } from '@/lib/services/scoreService'
import type { ScoreSubmissionResult } from '@cetus/shared/scores'
import { GameID } from '@cetus/shared/games'
import { createRunGuard } from '@cetus/games'

// Module-scope guard so a second init call invalidates pending callbacks
// from a prior instance (e.g., view-transition remount without cleanup).
// This is the persistence/reward guard: advanced on every start() and in
// cleanup(), never on the page's Play again/idle — a save landing while
// the next Start sheet is open still delivers its reward toasts, while a
// save from a superseded/disposed run is stale and reports no rewards.
// Its settlement is still reported (onStaleSettled below) so the page's
// records lifecycle can retire/refresh the superseded run's pending save.
const runGuard = createRunGuard()

export const CELL_SIZE = 48

export interface CircuitHackerUICallbacks {
    onTimeUpdate: (timeRemaining: number) => void
    onRotation: (rotationsUsed: number) => void
    onStart: () => void
    onEnd: (stats: CircuitHackerStats, outcome: CircuitHackerEndOutcome) => void
}

/**
 * How the run ended, for the page's React-owned overlay: the headline the
 * legacy route rendered plus the fail reason (absent when solved). A
 * qualifying solved run publishes `saveStatus: 'pending'` immediately and
 * replaces it in place with 'saved' / 'unconfirmed' (+ `saveCode` when the
 * transport reported one) when the real saveGameScore callbacks land;
 * `saved` is never inferred from the save promise resolving. `runToken`
 * (the runGuard id of the originating run) lets the page ignore outcomes
 * from a superseded run. The result carries no side effects — persistence
 * and reward toasts stay owned by the saveGameScore path below.
 */
export interface CircuitHackerEndOutcome {
    title: string
    reason?: RunEndReason
    saveStatus?: 'pending' | 'saved' | 'unconfirmed'
    saveCode?: ScoreSubmissionResult['code']
    runToken: number
}

/** Minimal structural view of the Pixi application ticker (debug/E2E). */
export interface CircuitHackerTicker {
    started: boolean
    start(): void
    stop(): void
    add(listener: () => void): void
    remove(listener: () => void): void
}

export interface CircuitHackerHandle {
    start: (difficulty: Difficulty) => Promise<void>
    stop: () => void
    cleanup: () => void
    getGame: () => CircuitHackerGame | null
    /** Debug/test access to the Pixi app ticker (the E2E render-loop probe
     * counts ITS frames, not arbitrary rAF callbacks). */
    getAppTicker: () => CircuitHackerTicker | null
}

export async function initializeCircuitHackerGame(
    container: HTMLElement,
    callbacks: CircuitHackerUICallbacks
): Promise<CircuitHackerHandle> {
    let game: CircuitHackerGame | null = null
    let renderer: RendererState | null = null
    let pointerHandler: ((event: PointerEvent) => void) | null = null
    // True between a start() call and its setup settling; a second start()
    // in that window is rejected instead of interleaving two renderers.
    let startInFlight = false
    runGuard.next()

    const teardownRenderer = () => {
        if (renderer && pointerHandler) {
            renderer.app.canvas.removeEventListener(
                'pointerdown',
                pointerHandler
            )
        }
        if (renderer) {
            rendererCleanup(renderer)
            renderer = null
        }
        pointerHandler = null
        while (container.firstChild) {
            container.removeChild(container.firstChild)
        }
    }

    const render = () => {
        if (renderer && game) {
            renderGrid(renderer, game.getState(), CELL_SIZE)
        }
    }

    const start = async (difficulty: Difficulty): Promise<void> => {
        if (startInFlight) {
            throw new Error('Circuit Hacker start is already in progress')
        }
        startInFlight = true
        try {
            const startToken = runGuard.next()
            if (game) {
                game.cleanup()
            }
            teardownRenderer()

            const tier = DIFFICULTY_CONFIGS[difficulty]
            renderer = await setupPixiJS(
                container,
                tier.rows,
                tier.cols,
                CELL_SIZE
            )

            // cleanup() (or a superseding init) advanced the guard while
            // Pixi was initializing: destroy the late renderer instead of
            // leaking a live canvas, a countdown timer and callbacks on a
            // disposed caller.
            if (runGuard.isStale(startToken)) {
                teardownRenderer()
                return
            }

            game = new CircuitHackerGame(
                { difficulty, cellSize: CELL_SIZE },
                {
                    onGameStart: () => {
                        // First render BEFORE `started` is published below
                        // (C2): a throwing render propagates out of
                        // startGame() → start() rejects → the island keeps
                        // the Start sheet with its Retry.
                        render()
                    },
                    onTimeUpdate: (t: number) => callbacks.onTimeUpdate(t),
                    onRotation: n => {
                        callbacks.onRotation(n)
                        render()
                    },
                    onSolved: async (finalScore, stats) => {
                        render()
                        const runToken = runGuard.current()
                        // Non-qualifying solve (zero score): the display
                        // result carries no save status and nothing is
                        // submitted (saveGameScore would no-op anyway).
                        if (finalScore <= 0) {
                            callbacks.onEnd(stats, {
                                title: 'CIRCUIT POWERED!',
                                runToken,
                            })
                            return
                        }
                        // Publish the finished result immediately; the save
                        // callbacks below replace THIS result (same stats,
                        // title and runToken). 'saved' only ever arrives
                        // from the success callback — the save promise
                        // resolving is void and proves nothing.
                        callbacks.onEnd(stats, {
                            title: 'CIRCUIT POWERED!',
                            saveStatus: 'pending',
                            runToken,
                        })
                        try {
                            await saveGameScore(
                                GameID.CIRCUIT_HACKER,
                                finalScore,
                                result => {
                                    if (result.newAchievements?.length) {
                                        window.dispatchEvent(
                                            new CustomEvent(
                                                'achievementsEarned',
                                                {
                                                    detail: {
                                                        achievementIds:
                                                            result.newAchievements,
                                                    },
                                                }
                                            )
                                        )
                                    }
                                    callbacks.onEnd(stats, {
                                        title: 'CIRCUIT POWERED!',
                                        saveStatus: 'saved',
                                        runToken,
                                    })
                                },
                                (_error, result) => {
                                    // Display-only unconfirmed status; the
                                    // public failure code (e.g.
                                    // UNAUTHENTICATED) rides along when the
                                    // transport reported one. Save failures
                                    // never go through a fatal error channel.
                                    callbacks.onEnd(stats, {
                                        title: 'CIRCUIT POWERED!',
                                        saveStatus: 'unconfirmed',
                                        ...(result?.code
                                            ? { saveCode: result.code }
                                            : {}),
                                        runToken,
                                    })
                                },
                                {
                                    difficulty: stats.difficulty,
                                    secondsRemaining: stats.secondsRemaining,
                                    rotationsUsed: stats.rotationsUsed,
                                    solved: stats.solved,
                                },
                                {
                                    isStale: () => runGuard.isStale(runToken),
                                    // Superseded settlement: the stale guard
                                    // keeps the rewards above suppressed, but
                                    // the outcome still reaches the page
                                    // through onEnd (old runToken) so its
                                    // records lifecycle can retire/refresh —
                                    // the page gates it away from Results.
                                    onStaleSettled: ({ success, result }) => {
                                        callbacks.onEnd(stats, {
                                            title: 'CIRCUIT POWERED!',
                                            saveStatus: success
                                                ? 'saved'
                                                : 'unconfirmed',
                                            ...(result?.code
                                                ? { saveCode: result.code }
                                                : {}),
                                            runToken,
                                        })
                                    },
                                }
                            )
                        } catch {
                            // saveGameScore threw: unconfirmed without a
                            // code (a throw carries no transport result).
                            callbacks.onEnd(stats, {
                                title: 'CIRCUIT POWERED!',
                                saveStatus: 'unconfirmed',
                                runToken,
                            })
                        }
                    },
                    onFail: (stats, reason) => {
                        render()
                        callbacks.onEnd(stats, {
                            title:
                                reason === 'manual'
                                    ? 'GAME OVER'
                                    : "TIME'S UP!",
                            reason,
                            runToken: runGuard.current(),
                        })
                    },
                }
            )

            pointerHandler = (event: PointerEvent) => {
                if (!renderer || !game) {
                    /* c8 ignore start -- defensive: listener is removed before
                       renderer/game are nulled, so this guard is never reached
                       in normal flow */
                    return
                }
                /* c8 ignore end */
                const canvas = renderer.app.canvas
                const rect = canvas.getBoundingClientRect()
                // The canvas paints a 2px border (setupPixiJS, inline
                // style): the bounding rect is the border box, while taps
                // land in the content box it surrounds. Offset by the
                // rendered border widths (setupPixiJS always sets them
                // inline, so the longhands are authoritative) and scale
                // against the drawable area, clamping border-adjacent taps
                // into the edge cells.
                const style = canvas.style
                const borderLeft = parseFloat(style.borderLeftWidth) || 0
                const borderTop = parseFloat(style.borderTopWidth) || 0
                const borderRight = parseFloat(style.borderRightWidth) || 0
                const borderBottom = parseFloat(style.borderBottomWidth) || 0
                const scaleX =
                    (rect.width - borderLeft - borderRight || 1) /
                    (tier.cols * CELL_SIZE)
                const scaleY =
                    (rect.height - borderTop - borderBottom || 1) /
                    (tier.rows * CELL_SIZE)
                const x = Math.min(
                    Math.max(
                        (event.clientX - rect.left - borderLeft) / scaleX,
                        0
                    ),
                    tier.cols * CELL_SIZE - 1
                )
                const y = Math.min(
                    Math.max(
                        (event.clientY - rect.top - borderTop) / scaleY,
                        0
                    ),
                    tier.rows * CELL_SIZE - 1
                )
                const cell = pointerToCell(
                    x,
                    y,
                    CELL_SIZE,
                    tier.rows,
                    tier.cols
                )
                if (cell) {
                    game.rotateTile(cell.row, cell.col)
                }
            }
            renderer.app.canvas.addEventListener('pointerdown', pointerHandler)

            game.startGame()
            // C2: `started` only after the model has ACTUALLY started —
            // startGame() (with its first render via onGameStart) already
            // ran, so every throwing step above rejects start() and keeps
            // the Start sheet with its actionable Retry; `started` is only
            // ever sent for a run whose board painted.
            callbacks.onStart()
        } catch (error) {
            // A throw after setupPixiJS (the first render, a timer tick
            // callback, onStart, …) must not leave a live countdown timer
            // or an orphaned canvas/pointer handler ticking behind the
            // Start sheet: tear the half-started run down, then rethrow so
            // the island keeps its Retry.
            game?.cleanup()
            game = null
            teardownRenderer()
            throw error
        } finally {
            startInFlight = false
        }
    }

    const stop = () => {
        game?.stopGame()
    }

    const cleanup = () => {
        // Advance the guard: a disposed instance's late save callbacks are
        // stale, so they deliver no rewards (the records-only settlement
        // still reports, but the disposed page gates it away).
        runGuard.next()
        game?.cleanup()
        game = null
        teardownRenderer()
    }

    return {
        start,
        stop,
        cleanup,
        getGame: () => game,
        getAppTicker: () => renderer?.app.ticker ?? null,
    }
}
