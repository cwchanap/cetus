import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AchievementRarity } from '@cetus/shared/achievements'
import { initializeSatelliteSync, type SatelliteSyncHandle } from './init'

/** Lock target 0 through the game instance so the run carries a positive
 * score (eligibility gate for every submission assertion). */
function lockFirstTarget(handle: SatelliteSyncHandle): void {
    const game = handle.getGame()
    if (!game) {
        throw new Error('satellite-sync game missing')
    }
    game.update(0)
    game.beginAim('sat-0')
    game.aimAtTarget('sat-0', 'target-0')
    game.endAim('sat-0')
    expect(game.getState().targets[0].locked).toBe(true)
}

interface MockSatelliteApplication {
    canvas: HTMLCanvasElement
    screen: { width: number; height: number }
    init: ReturnType<typeof vi.fn>
    stage: { addChild: ReturnType<typeof vi.fn> }
    destroy: ReturnType<typeof vi.fn>
}

const pixiMock = vi.hoisted(() => ({
    applications: [] as MockSatelliteApplication[],
    initPromises: [] as Promise<void>[],
}))

vi.mock('pixi.js', () => ({
    Application: vi.fn(function () {
        const canvas = document.createElement('canvas')
        const app: MockSatelliteApplication = {
            canvas,
            screen: { width: 520, height: 520 },
            init: vi.fn(
                () => pixiMock.initPromises.shift() ?? Promise.resolve()
            ),
            stage: { addChild: vi.fn() },
            destroy: vi.fn(() => {
                canvas.remove()
            }),
        }
        pixiMock.applications.push(app)
        return app
    }),
    Graphics: vi.fn(function (this: unknown) {
        return {
            clear: vi.fn(),
            circle: vi.fn().mockReturnThis(),
            moveTo: vi.fn().mockReturnThis(),
            lineTo: vi.fn().mockReturnThis(),
            stroke: vi.fn().mockReturnThis(),
            fill: vi.fn().mockReturnThis(),
            destroy: vi.fn(),
        }
    }),
}))

vi.mock('@/lib/services/scoreService', () => ({
    submitScore: vi
        .fn()
        .mockResolvedValue({ success: true, newAchievements: [] }),
    saveGameScore: vi.fn(
        (
            _id: unknown,
            _score: unknown,
            onSuccess?: (r: { newAchievements?: string[] }) => void
        ) => {
            onSuccess?.({ newAchievements: [] })
            return Promise.resolve()
        }
    ),
}))

function setupDom(): HTMLElement {
    // The initializer no longer owns any HUD/overlay/button DOM (HPA-393):
    // the React island renders those nodes and the init callbacks drive
    // them. Only the Pixi board host remains.
    document.body.innerHTML = `<div id="game-canvas-container"></div>`
    return document.getElementById('game-canvas-container')!
}

describe('initializeSatelliteSync', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        pixiMock.applications.length = 0
        pixiMock.initPromises.length = 0
    })

    afterEach(() => {
        vi.clearAllTimers()
        vi.useRealTimers()
        vi.clearAllMocks()
    })

    it('returns a handle with start/stop/cleanup/getGame', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
        })
        expect(typeof handle.start).toBe('function')
        expect(typeof handle.stop).toBe('function')
        expect(typeof handle.cleanup).toBe('function')
        expect(typeof handle.getGame).toBe('function')
        handle.cleanup()
    })

    // Shared callback bundle for the ownership tests.
    const baseCallbacks = () => ({
        onGameStart: vi.fn(),
        onTimeUpdate: vi.fn(),
        onScoreUpdate: vi.fn(),
        onLock: vi.fn(),
        onComboReset: vi.fn(),
        onLevelClear: vi.fn(),
        onFail: vi.fn(),
        onWin: vi.fn(),
    })

    // I4: async renderer setup must not outlive cleanup — a scene resolved
    // after cleanup belongs to a disposed run: destroy it, install nothing
    // (no game, no listeners, no loop).
    it('discards a scene resolved after cleanup', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())

        let resolveInit!: () => void
        const pendingInit = new Promise<void>(resolve => {
            resolveInit = resolve
        })
        pixiMock.initPromises.push(pendingInit)

        const startPromise = handle.start()
        const app = pixiMock.applications[0]
        handle.cleanup()
        resolveInit()
        await pendingInit
        await startPromise.catch(() => {})

        // The late scene was destroyed; no game was created and no
        // keydown listener was wired for the disposed run.
        expect(app.destroy).toHaveBeenCalled()
        expect(handle.getGame()).toBeNull()
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })
        )
        expect(handle.getGame()).toBeNull()
    })

    // I4: a superseded start's late scene is discarded — only the
    // superseding run may own a renderer/game/loop.
    it("discards a superseded start's late scene", async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())

        let resolveFirst!: () => void
        const pendingFirst = new Promise<void>(resolve => {
            resolveFirst = resolve
        })
        pixiMock.initPromises.push(pendingFirst)

        const first = handle.start()
        const staleApp = pixiMock.applications[0]
        // The superseding start bumps the generation and completes with
        // the default (resolved) init.
        await handle.start()
        const liveApp = pixiMock.applications[1]
        expect(liveApp).toBeDefined()
        expect(liveApp.canvas).not.toBe(staleApp.canvas)
        resolveFirst()
        await pendingFirst
        await first.catch(() => {})

        // The late scene was destroyed; the LIVE run owns game + loop.
        expect(staleApp.destroy).toHaveBeenCalled()
        expect(liveApp.destroy).not.toHaveBeenCalled()
        expect(liveApp.canvas.isConnected).toBe(true)
        expect(handle.getGame()).not.toBeNull()
        expect(handle.getGame()?.getState().status).toBe('playing')
        handle.cleanup()
    })

    // N2: the setup generation is PER HANDLE — old handle A's cleanup may
    // not invalidate replacement handle B's pending setup (B used to
    // destroy its own valid scene when A's cleanup ran late).
    it("another handle's cleanup does not invalidate this handle's pending setup", async () => {
        const container = setupDom()
        const handleA = await initializeSatelliteSync(
            container,
            baseCallbacks()
        )
        const handleB = await initializeSatelliteSync(
            container,
            baseCallbacks()
        )
        let resolveA!: () => void
        let resolveB!: () => void
        const pendingA = new Promise<void>(resolve => {
            resolveA = resolve
        })
        const pendingB = new Promise<void>(resolve => {
            resolveB = resolve
        })
        pixiMock.initPromises.push(pendingA, pendingB)

        const startA = handleA.start()
        const startB = handleB.start()
        const staleApp = pixiMock.applications[0]
        const liveApp = pixiMock.applications[1]
        expect(liveApp).toBeDefined()
        expect(liveApp.canvas).not.toBe(staleApp.canvas)

        // Old handle A is cleaned up while BOTH setups are pending.
        handleA.cleanup()

        // B's setup resolves after A's cleanup — B's game must be live.
        resolveB()
        await pendingB
        await startB
        expect(handleB.getGame()).not.toBeNull()
        expect(handleB.getGame()?.getState().status).toBe('playing')

        // A's late scene resolves afterwards — discarded, B untouched.
        resolveA()
        await pendingA
        await startA
        expect(staleApp.destroy).toHaveBeenCalled()
        expect(liveApp.destroy).not.toHaveBeenCalled()
        expect(liveApp.canvas.isConnected).toBe(true)
        expect(handleB.getGame()).not.toBeNull()
        expect(handleB.getGame()?.getState().status).toBe('playing')
        handleB.cleanup()
    })

    // N2: old handle A's cleanup owns no canvas while its setup is still
    // pending, so it must not clear replacement handle B's mounted canvas.
    it("another handle's cleanup does not remove this handle's mounted canvas", async () => {
        const container = setupDom()
        const handleA = await initializeSatelliteSync(
            container,
            baseCallbacks()
        )
        const handleB = await initializeSatelliteSync(
            container,
            baseCallbacks()
        )
        let resolveA!: () => void
        let resolveB!: () => void
        const pendingA = new Promise<void>(resolve => {
            resolveA = resolve
        })
        const pendingB = new Promise<void>(resolve => {
            resolveB = resolve
        })
        pixiMock.initPromises.push(pendingA, pendingB)

        const startA = handleA.start()
        const startB = handleB.start()
        const staleApp = pixiMock.applications[0]
        const liveApp = pixiMock.applications[1]

        // B resolves and mounts first; only then does the old handle clean up.
        resolveB()
        await startB
        expect(liveApp.canvas.isConnected).toBe(true)
        expect(handleB.getGame()?.getState().status).toBe('playing')

        handleA.cleanup()
        expect(liveApp.canvas.isConnected).toBe(true)
        expect(liveApp.destroy).not.toHaveBeenCalled()
        expect(handleB.getGame()?.getState().status).toBe('playing')

        // A's late scene is still destroyed when it resolves.
        resolveA()
        await startA
        expect(staleApp.destroy).toHaveBeenCalled()
        expect(liveApp.canvas.isConnected).toBe(true)
        handleB.cleanup()
    })

    it('starts the game and forwards the level time budget via onTimeUpdate', async () => {
        const container = setupDom()
        const onTimeUpdate = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate,
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
        })
        await handle.start()
        expect(onTimeUpdate).toHaveBeenCalledWith(60)
        handle.cleanup()
    })

    it('reports a zero-point timeout as a local outcome with no submission', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const onFail = vi.fn()
        const onRunEnded = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail,
            onWin: vi.fn(),
            onRunEnded,
        })
        await handle.start()
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        expect(onFail).toHaveBeenCalledTimes(1)
        expect(onRunEnded).toHaveBeenCalledTimes(1)
        const outcome = onRunEnded.mock.calls[0][0] as {
            completed: boolean
            score: number
            runToken: number
            saveStatus?: string
            resultStats: {
                targetsLocked: number
                bestCombo: number
                levelReached: number
            }
        }
        expect(outcome.completed).toBe(false)
        expect(outcome.score).toBe(0)
        expect(outcome.saveStatus).toBeUndefined()
        expect(outcome.resultStats).toEqual({
            targetsLocked: 0,
            bestCombo: 0,
            levelReached: 1,
        })
        expect(saveGameScore).not.toHaveBeenCalled()
        handle.cleanup()
    })

    it('an eligible finish submits once: pending outcome settles saved on the same run token', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const onFail = vi.fn()
        const onRunEnded = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail,
            onWin: vi.fn(),
            onRunEnded,
        })
        await handle.start()
        lockFirstTarget(handle)
        expect(handle.getGame()?.getState().score).toBeGreaterThan(0)
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        expect(onFail).toHaveBeenCalledTimes(1)
        // Pending first, then the settlement — same run token.
        expect(onRunEnded).toHaveBeenCalledTimes(2)
        const [first, second] = onRunEnded.mock.calls.map(
            call =>
                call[0] as {
                    score: number
                    runToken: number
                    saveStatus?: string
                    resultStats: {
                        targetsLocked: number
                        bestCombo: number
                        levelReached: number
                    }
                }
        )
        expect(first.saveStatus).toBe('pending')
        expect(first.resultStats).toEqual({
            targetsLocked: 1,
            bestCombo: 1,
            levelReached: 1,
        })
        expect(second.saveStatus).toBe('saved')
        expect(second.runToken).toBe(first.runToken)
        expect(saveGameScore).toHaveBeenCalledTimes(1)
        handle.cleanup()
    })

    it('stop() fires no end outcome and never submits (manual stop posts nothing)', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const onRunEnded = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
            onRunEnded,
        })
        await handle.start()
        // Score the run first so a submit-on-stop bug cannot hide behind a
        // zero score.
        lockFirstTarget(handle)
        expect(handle.getGame()?.getState().score).toBeGreaterThan(0)
        handle.stop()
        await Promise.resolve()
        expect(onRunEnded).not.toHaveBeenCalled()
        expect(saveGameScore).not.toHaveBeenCalled()
        expect(handle.getGame()?.getState().status).toBe('idle')
        handle.cleanup()
    })

    it('passes an isStale option that flips to true after a new run starts', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
        })
        await handle.start()
        lockFirstTarget(handle)
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()

        expect(saveGameScore).toHaveBeenCalledTimes(1)
        const opts = vi.mocked(saveGameScore).mock.calls[0][5] as
            { isStale: () => boolean } | undefined
        expect(opts?.isStale).toBeTypeOf('function')
        expect(opts!.isStale()).toBe(false)

        await handle.start()
        expect(opts!.isStale()).toBe(true)
        handle.cleanup()
    })

    it('settles a save failure inline as unconfirmed with the transport code', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const onRunEnded = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
            onRunEnded,
        })
        vi.mocked(saveGameScore).mockImplementationOnce(
            (_id, _score, _onSuccess, onErrorCb) => {
                onErrorCb?.('Not signed in', {
                    success: false,
                    code: 'UNAUTHENTICATED',
                } as never)
                return Promise.resolve()
            }
        )
        await handle.start()
        lockFirstTarget(handle)
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        const [first, second] = onRunEnded.mock.calls.map(
            call =>
                call[0] as {
                    runToken: number
                    saveStatus?: string
                    saveCode?: string
                }
        )
        expect(first.saveStatus).toBe('pending')
        expect(second.saveStatus).toBe('unconfirmed')
        expect(second.saveCode).toBe('UNAUTHENTICATED')
        expect(second.runToken).toBe(first.runToken)
        handle.cleanup()
    })

    it('re-emits a superseded save settlement with the old run token', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const onRunEnded = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
            onRunEnded,
        })
        const captured: {
            opts: {
                onStaleSettled: (s: {
                    success: boolean
                    result?: unknown
                }) => void
            } | null
        } = { opts: null }
        vi.mocked(saveGameScore).mockImplementationOnce(
            (_id, _score, _onSuccess, _onError, _data, options) => {
                // Capture the stale hook — the save settles only later.
                captured.opts = options as NonNullable<typeof captured.opts>
                return Promise.resolve()
            }
        )
        await handle.start()
        lockFirstTarget(handle)
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        expect(onRunEnded).toHaveBeenCalledTimes(1)
        const pendingToken = (
            onRunEnded.mock.calls[0][0] as { runToken: number }
        ).runToken

        // A new run supersedes the pending save, then the late settlement
        // lands: it must reach onRunEnded with the OLD run token so the
        // page can gate it away from Results and refresh Records.
        await handle.start()
        const staleOpts = captured.opts
        if (!staleOpts) {
            throw new Error('save options were not captured')
        }
        staleOpts.onStaleSettled({ success: true })
        expect(onRunEnded).toHaveBeenCalledTimes(2)
        const settled = onRunEnded.mock.calls[1][0] as {
            runToken: number
            saveStatus?: string
        }
        expect(settled.runToken).toBe(pendingToken)
        expect(settled.saveStatus).toBe('saved')
        handle.cleanup()
    })

    it('survives a double start without throwing', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
        })
        await handle.start()
        await handle.start()
        handle.cleanup()
    })

    it('reports the cleared level after solving level 1', async () => {
        const container = setupDom()
        const onLevelClear = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear,
            onFail: vi.fn(),
            onWin: vi.fn(),
        })
        await handle.start()
        const game = handle.getGame()!
        // Greedily clear level 1: for each target, try free satellites
        // until one locks it.
        game.update(0)
        const targetIds = game.getState().targets.map(t => t.id)
        for (const targetId of targetIds) {
            if (game.getState().targets.find(t => t.id === targetId)!.locked) {
                continue
            }
            for (const sat of game.getState().satellites) {
                if (sat.lockedTargetId) {
                    continue
                }
                game.beginAim(sat.id)
                game.aimAtTarget(sat.id, targetId)
                game.endAim(sat.id)
                if (
                    game.getState().targets.find(t => t.id === targetId)!.locked
                ) {
                    break
                }
            }
        }
        expect(onLevelClear).toHaveBeenCalledWith(1)
        handle.cleanup()
    })
})

describe('initializeSatelliteSync interaction wiring', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        pixiMock.applications.length = 0
        pixiMock.initPromises.length = 0
    })

    afterEach(() => {
        vi.clearAllTimers()
        vi.useRealTimers()
        vi.clearAllMocks()
        // Keep failing assertions from leaking toast spies into siblings.
        delete window.showAchievementAward
        delete window.showChallengeComplete
    })

    function baseCallbacks() {
        return {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
        }
    }

    // The mocked PixiJS canvas has default dimensions; stub its bounding rect
    // and intrinsic size so pointer-to-satellite math resolves to real coords.
    function prepCanvas(container: HTMLElement): HTMLCanvasElement {
        const canvas = container.querySelector('canvas') as HTMLCanvasElement
        canvas.width = 520
        canvas.height = 520
        canvas.getBoundingClientRect = () =>
            ({
                left: 0,
                top: 0,
                width: 520,
                height: 520,
                right: 520,
                bottom: 520,
                x: 0,
                y: 0,
            }) as DOMRect
        return canvas
    }

    // Pixel coordinates of a point that grabs satellite 0 (ring 0, angle 0)
    // AND aims it toward target 0 (ring 1, angle 60). We nudge 0.2 world
    // units from the satellite along the bearing to the target so the aim
    // angle lands within the 8° snap threshold.
    function grabAndAimPixel(): { x: number; y: number } {
        // layout = buildLayout(520,520,3): scale = 520*0.42 / ringRadius(2)
        // ringRadius(2) = 0.8 + 2*0.55 = 1.9; scale = 218.4/1.9 ≈ 114.947
        const scale = (520 * 0.42) / 1.9
        const cx = 260
        const cy = 260
        // sat-0 world = { 0, -0.8 }; nudge toward target-0 bearing (~84°).
        const wx = 0.199
        const wy = -0.779
        return { x: cx + wx * scale, y: cy + wy * scale }
    }

    it('stop() cancels the raf loop and stops the game without throwing', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        expect(handle.getGame()?.getState().status).toBe('playing')
        expect(() => handle.stop()).not.toThrow()
        expect(handle.getGame()?.getState().status).toBe('idle')
        handle.cleanup()
    })

    it('pointer down/move/up drive beginAim/updateAim/endAim on the game', async () => {
        const container = setupDom()
        const onLock = vi.fn()
        const cbs = baseCallbacks()
        cbs.onLock = onLock
        const handle = await initializeSatelliteSync(container, cbs)
        await handle.start()
        const canvas = prepCanvas(container)
        const game = handle.getGame()!
        game.update(0)
        const { x, y } = grabAndAimPixel()

        // pointerdown grabs satellite 0 and aims at target 0 -> snap candidate.
        canvas.dispatchEvent(
            new MouseEvent('pointerdown', { clientX: x, clientY: y })
        )
        expect(game.getState().satellites[0].snapCandidateId).toBe('target-0')

        // pointermove -> updateAim with a new angle (nudge further right).
        window.dispatchEvent(
            new MouseEvent('pointermove', { clientX: x + 5, clientY: y })
        )

        // pointerup -> endAim commits the lock and clears the snap candidate.
        window.dispatchEvent(new MouseEvent('pointerup', {}))
        expect(game.getState().satellites[0].snapCandidateId).toBeNull()
        expect(game.getState().targets[0].locked).toBe(true)
        handle.cleanup()
    })

    it('pointermove/up are no-ops when no satellite is being dragged', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        prepCanvas(container)
        // No prior pointerdown — these should not throw or mutate state.
        window.dispatchEvent(
            new MouseEvent('pointermove', { clientX: 10, clientY: 10 })
        )
        window.dispatchEvent(new MouseEvent('pointerup', {}))
        expect(
            handle.getGame()?.getState().satellites[0].lockedTargetId
        ).toBeNull()
        handle.cleanup()
    })

    it('pointerdown is ignored when the game is not playing', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        const canvas = prepCanvas(container)
        const { x, y } = grabAndAimPixel()
        // Stop the game -> status idle. The pointerdown handler must bail out.
        handle.stop()
        const lockedBefore = handle.getGame()?.getState().targets[0].locked
        expect(() =>
            canvas.dispatchEvent(
                new MouseEvent('pointerdown', { clientX: x, clientY: y })
            )
        ).not.toThrow()
        expect(handle.getGame()?.getState().targets[0].locked).toBe(
            lockedBefore
        )
        handle.cleanup()
    })

    it('keyboard q selects a satellite and arrows adjust the aim', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        prepCanvas(container)
        const game = handle.getGame()!
        game.update(0)
        // Pre-aim satellite 0 at target 0 so q's updateAim re-snaps to it.
        game.aimAtTarget('sat-0', 'target-0')
        expect(game.getState().satellites[0].snapCandidateId).toBe('target-0')

        // q selects the first satellite -> beginAim + updateAim (re-snap).
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        expect(game.getState().satellites[0].snapCandidateId).toBe('target-0')

        const aimBefore = game.getState().satellites[0].aimAngle
        // ArrowRight nudges the aim by +3deg (still within snap threshold).
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight' })
        )
        expect(game.getState().satellites[0].aimAngle).toBe(
            (aimBefore + 3 + 360) % 360
        )
        // ArrowLeft nudges by -3deg (back to the original aim).
        const aimAfterRight = game.getState().satellites[0].aimAngle
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
        expect(game.getState().satellites[0].aimAngle).toBe(
            (aimAfterRight - 3 + 360) % 360
        )

        // Enter commits the aim (endAim) and clears the keyboard selection.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
        expect(game.getState().satellites[0].snapCandidateId).toBeNull()
        expect(game.getState().targets[0].locked).toBe(true)
        handle.cleanup()
    })

    it('keyboard q cycles to the next satellite on repeated presses without committing', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        prepCanvas(container)
        const game = handle.getGame()!
        game.update(0)
        // Pre-aim satellite 0 at target 0 so q's updateAim re-snaps to it.
        game.aimAtTarget('sat-0', 'target-0')

        // First q selects satellite 0.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        expect(game.getState().satellites[0].snapCandidateId).toBe('target-0')
        // Second q cycles to the next satellite. Per the how-to-play spec,
        // only Enter/Space commit a lock — q must NOT call endAim.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        expect(game.getState().targets[0].locked).toBe(false)
        expect(game.getState().satellites[0].snapCandidateId).toBe('target-0')
        // Selection moved away from satellite 0: arrow keys now adjust the
        // next satellite, so satellite 0's aim must not change.
        const aimBefore = game.getState().satellites[0].aimAngle
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight' })
        )
        expect(game.getState().satellites[0].aimAngle).toBe(aimBefore)
        handle.cleanup()
    })

    it('keyboard q after a lock skips the locked satellite and does not unlock it', async () => {
        const container = setupDom()
        const onComboReset = vi.fn()
        const cbs = baseCallbacks()
        cbs.onComboReset = onComboReset
        const handle = await initializeSatelliteSync(container, cbs)
        await handle.start()
        prepCanvas(container)
        const game = handle.getGame()!
        game.update(0)
        // Pre-aim satellite 0 at target 0 so q's updateAim re-snaps to it.
        game.aimAtTarget('sat-0', 'target-0')

        // q selects satellite 0, Enter commits the lock.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
        expect(game.getState().targets[0].locked).toBe(true)
        const comboResetsBefore = onComboReset.mock.calls.length

        // q again must NOT re-select the locked satellite 0 (which would
        // unlock target-0 and reset the combo). It should advance to the
        // next unlocked satellite so the keyboard player can make progress.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        expect(game.getState().targets[0].locked).toBe(true)
        expect(game.getState().satellites[0].lockedTargetId).toBe('target-0')
        expect(onComboReset.mock.calls.length).toBe(comboResetsBefore)
        // Selection moved past satellite 0.
        expect(game.getState().satellites[0].snapCandidateId).toBeNull()
        handle.cleanup()
    })

    it('arrow keys and Enter are no-ops when no satellite is keyboard-selected', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        prepCanvas(container)
        const game = handle.getGame()!
        game.update(0)
        const aimBefore = game.getState().satellites[0].aimAngle

        // No q yet — arrows and Enter should bail out without mutating.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight' })
        )
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
        expect(game.getState().satellites[0].aimAngle).toBe(aimBefore)
        handle.cleanup()
    })

    it('does not suppress default when no game action will run, but does when one executes', async () => {
        // Guards accessibility: Enter/Space/arrows must fall through to the
        // browser (e.g. to activate a focused End Game button) when no
        // satellite is selected, and only preventDefault once a game action
        // is actually consumed.
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        prepCanvas(container)
        const game = handle.getGame()!
        game.update(0)

        const unselectedEnter = new KeyboardEvent('keydown', {
            key: 'Enter',
            cancelable: true,
        })
        const unselectedSpace = new KeyboardEvent('keydown', {
            key: ' ',
            cancelable: true,
        })
        const unselectedArrow = new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            cancelable: true,
        })
        window.dispatchEvent(unselectedEnter)
        window.dispatchEvent(unselectedSpace)
        window.dispatchEvent(unselectedArrow)
        expect(unselectedEnter.defaultPrevented).toBe(false)
        expect(unselectedSpace.defaultPrevented).toBe(false)
        expect(unselectedArrow.defaultPrevented).toBe(false)

        // q selects a satellite -> action executes -> default IS suppressed.
        const selectKey = new KeyboardEvent('keydown', {
            key: 'q',
            cancelable: true,
        })
        window.dispatchEvent(selectKey)
        expect(selectKey.defaultPrevented).toBe(true)

        // Arrow + Enter now act on the selected satellite -> suppressed.
        const aimKey = new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            cancelable: true,
        })
        const commitKey = new KeyboardEvent('keydown', {
            key: 'Enter',
            cancelable: true,
        })
        window.dispatchEvent(aimKey)
        expect(aimKey.defaultPrevented).toBe(true)
        window.dispatchEvent(commitKey)
        expect(commitKey.defaultPrevented).toBe(true)
        handle.cleanup()
    })

    it('keydown is ignored when the game is not playing', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        prepCanvas(container)
        // Stop -> status idle. keydown must bail out without throwing.
        handle.stop()
        const aimBefore = handle.getGame()?.getState().satellites[0].aimAngle
        expect(() =>
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        ).not.toThrow()
        expect(handle.getGame()?.getState().satellites[0].aimAngle).toBe(
            aimBefore
        )
        handle.cleanup()
    })

    it('keydown is ignored while a pointer drag is active', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        const canvas = prepCanvas(container)
        const game = handle.getGame()!
        game.update(0)
        const { x, y } = grabAndAimPixel()

        // Start a pointer drag on satellite 0.
        canvas.dispatchEvent(
            new MouseEvent('pointerdown', { clientX: x, clientY: y })
        )
        const aimBefore = game.getState().satellites[0].aimAngle
        // While dragging, keyboard q must be ignored (no selection change).
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        expect(game.getState().satellites[0].aimAngle).toBe(aimBefore)
        handle.cleanup()
    })

    it('ignores target-lock keys while a dialog is open (modal keyboard guard)', async () => {
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        prepCanvas(container)
        const game = handle.getGame()
        if (!game) {
            throw new Error('satellite-sync game missing')
        }
        game.update(0)
        // Pre-aim satellite 0 at target 0 so q selects it with a live snap
        // candidate — a commit key would lock the target.
        game.aimAtTarget('sat-0', 'target-0')
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
        expect(game.getState().satellites[0].snapCandidateId).toBe('target-0')

        // Any open dialog (sheet, reward) owns the keyboard: the commit
        // key must not lock a target beneath it.
        const dialog = document.createElement('dialog')
        dialog.setAttribute('open', '')
        document.body.appendChild(dialog)
        try {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
            expect(game.getState().targets[0].locked).toBe(false)
        } finally {
            dialog.remove()
        }

        // Without the dialog the same key commits the lock.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
        expect(game.getState().targets[0].locked).toBe(true)
        handle.cleanup()
    })

    it('dispatches achievementsEarned when the score save yields new achievements', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        vi.mocked(saveGameScore).mockImplementationOnce(
            (_id, _score, onSuccess) => {
                onSuccess?.({
                    success: true,
                    newAchievements: ['satellite_sync_combo'] as never,
                })
                return Promise.resolve()
            }
        )
        const container = setupDom()
        const achievementsSpy = vi.fn()
        window.addEventListener('achievementsEarned', achievementsSpy)
        const handle = await initializeSatelliteSync(container, baseCallbacks())
        await handle.start()
        // Score first (the run must be eligible to submit), then let the
        // level-1 timer expire -> onFail -> submitScore.
        lockFirstTarget(handle)
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        expect(achievementsSpy).toHaveBeenCalled()
        const detail = (achievementsSpy.mock.calls[0][0] as CustomEvent).detail
        expect(detail.achievementIds).toContain('satellite_sync_combo')
        window.removeEventListener('achievementsEarned', achievementsSpy)
        handle.cleanup()
    })

    it('settles a thrown save as unconfirmed without a code', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        vi.mocked(saveGameScore).mockImplementationOnce(() =>
            Promise.reject(new Error('server exploded'))
        )
        const container = setupDom()
        const onRunEnded = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            ...baseCallbacks(),
            onRunEnded,
        })
        await handle.start()
        lockFirstTarget(handle)
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        await Promise.resolve()
        const [first, second] = onRunEnded.mock.calls.map(
            call =>
                call[0] as {
                    runToken: number
                    saveStatus?: string
                    saveCode?: string
                }
        )
        expect(first.saveStatus).toBe('pending')
        expect(second.saveStatus).toBe('unconfirmed')
        expect(second.saveCode).toBeUndefined()
        expect(second.runToken).toBe(first.runToken)
        handle.cleanup()
    })

    it('fires each reward toast exactly once per save; the display result is not a toast path', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const achievementToast = vi.fn()
        const challengeToast = vi.fn()
        window.showAchievementAward = achievementToast
        window.showChallengeComplete = challengeToast
        // The mock mirrors the real scoreService contract: the save path
        // fires each toast exactly once when rewards are earned.
        vi.mocked(saveGameScore).mockImplementationOnce(
            (_id, _score, onSuccess) => {
                window.showAchievementAward?.([
                    {
                        id: 'ach-1',
                        name: 'Test',
                        description: 'Test achievement',
                        icon: '🏆',
                        rarity: AchievementRarity.COMMON,
                    },
                ])
                window.showChallengeComplete?.({
                    completedChallenges: [
                        {
                            id: 'c1',
                            name: 'Challenge',
                            description: 'Test challenge',
                            icon: '🎯',
                            xpReward: 10,
                        },
                    ],
                    xpEarned: 10,
                    levelUp: false,
                })
                onSuccess?.({ success: true, newAchievements: [] })
                return Promise.resolve()
            }
        )
        const onFail = vi.fn()
        const container = setupDom()
        const handle = await initializeSatelliteSync(container, {
            ...baseCallbacks(),
            onFail,
        })
        await handle.start()
        // Score first (the run must be eligible to submit), then let the
        // level-1 timer expire -> onFail -> submitScore.
        lockFirstTarget(handle)
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()

        // The end flow delivered the display result exactly once, and the
        // saveGameScore path fired each toast exactly once — the display
        // result is not a second toast path.
        expect(saveGameScore).toHaveBeenCalledTimes(1)
        expect(onFail).toHaveBeenCalledTimes(1)
        expect(achievementToast).toHaveBeenCalledTimes(1)
        expect(challengeToast).toHaveBeenCalledTimes(1)

        handle.cleanup()
    })

    it('reports the win and submits the score on a full win', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const onWin = vi.fn()
        const onRunEnded = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            ...baseCallbacks(),
            onWin,
            onRunEnded,
        })
        await handle.start()
        const game = handle.getGame()!
        // Solve all 8 levels directly through the game instance.
        for (let lvl = 0; lvl < 8; lvl++) {
            game.update(0)
            const targetIds = game.getState().targets.map(t => t.id)
            for (const targetId of targetIds) {
                if (
                    game.getState().targets.find(t => t.id === targetId)!.locked
                ) {
                    continue
                }
                for (const sat of game.getState().satellites) {
                    if (sat.lockedTargetId) {
                        continue
                    }
                    game.beginAim(sat.id)
                    game.aimAtTarget(sat.id, targetId)
                    game.endAim(sat.id)
                    if (
                        game.getState().targets.find(t => t.id === targetId)!
                            .locked
                    ) {
                        break
                    }
                }
            }
        }
        await Promise.resolve()
        expect(game.getState().status).toBe('won')
        expect(onWin).toHaveBeenCalledTimes(1)
        expect(saveGameScore).toHaveBeenCalled()
        // The win published its outcome pending before the save settled.
        const firstOutcome = onRunEnded.mock.calls[0][0] as {
            completed: boolean
            saveStatus?: string
        }
        expect(firstOutcome.completed).toBe(true)
        expect(firstOutcome.saveStatus).toBe('pending')
        handle.cleanup()
    })
})
