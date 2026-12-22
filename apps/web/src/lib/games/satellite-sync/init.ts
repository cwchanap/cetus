import { SatelliteSyncGame } from '@cetus/games/satellite-sync/game'
import {
    setupScene,
    render,
    pointerToSatellite,
    pixelToWorld,
    cleanup as rendererCleanup,
    type RendererState,
} from './renderer'
import { polarToWorld, bearing } from '@cetus/games/satellite-sync/geometry'
import { SATELLITE_SYNC_LEVELS } from '@cetus/games/satellite-sync/levels'
import { saveGameScore } from '@/lib/services/scoreService'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { GameID } from '@cetus/shared/games'
import type { ScoreSubmissionResult } from '@cetus/shared/scores'
import type { SatelliteSyncGameData } from '@cetus/shared/game-data'
import { createRunGuard } from '@cetus/games'
import type { SatelliteSyncCallbacks } from '@cetus/games/satellite-sync/types'

export interface SatelliteSyncHandle {
    start: () => Promise<void>
    stop: () => void
    cleanup: () => void
    getGame: () => SatelliteSyncGame | null
}

/** The Results-sheet stats a finished run reports (HPA-1292). */
export interface SatelliteSyncResultStats {
    targetsLocked: number
    bestCombo: number
    levelReached: number
}

/**
 * How a run finished, for the page's React-owned Results sheet (the
 * Circuit Hacker outcome shape). Emitted once at the end — `saveStatus`
 * pending when the run's score was submitted, ABSENT on non-posting
 * completions (zero-point finish) so the sheet renders no save-status
 * line — and re-emitted once per save settlement with the SAME runToken,
 * so the page can gate superseded runs by token. The outcome carries no
 * side effects — persistence and reward toasts stay owned by the
 * saveGameScore path.
 */
export interface SatelliteSyncRunOutcome {
    completed: boolean
    score: number
    runToken: number
    saveStatus?: 'pending' | 'saved' | 'unconfirmed'
    saveCode?: ScoreSubmissionResult['code']
    resultStats: SatelliteSyncResultStats
}

export interface SatelliteSyncUICallbacks extends SatelliteSyncCallbacks {
    /**
     * The run finished (first emission, then once per save settlement).
     * Display-only; persistence stays inside saveGameScore.
     */
    onRunEnded?: (outcome: SatelliteSyncRunOutcome) => void
}

const KEYBOARD_STEP_DEG = 3
const KEYBOARD_KEYS = new Set(['q', 'ArrowLeft', 'ArrowRight', 'Enter', ' '])

export async function initializeSatelliteSync(
    container: HTMLElement,
    callbacks: SatelliteSyncUICallbacks
): Promise<SatelliteSyncHandle> {
    let game: SatelliteSyncGame | null = null
    let renderer: RendererState | null = null
    let draggingSatId: string | null = null
    let keyboardSelectedId: string | null = null
    let rafId: number | null = null
    let lastFrame = 0
    // PER-HANDLE setup generation (N2): cleanup() invalidates only THIS
    // handle's pending setup — a replacement handle's scene must survive
    // an old handle's late cleanup (the island guarantees per-handle
    // cleanup on unmount, so stale-across-handles needs no shared guard).
    const runGuard = createRunGuard()

    const pointerHandlers: {
        down: ((e: PointerEvent) => void) | null
        move: ((e: PointerEvent) => void) | null
        up: ((e: PointerEvent) => void) | null
    } = { down: null, move: null, up: null }

    const keyboardHandlers: {
        keydown: ((e: KeyboardEvent) => void) | null
    } = { keydown: null }

    const teardownRenderer = (): void => {
        if (rafId !== null) {
            cancelAnimationFrame(rafId)
            rafId = null
        }
        if (renderer) {
            if (pointerHandlers.down) {
                renderer.app.canvas.removeEventListener(
                    'pointerdown',
                    pointerHandlers.down
                )
            }
            if (pointerHandlers.move) {
                window.removeEventListener('pointermove', pointerHandlers.move)
            }
            if (pointerHandlers.up) {
                window.removeEventListener('pointerup', pointerHandlers.up)
            }
            rendererCleanup(renderer)
            renderer = null
        }
        if (keyboardHandlers.keydown) {
            window.removeEventListener('keydown', keyboardHandlers.keydown)
        }
        pointerHandlers.down = null
        pointerHandlers.move = null
        pointerHandlers.up = null
        keyboardHandlers.keydown = null
        keyboardSelectedId = null
        while (container.firstChild) {
            container.removeChild(container.firstChild)
        }
    }

    const loop = (ts: number): void => {
        if (!game || !renderer) {
            return
        }
        if (lastFrame === 0) {
            lastFrame = ts
        }
        const dt = ts - lastFrame
        lastFrame = ts
        game.update(dt)
        const state = game.getState()
        render(renderer, state)
        if (state.status === 'playing') {
            rafId = requestAnimationFrame(loop)
        }
    }

    /**
     * One shared finish path: emit the run outcome (pending when the
     * score will be submitted, absent on a zero-point finish —
     * saveGameScore would no-op anyway) and fire the save. The settlement
     * re-emits the SAME outcome with the SAME runToken plus the final
     * save status — the page gates it (status replacement for the
     * displayed run, records-only refresh for a superseded one).
     */
    const finishRun = (completed: boolean): void => {
        if (!game) {
            return
        }
        const state = game.getState()
        const gameData = game.getGameData()
        const outcome: SatelliteSyncRunOutcome = {
            completed,
            score: state.score,
            runToken: runGuard.current(),
            resultStats: {
                targetsLocked: gameData.totalLocks,
                bestCombo: gameData.maxCombo,
                levelReached: state.levelIndex + 1,
            },
        }
        if (outcome.score <= 0) {
            // Zero-point finish: local Results with no save-status line,
            // zero POSTs.
            callbacks.onRunEnded?.(outcome)
            return
        }
        outcome.saveStatus = 'pending'
        callbacks.onRunEnded?.(outcome)
        void submitScore(outcome, gameData)
    }

    const submitScore = async (
        base: SatelliteSyncRunOutcome,
        gameData: SatelliteSyncGameData
    ): Promise<void> => {
        const runId = runGuard.current()
        const settled = (
            saveStatus: 'saved' | 'unconfirmed',
            saveCode?: ScoreSubmissionResult['code']
        ): void => {
            callbacks.onRunEnded?.({
                ...base,
                saveStatus,
                ...(saveCode ? { saveCode } : {}),
            })
        }
        try {
            await saveGameScore(
                GameID.SATELLITE_SYNC,
                base.score,
                result => {
                    if (result.newAchievements?.length) {
                        window.dispatchEvent(
                            new CustomEvent('achievementsEarned', {
                                detail: {
                                    achievementIds: result.newAchievements,
                                },
                            })
                        )
                    }
                    settled('saved')
                },
                (_error, result) => {
                    // Save failures stay inline in Results (HPA-1292): the
                    // public failure code — UNAUTHENTICATED included —
                    // rides along; there is no second banner path.
                    settled('unconfirmed', result?.code)
                },
                gameData,
                {
                    isStale: () => runGuard.isStale(runId),
                    // Superseded settlement: the stale guard keeps the
                    // rewards above suppressed, but the outcome still
                    // reaches the page (old runToken) so its records
                    // lifecycle can retire/refresh — the page gates it
                    // away from Results.
                    onStaleSettled: ({ success, result }) => {
                        settled(success ? 'saved' : 'unconfirmed', result?.code)
                    },
                }
            )
        } catch {
            // saveGameScore threw: unconfirmed without a code (a throw
            // carries no transport result).
            settled('unconfirmed')
        }
    }

    const start = async (): Promise<void> => {
        runGuard.next()
        // Ownership token (I4): the generation this run belongs to.
        const token = runGuard.current()
        if (game) {
            game.cleanup()
        }
        teardownRenderer()

        const sceneRings = Math.max(...SATELLITE_SYNC_LEVELS.map(l => l.rings))
        const scene = await setupScene(container, sceneRings)
        // cleanup() or a superseding start bumped the generation while the
        // scene was building — destroy the late result and install nothing
        // (no renderer, no game, no listeners, no loop) for a disposed run.
        if (runGuard.isStale(token)) {
            rendererCleanup(scene)
            return
        }
        renderer = scene

        game = new SatelliteSyncGame({
            onGameStart: () => {
                callbacks.onGameStart()
                lastFrame = 0
                rafId = requestAnimationFrame(loop)
            },
            onTimeUpdate: (t: number) => {
                callbacks.onTimeUpdate(t)
            },
            onScoreUpdate: (sc: number) => {
                callbacks.onScoreUpdate(sc)
            },
            onLock: info => callbacks.onLock(info),
            onComboReset: () => callbacks.onComboReset(),
            onLevelClear: level => {
                callbacks.onLevelClear(level)
            },
            onFail: (level, finalScore) => {
                if (rafId !== null) {
                    cancelAnimationFrame(rafId)
                    rafId = null
                }
                callbacks.onFail(level, finalScore)
                finishRun(false)
            },
            onWin: finalScore => {
                if (rafId !== null) {
                    cancelAnimationFrame(rafId)
                    rafId = null
                }
                callbacks.onWin(finalScore)
                finishRun(true)
            },
        })

        const toPointerSat = (event: PointerEvent): string | null => {
            if (!renderer || !game) {
                return null
            }
            const rect = renderer.app.canvas.getBoundingClientRect()
            const scaleX = rect.width / renderer.app.screen.width
            const scaleY = rect.height / renderer.app.screen.height
            const px = (event.clientX - rect.left) / scaleX
            const py = (event.clientY - rect.top) / scaleY
            return pointerToSatellite(
                px,
                py,
                game.getState().satellites,
                renderer.layout
            )
        }

        const aimAngleFromPointer = (
            event: PointerEvent,
            satId: string
        ): number => {
            if (!renderer || !game) {
                return 0
            }
            const rect = renderer.app.canvas.getBoundingClientRect()
            const scaleX = rect.width / renderer.app.screen.width
            const scaleY = rect.height / renderer.app.screen.height
            const px = (event.clientX - rect.left) / scaleX
            const py = (event.clientY - rect.top) / scaleY
            const sat = game.getState().satellites.find(s => s.id === satId)
            if (!sat) {
                return 0
            }
            const satWorld = polarToWorld(sat.ring, sat.angle)
            const pointerWorld = pixelToWorld(px, py, renderer.layout)
            return bearing(satWorld, pointerWorld)
        }

        pointerHandlers.down = (event: PointerEvent) => {
            if (!game || game.getState().status !== 'playing') {
                return
            }
            const satId = toPointerSat(event)
            if (satId) {
                draggingSatId = satId
                game.beginAim(satId)
                game.updateAim(satId, aimAngleFromPointer(event, satId))
            }
        }
        pointerHandlers.move = (event: PointerEvent) => {
            if (!game || !draggingSatId) {
                return
            }
            game.updateAim(
                draggingSatId,
                aimAngleFromPointer(event, draggingSatId)
            )
        }
        pointerHandlers.up = () => {
            if (!game || !draggingSatId) {
                return
            }
            game.endAim(draggingSatId)
            draggingSatId = null
        }

        keyboardHandlers.keydown = (event: KeyboardEvent) => {
            // Modal keyboard guard: an open sheet/reward dialog owns the
            // keyboard — target-lock keys must not commit beneath it.
            if (isGameKeyBlocked(event)) {
                return
            }
            if (!game || game.getState().status !== 'playing') {
                return
            }
            if (draggingSatId || !KEYBOARD_KEYS.has(event.key)) {
                return
            }
            const sats = game.getState().satellites
            if (sats.length === 0) {
                return
            }
            if (event.key === 'q') {
                // Cycle to the next UNLOCKED satellite. Skipping locked
                // satellites prevents q from re-selecting a satellite that
                // already has a locked target — beginAim would unlock it
                // and reset the combo, so a keyboard player could never
                // advance past the first lock.
                const len = sats.length
                const startIdx = sats.findIndex(
                    s => s.id === keyboardSelectedId
                )
                let nextIdx = -1
                for (let i = 1; i <= len; i++) {
                    const candidate = (startIdx + i) % len
                    if (!sats[candidate].lockedTargetId) {
                        nextIdx = candidate
                        break
                    }
                }
                if (nextIdx === -1) {
                    return
                }
                // A satellite will be selected — only now suppress native
                // behavior so we don't block browser shortcuts when no
                // action is possible.
                event.preventDefault()
                const next = sats[nextIdx]
                keyboardSelectedId = next.id
                game.beginAim(next.id)
                game.updateAim(next.id, next.aimAngle)
            } else if (
                event.key === 'ArrowLeft' ||
                event.key === 'ArrowRight'
            ) {
                if (!keyboardSelectedId) {
                    return
                }
                const sat = sats.find(s => s.id === keyboardSelectedId)
                if (!sat) {
                    return
                }
                // An aim adjustment will run — suppress default scrolling.
                event.preventDefault()
                const step =
                    event.key === 'ArrowLeft'
                        ? -KEYBOARD_STEP_DEG
                        : KEYBOARD_STEP_DEG
                const newAim = (sat.aimAngle + step + 360) % 360
                game.updateAim(keyboardSelectedId, newAim)
            } else if (event.key === 'Enter' || event.key === ' ') {
                if (!keyboardSelectedId) {
                    return
                }
                // A lock will commit — suppress default button activation
                // only when we actually consume the key for the game. This
                // keeps the End Game button reachable by keyboard when no
                // satellite is selected.
                event.preventDefault()
                game.endAim(keyboardSelectedId)
                keyboardSelectedId = null
            }
        }

        renderer.app.canvas.addEventListener(
            'pointerdown',
            pointerHandlers.down
        )
        window.addEventListener('pointermove', pointerHandlers.move)
        window.addEventListener('pointerup', pointerHandlers.up)
        window.addEventListener('keydown', keyboardHandlers.keydown)

        game.start()
        render(renderer, game.getState())
    }

    const stop = (): void => {
        if (rafId !== null) {
            cancelAnimationFrame(rafId)
            rafId = null
        }
        game?.stop()
    }

    const cleanup = (): void => {
        // Bump the generation (I4): a start() awaiting its scene belongs
        // to a disposed run and must discard the late result.
        runGuard.next()
        game?.cleanup()
        game = null
        teardownRenderer()
    }

    return { start, stop, cleanup, getGame: () => game }
}
