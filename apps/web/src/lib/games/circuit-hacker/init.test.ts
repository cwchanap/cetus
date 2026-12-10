// src/lib/games/circuit-hacker/init.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AchievementRarity } from '@cetus/shared/achievements'

vi.mock('pixi.js', () => {
    const makeGraphics = function () {
        const g: Record<string, unknown> = { alpha: 1, x: 0, y: 0 }
        for (const m of [
            'clear',
            'rect',
            'fill',
            'stroke',
            'circle',
            'moveTo',
            'lineTo',
            'roundRect',
        ]) {
            g[m] = vi.fn(() => g)
        }
        g['destroy'] = vi.fn()
        return g
    }
    const makeApp = function () {
        const canvas = document.createElement('canvas')
        Object.defineProperty(canvas, 'style', {
            value: { border: '', borderRadius: '', boxShadow: '' },
            writable: true,
        })
        // getBoundingClientRect is used to translate pointer coords
        canvas.getBoundingClientRect = () =>
            ({ left: 0, top: 0, width: 240, height: 240 }) as DOMRect
        return {
            init: vi.fn().mockResolvedValue(undefined),
            canvas,
            stage: { addChild: vi.fn() },
            destroy: vi.fn(),
        }
    }
    // Constructable mocks: vitest 5.1.2 cannot `new` an arrow-based vi.fn,
    // so the exported classes are wrapped regular functions.
    return {
        Application: vi.fn(makeApp),
        Container: vi.fn(function () {
            return { addChild: vi.fn(), destroy: vi.fn() }
        }),
        Graphics: vi.fn(makeGraphics),
    }
})

// Wrap computeFinalScore so individual tests can force a non-qualifying
// (zero) solved score without touching the rest of the utils module.
vi.mock('@cetus/games/circuit-hacker/utils', async importOriginal => {
    const actual =
        await importOriginal<
            typeof import('@cetus/games/circuit-hacker/utils')
        >()
    return {
        ...actual,
        computeFinalScore: vi.fn(actual.computeFinalScore),
    }
})

// Seed the puzzle generator: every start() rebuilds the SAME board per
// difficulty, so board-dependent tests (the boundary tap scan) are
// deterministic and cannot flake on a random board that happens to
// complete mid-scan.
vi.mock('@cetus/games/circuit-hacker/generator', async importOriginal => {
    const actual =
        await importOriginal<
            typeof import('@cetus/games/circuit-hacker/generator')
        >()
    return {
        ...actual,
        generatePuzzle: (
            config: Parameters<typeof actual.generatePuzzle>[0]
        ) => {
            let s = 20261204 >>> 0
            const rng = () =>
                (s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff
            return actual.generatePuzzle(config, rng)
        },
    }
})

const saveGameScore = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/services/scoreService', () => ({
    submitScore: vi
        .fn()
        .mockResolvedValue({ success: true, newAchievements: [] }),
    saveGameScore: (...args: unknown[]) => saveGameScore(...args),
}))

// Wrap renderGrid so the first-render failure test can explode it (C2);
// setupPixiJS and the rest pass through untouched.
vi.mock('./renderer', async importOriginal => {
    const actual = await importOriginal<typeof import('./renderer')>()
    return {
        ...actual,
        renderGrid: vi.fn(actual.renderGrid),
    }
})

import { CELL_SIZE, initializeCircuitHackerGame } from './init'
import { renderGrid } from './renderer'
import { GameID } from '@cetus/shared/games'
import { computeFinalScore } from '@cetus/games/circuit-hacker/utils'
import { solveGameForTest } from '@cetus/games/circuit-hacker/test-utils'

function setupDom(): HTMLElement {
    // The initializer no longer owns any HUD/overlay/button DOM (HPA-393):
    // the React island renders those nodes and the init callbacks drive
    // them. Only the Pixi board host remains.
    document.body.innerHTML = `<div id="game-canvas-container"></div>`
    return document.getElementById('game-canvas-container') as HTMLElement
}

interface DeferredSaveOptions {
    isStale?: () => boolean
    onStaleSettled?: (settled: {
        success: boolean
        result?: { success: boolean; code?: string }
    }) => void
}

/**
 * Save mock that withholds the transport result until the test fires it.
 * Mirrors the REAL saveGameScore contract: when the run has gone stale by
 * delivery time, `onSuccess`/`onError` are suppressed and the outcome is
 * reported through `onStaleSettled` instead.
 */
function mockDeferredSave(): () => void {
    // Gate object: the deferred promise assigns the real deliverer before
    // the test can fire it (no non-null assertion needed at the call site).
    const gate: { deliver: () => void } = { deliver: () => {} }
    saveGameScore.mockImplementationOnce(
        (
            _gameId: unknown,
            _score: unknown,
            onSuccess: (result: { success: boolean }) => void,
            _onError: unknown,
            _gameData: unknown,
            opts?: DeferredSaveOptions
        ) =>
            new Promise<void>(resolve => {
                gate.deliver = () => {
                    if (opts?.isStale?.()) {
                        opts.onStaleSettled?.({
                            success: true,
                            result: { success: true },
                        })
                    } else {
                        onSuccess({ success: true })
                    }
                    resolve()
                }
            })
    )
    return () => gate.deliver()
}

/** Failure twin of mockDeferredSave: settles with a coded transport failure. */
function mockDeferredSaveFailure(): () => void {
    const gate: { deliver: () => void } = { deliver: () => {} }
    saveGameScore.mockImplementationOnce(
        (
            _gameId: unknown,
            _score: unknown,
            _onSuccess: unknown,
            onError: (error: string, result?: { code?: string }) => void,
            _gameData: unknown,
            opts?: DeferredSaveOptions
        ) =>
            new Promise<void>(resolve => {
                gate.deliver = () => {
                    if (opts?.isStale?.()) {
                        opts.onStaleSettled?.({
                            success: false,
                            result: { success: false, code: 'UNAUTHENTICATED' },
                        })
                    } else {
                        onError('not logged in', { code: 'UNAUTHENTICATED' })
                    }
                    resolve()
                }
            })
    )
    return () => gate.deliver()
}

describe('initializeCircuitHackerGame', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        saveGameScore.mockClear()
        vi.mocked(computeFinalScore).mockClear()
        vi.mocked(renderGrid).mockClear()
    })
    afterEach(() => {
        vi.useRealTimers()
        // Keep failing assertions from leaking toast spies into siblings.
        delete window.showAchievementAward
        delete window.showChallengeComplete
    })

    it('starts a game of the chosen difficulty', async () => {
        const container = setupDom()
        const onStart = vi.fn()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart,
            onEnd: vi.fn(),
        })
        await handle.start('easy')
        expect(onStart).toHaveBeenCalled()
        expect(handle.getGame()?.getState().rows).toBe(5)
        handle.cleanup()
    })

    it('submits the score with gameData when solved', async () => {
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd: vi.fn(),
        })
        await handle.start('easy')
        // Force a solve via the game's test helper
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()
        expect(saveGameScore).toHaveBeenCalledTimes(1)
        const [gameId, score, , , gameData] = saveGameScore.mock.calls[0]
        expect(gameId).toBe(GameID.CIRCUIT_HACKER)
        expect(score).toBeGreaterThan(0)
        expect(gameData).toMatchObject({ difficulty: 'easy', solved: true })
        handle.cleanup()
    })

    it('passes an isStale option that flips to true after a new run starts', async () => {
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd: vi.fn(),
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        expect(saveGameScore).toHaveBeenCalledTimes(1)
        const opts = saveGameScore.mock.calls[0][5] as
            { isStale: () => boolean } | undefined
        expect(opts?.isStale).toBeTypeOf('function')
        expect(opts?.isStale()).toBe(false)

        await handle.start('easy')
        expect(opts?.isStale()).toBe(true)
        handle.cleanup()
    })

    it('does not submit a score when the run fails', async () => {
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd: vi.fn(),
        })
        await handle.start('easy')
        vi.advanceTimersByTime(121_000)
        await vi.runAllTimersAsync()
        expect(saveGameScore).not.toHaveBeenCalled()
        handle.cleanup()
    })

    it('reports the manual-stop end via the onEnd callback without a save status', async () => {
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        handle.stop()
        await vi.runAllTimersAsync()
        expect(saveGameScore).not.toHaveBeenCalled()
        expect(onEnd).toHaveBeenCalledTimes(1)
        expect(onEnd.mock.calls[0][1]).toEqual({
            title: 'GAME OVER',
            reason: 'manual',
            runToken: expect.any(Number),
        })
        handle.cleanup()
    })

    it('reports the timeout end as "TIME\'S UP!" without a save status', async () => {
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        vi.advanceTimersByTime(121_000)
        await vi.runAllTimersAsync()
        expect(saveGameScore).not.toHaveBeenCalled()
        expect(onEnd).toHaveBeenCalledTimes(1)
        expect(onEnd.mock.calls[0][1]).toEqual({
            title: "TIME'S UP!",
            reason: 'timeout',
            runToken: expect.any(Number),
        })
        handle.cleanup()
    })

    it('reports a solved run as pending immediately, before the save resolves', async () => {
        const deliverSuccess = mockDeferredSave()
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        // The pending result is published before the save promise settles
        // (the deferred save has not been told to succeed yet).
        expect(saveGameScore).toHaveBeenCalledTimes(1)
        expect(onEnd).toHaveBeenCalledTimes(1)
        const [stats, pendingOutcome] = onEnd.mock.calls[0]
        expect(pendingOutcome).toEqual({
            title: 'CIRCUIT POWERED!',
            saveStatus: 'pending',
            runToken: expect.any(Number),
        })
        expect(stats).toMatchObject({
            difficulty: 'easy',
            solved: true,
            finalScore: expect.any(Number),
        })

        // The success callback replaces the SAME result: same stats/title
        // and run token, now 'saved'.
        deliverSuccess()
        expect(onEnd).toHaveBeenCalledTimes(2)
        const [savedStats, savedOutcome] = onEnd.mock.calls[1]
        expect(savedOutcome).toEqual({
            title: 'CIRCUIT POWERED!',
            saveStatus: 'saved',
            runToken: (pendingOutcome as { runToken: number }).runToken,
        })
        expect(savedStats).toBe(stats)
        handle.cleanup()
    })

    it('marks the result unconfirmed with the transport code when the save errors', async () => {
        // saveGameScore resolves but invokes its error callback with a
        // transport result carrying the public failure code (e.g. 401).
        saveGameScore.mockImplementationOnce(
            (
                _gameId: unknown,
                _score: unknown,
                _onSuccess: unknown,
                onErrorCb: (error: string, result?: { code?: string }) => void
            ) => {
                onErrorCb('not logged in', {
                    code: 'UNAUTHENTICATED',
                })
                return Promise.resolve()
            }
        )
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        expect(onEnd).toHaveBeenCalledTimes(2)
        expect(onEnd.mock.calls[1][1]).toEqual({
            title: 'CIRCUIT POWERED!',
            saveStatus: 'unconfirmed',
            saveCode: 'UNAUTHENTICATED',
            runToken: (onEnd.mock.calls[0][1] as { runToken: number }).runToken,
        })
        handle.cleanup()
    })

    it('marks the result unconfirmed without a code when the error has none', async () => {
        saveGameScore.mockImplementationOnce(
            (
                _gameId: unknown,
                _score: unknown,
                _onSuccess: unknown,
                onErrorCb: (error: string) => void
            ) => {
                onErrorCb('network down')
                return Promise.resolve()
            }
        )
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        expect(onEnd).toHaveBeenCalledTimes(2)
        // Exact match proves saveCode is absent, not merely undefined.
        expect(onEnd.mock.calls[1][1]).toEqual({
            title: 'CIRCUIT POWERED!',
            saveStatus: 'unconfirmed',
            runToken: expect.any(Number),
        })
        handle.cleanup()
    })

    it('marks the result unconfirmed without a code when the save throws', async () => {
        saveGameScore.mockRejectedValueOnce(new Error('network down'))
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        expect(onEnd).toHaveBeenCalledTimes(2)
        expect(onEnd.mock.calls[1][1]).toEqual({
            title: 'CIRCUIT POWERED!',
            saveStatus: 'unconfirmed',
            runToken: expect.any(Number),
        })
        handle.cleanup()
    })

    it('keeps the late save-status update delivered (old run token) after a new run starts', async () => {
        const deliverSuccess = mockDeferredSave()
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        const pendingOutcome = onEnd.mock.calls[0][1] as { runToken: number }
        const opts = saveGameScore.mock.calls[0][5] as {
            isStale: () => boolean
            onStaleSettled: unknown
        }

        // A new run starts before the save settles: the old run's rewards
        // are isStale-suppressed (the faithful mock routes the outcome
        // through onStaleSettled, exactly like the real saveGameScore),
        // and the late status update is still delivered — carrying the
        // OLD run token for the page to filter.
        await handle.start('easy')
        expect(opts.isStale()).toBe(true)
        expect(opts.onStaleSettled).toBeTypeOf('function')
        deliverSuccess()

        const lastCall = onEnd.mock.calls[onEnd.mock.calls.length - 1]
        expect(lastCall[1]).toEqual({
            title: 'CIRCUIT POWERED!',
            saveStatus: 'saved',
            runToken: pendingOutcome.runToken,
        })
        handle.cleanup()
    })

    it('delivers a stale failed save as unconfirmed with its code (old run token)', async () => {
        const deliverFailure = mockDeferredSaveFailure()
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        const pendingOutcome = onEnd.mock.calls[0][1] as { runToken: number }

        // New run starts; the old save then fails: rewards/callbacks stay
        // suppressed, but the records lifecycle still learns the outcome.
        await handle.start('easy')
        deliverFailure()

        const lastCall = onEnd.mock.calls[onEnd.mock.calls.length - 1]
        expect(lastCall[1]).toEqual({
            title: 'CIRCUIT POWERED!',
            saveStatus: 'unconfirmed',
            saveCode: 'UNAUTHENTICATED',
            runToken: pendingOutcome.runToken,
        })
        handle.cleanup()
    })

    it('does not submit (and reports no save status) for a zero-score solve', async () => {
        vi.mocked(computeFinalScore).mockReturnValueOnce(0)
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        expect(saveGameScore).not.toHaveBeenCalled()
        expect(onEnd).toHaveBeenCalledTimes(1)
        expect(onEnd.mock.calls[0][1]).toEqual({
            title: 'CIRCUIT POWERED!',
            runToken: expect.any(Number),
        })
        handle.cleanup()
    })

    it('publishes `started` only after startGame and the first render (C2)', async () => {
        const onStart = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart,
            onEnd: vi.fn(),
        })

        // The FIRST render (inside startGame) explodes: start() rejects —
        // the island's catch keeps the Start sheet with its Retry — and
        // `started` is never published for a run whose board never
        // painted.
        vi.mocked(renderGrid).mockImplementationOnce(() => {
            throw new Error('render exploded')
        })
        await expect(handle.start('easy')).rejects.toThrow('render exploded')
        expect(onStart).not.toHaveBeenCalled()

        // Recovery: a plain start publishes `started` AFTER the model
        // actually started and the first render landed — the render call
        // strictly precedes the onStart callback.
        await handle.start('easy')
        expect(onStart).toHaveBeenCalledTimes(1)
        expect(handle.getGame()?.getState().isGameActive).toBe(true)
        expect(container.querySelector('canvas')).not.toBeNull()
        expect(vi.mocked(renderGrid).mock.invocationCallOrder[0]).toBeLessThan(
            onStart.mock.invocationCallOrder[0]
        )
        handle.cleanup()
    })

    it('leaves no ticking timer or renderer behind when a post-startGame step throws, and retry succeeds', async () => {
        const onStart = vi.fn()
        const onTimeUpdate = vi.fn()
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate,
            onRotation: vi.fn(),
            onStart,
            onEnd,
        })

        // startGame() fully ran (first render + initial onTimeUpdate + the
        // 1s countdown armed) before onStart throws: the failure must tear
        // the half-started run down, not leave its timer ticking behind the
        // Start sheet.
        onStart.mockImplementationOnce(() => {
            throw new Error('onStart exploded')
        })
        await expect(handle.start('easy')).rejects.toThrow('onStart exploded')
        expect(handle.getGame()).toBeNull()
        expect(container.querySelector('canvas')).toBeNull()
        const timeUpdatesAfterFailure = onTimeUpdate.mock.calls.length
        vi.advanceTimersByTime(121_000)
        expect(onTimeUpdate.mock.calls.length).toBe(timeUpdatesAfterFailure)
        expect(onEnd).not.toHaveBeenCalled()

        // Retry: a clean run publishes `started` and its timer ticks again.
        await handle.start('easy')
        expect(onStart).toHaveBeenCalledTimes(2)
        expect(handle.getGame()?.getState().isGameActive).toBe(true)
        expect(container.querySelector('canvas')).not.toBeNull()
        vi.advanceTimersByTime(2_000)
        expect(onTimeUpdate.mock.calls.length).toBeGreaterThan(
            timeUpdatesAfterFailure
        )
        handle.cleanup()
    })

    it('rejects a second start while a start is still pending', async () => {
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd: vi.fn(),
        })
        const first = handle.start('easy')
        await expect(handle.start('medium')).rejects.toThrow(
            /already in progress/
        )
        await first
        // Only the first run's game exists.
        expect(handle.getGame()?.getState().rows).toBe(5)
        // After the setup settles, starting again works.
        await handle.start('medium')
        expect(handle.getGame()?.getState().rows).toBe(7)
        handle.cleanup()
    })

    it('tears down the renderer and never starts the game when cleanup runs while setupPixiJS is in flight', async () => {
        const { Application } = await import('pixi.js')
        let releaseInit!: () => void
        const initGate = new Promise<void>(resolve => {
            releaseInit = resolve
        })
        const canvas = document.createElement('canvas')
        Object.defineProperty(canvas, 'style', {
            value: { border: '', borderRadius: '', boxShadow: '' },
            writable: true,
        })
        canvas.getBoundingClientRect = () =>
            ({ left: 0, top: 0, width: 240, height: 240 }) as DOMRect
        const destroy = vi.fn()
        const pointerListenerSpy = vi.spyOn(canvas, 'addEventListener')
        vi.mocked(Application).mockImplementationOnce(function () {
            return {
                init: vi.fn(() => initGate),
                canvas,
                stage: { addChild: vi.fn() },
                destroy,
            } as unknown as InstanceType<typeof Application>
        })
        const container = setupDom()
        const onStart = vi.fn()
        const onTimeUpdate = vi.fn()
        const onEnd = vi.fn()
        const onRotation = vi.fn()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate,
            onRotation,
            onStart,
            onEnd,
        })
        const started = handle.start('easy')
        // Disposal while Pixi initialization is still pending. setupPixiJS
        // appends only after init resolves, so the real host is still empty.
        handle.cleanup()
        expect(container.childElementCount).toBe(0)
        releaseInit()
        await started

        // The late renderer is destroyed, no game/timer/callbacks leak.
        expect(destroy).toHaveBeenCalled()
        expect(container.contains(canvas)).toBe(false)
        expect(container.childElementCount).toBe(0)
        expect(handle.getGame()).toBeNull()
        expect(
            pointerListenerSpy.mock.calls.some(
                ([type]) => type === 'pointerdown'
            )
        ).toBe(false)
        canvas.dispatchEvent(
            new MouseEvent('pointerdown', { clientX: 10, clientY: 10 })
        )
        expect(onRotation).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
        vi.advanceTimersByTime(10_000)
        expect(onStart).not.toHaveBeenCalled()
        expect(onTimeUpdate).not.toHaveBeenCalled()
        expect(onEnd).not.toHaveBeenCalled()
    })

    it('advances the run guard on cleanup so a disposed run\u2019s late save is stale', async () => {
        mockDeferredSave()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd: vi.fn(),
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        const opts = saveGameScore.mock.calls[0][5] as {
            isStale: () => boolean
        }
        expect(opts.isStale()).toBe(false)

        // Disposal invalidates the pending save: no rewards, no updates.
        handle.cleanup()
        expect(opts.isStale()).toBe(true)
    })

    it('cleans up the previous game when start is called again', async () => {
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd: vi.fn(),
        })
        await handle.start('easy')
        const firstGame = handle.getGame()
        expect(firstGame).not.toBeNull()
        // Restart with a different difficulty; the previous game must be
        // cleaned up and a fresh one created.
        await handle.start('medium')
        const secondGame = handle.getGame()
        expect(secondGame).not.toBe(firstGame)
        expect(secondGame?.getState().rows).toBe(7) // medium is 7x7
        handle.cleanup()
    })

    it('rotates a tile when the canvas receives a pointerdown', async () => {
        const container = setupDom()
        const onRotation = vi.fn()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation,
            onStart: vi.fn(),
            onEnd: vi.fn(),
        })
        await handle.start('easy')
        const game = handle.getGame()!
        const state = game.getState()
        // Find an unlocked tile to target
        let target: { row: number; col: number } | null = null
        outer: for (let r = 0; r < state.rows; r++) {
            for (let c = 0; c < state.cols; c++) {
                if (!state.grid[r][c].locked) {
                    target = { row: r, col: c }
                    break outer
                }
            }
        }
        expect(target).not.toBeNull()
        const canvas = container.querySelector('canvas') as HTMLCanvasElement
        // Mock canvas getBoundingClientRect returns { left: 0, top: 0,
        // width: 240, height: 240 }. Easy is 5x5 at CELL_SIZE=48 => 240x240,
        // so scale = 1. Click at the cell's centre.
        const x = target!.col * 48 + 24
        const y = target!.row * 48 + 24
        const before = state.grid[target!.row][target!.col].orientation
        canvas.dispatchEvent(
            new MouseEvent('pointerdown', { clientX: x, clientY: y })
        )
        expect(game.getState().grid[target!.row][target!.col].orientation).toBe(
            (before + 1) % 4
        )
        expect(onRotation).toHaveBeenCalledWith(1)
        handle.cleanup()
    })

    it.each([
        ['easy', 5],
        ['medium', 7],
        ['hard', 9],
        ['expert', 11],
    ] as const)(
        'maps taps on a scaled canvas to the intended cell (%sx%s fits a 360px phone wrapper)',
        async (difficulty, cells) => {
            const container = setupDom()
            const handle = await initializeCircuitHackerGame(container, {
                onTimeUpdate: vi.fn(),
                onRotation: vi.fn(),
                onStart: vi.fn(),
                onEnd: vi.fn(),
            })
            await handle.start(difficulty)
            const game = handle.getGame()
            if (!game) {
                throw new Error('game did not start')
            }
            const state = game.getState()
            // Phone-sized wrapper: the canvas is displayed at 360x360 while
            // its logical size is cells*48 — CSS downscaling the pointer
            // math must invert via getBoundingClientRect.
            const DISPLAY = 360
            const canvas = container.querySelector(
                'canvas'
            ) as HTMLCanvasElement
            canvas.getBoundingClientRect = () =>
                ({
                    left: 0,
                    top: 0,
                    width: DISPLAY,
                    height: DISPLAY,
                }) as DOMRect
            const scale = DISPLAY / (cells * 48)

            let target: { row: number; col: number } | null = null
            outer: for (let r = 0; r < state.rows; r++) {
                for (let c = 0; c < state.cols; c++) {
                    if (!state.grid[r][c].locked) {
                        target = { row: r, col: c }
                        break outer
                    }
                }
            }
            expect(target).not.toBeNull()
            if (!target) {
                throw new Error('no unlocked tile')
            }
            const before = state.grid[target.row][target.col].orientation
            // Visible tap at the target cell's centre in DISPLAY pixels.
            const x = (target.col * 48 + 24) * scale
            const y = (target.row * 48 + 24) * scale
            canvas.dispatchEvent(
                new MouseEvent('pointerdown', { clientX: x, clientY: y })
            )
            // The INTENDED cell rotated — not a neighbour the scaled
            // coordinates could have bled into.
            expect(
                game.getState().grid[target.row][target.col].orientation
            ).toBe((before + 1) % 4)
            handle.cleanup()
        }
    )

    it.each([
        ['easy', 5],
        ['medium', 7],
        ['hard', 9],
        ['expert', 11],
    ] as const)(
        'maps 1px-inside-the-edge taps (all four edges) through a bordered, scaled canvas to the tapped cell (%s, 360px wrapper)',
        async (difficulty, cells) => {
            const container = setupDom()
            const onRotation = vi.fn()
            const handle = await initializeCircuitHackerGame(container, {
                onTimeUpdate: vi.fn(),
                onRotation,
                onStart: vi.fn(),
                onEnd: vi.fn(),
            })
            await handle.start(difficulty)

            // Bordered, scaled canvas: setupPixiJS paints a 2px border and
            // CSS shrinks the board into a 360px wrapper, so the bounding
            // rect (border box) is 4px wider than the drawable content box
            // the taps actually land in.
            const DISPLAY = 360
            const BORDER = 2
            const BOARD_X = 12
            const BOARD_Y = 30
            const scale = DISPLAY / (cells * CELL_SIZE)

            const applyGeometryMocks = (): HTMLCanvasElement => {
                const currentCanvas = container.querySelector(
                    'canvas'
                ) as HTMLCanvasElement
                currentCanvas.getBoundingClientRect = () =>
                    ({
                        left: BOARD_X,
                        top: BOARD_Y,
                        width: DISPLAY + 2 * BORDER,
                        height: DISPLAY + 2 * BORDER,
                    }) as DOMRect
                // setupPixiJS sets the border inline; a browser expands the
                // shorthand into these longhands, so mirror that here.
                currentCanvas.style.borderLeftWidth = `${BORDER}px`
                currentCanvas.style.borderTopWidth = `${BORDER}px`
                currentCanvas.style.borderRightWidth = `${BORDER}px`
                currentCanvas.style.borderBottomWidth = `${BORDER}px`
                return currentCanvas
            }

            const currentGame = handle.getGame()
            if (!currentGame) {
                throw new Error('game did not start')
            }
            const state = currentGame.getState()
            const boardCanvas = applyGeometryMocks()

            // Every unlocked cell, ALL FOUR edges: a tap 1px inside any edge
            // must hit THAT cell, never a neighbour — high columns bleed
            // westwards and low rows bleed southwards under border-blind or
            // scale-blind math, including on the scaled 11×11 board. Boards
            // are seeded (fixed per difficulty), so the scan is
            // deterministic — it cannot flake on a board that would
            // accidentally complete mid-scan.
            const rotationsBefore = onRotation.mock.calls.length
            let taps = 0
            for (let r = 0; r < state.rows; r++) {
                for (let c = 0; c < state.cols; c++) {
                    if (state.grid[r][c].locked) {
                        continue
                    }
                    const centerX =
                        BOARD_X +
                        BORDER +
                        (c * CELL_SIZE + CELL_SIZE / 2) * scale
                    const centerY =
                        BOARD_Y +
                        BORDER +
                        (r * CELL_SIZE + CELL_SIZE / 2) * scale
                    const edgePoints: Array<[number, number]> = [
                        // Left and right edges of the cell.
                        [BOARD_X + BORDER + c * CELL_SIZE * scale + 1, centerY],
                        [
                            BOARD_X + BORDER + (c + 1) * CELL_SIZE * scale - 1,
                            centerY,
                        ],
                        // Top and bottom edges of the cell.
                        [centerX, BOARD_Y + BORDER + r * CELL_SIZE * scale + 1],
                        [
                            centerX,
                            BOARD_Y + BORDER + (r + 1) * CELL_SIZE * scale - 1,
                        ],
                    ]
                    for (const [clientX, clientY] of edgePoints) {
                        const before = state.grid[r][c].orientation
                        boardCanvas.dispatchEvent(
                            new MouseEvent('pointerdown', {
                                clientX,
                                clientY,
                            })
                        )
                        expect(
                            currentGame.getState().grid[r][c].orientation
                        ).toBe((before + 1) % 4)
                        taps += 1
                    }
                }
            }
            // Exactly one rotation per tap: no tap bled into a neighbour,
            // and the seeded board never completed mid-scan.
            expect(onRotation.mock.calls.length - rotationsBefore).toBe(taps)
            expect(currentGame.getState().isGameOver).toBe(false)
            handle.cleanup()
        }
    )

    it('fires reward toasts once per successful save and never from the display result', async () => {
        // Toast spies on the exact window functions the real scoreService
        // invokes. The mocked saveGameScore mirrors the real contract:
        // success fires the window toasts from inside the save path, then
        // reports back.
        const achievementToast = vi.fn()
        const challengeToast = vi.fn()
        window.showAchievementAward = achievementToast
        window.showChallengeComplete = challengeToast
        saveGameScore.mockImplementationOnce(async () => {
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
            return undefined
        })
        const onEnd = vi.fn()
        const container = setupDom()
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd,
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()

        // The saveGameScore path fired each toast exactly once, and the
        // display result is not a second toast path. (The mocked save
        // resolves without its success callback, so only the pending
        // status exists here.)
        expect(saveGameScore).toHaveBeenCalledTimes(1)
        expect(onEnd).toHaveBeenCalledTimes(1)
        expect(onEnd.mock.calls[0][1]).toMatchObject({
            saveStatus: 'pending',
        })
        expect(achievementToast).toHaveBeenCalledTimes(1)
        expect(challengeToast).toHaveBeenCalledTimes(1)

        handle.cleanup()
    })

    it('dispatches achievementsEarned event when saveGameScore returns new achievements', async () => {
        const container = setupDom()
        const achievementSpy = vi.fn()
        window.addEventListener('achievementsEarned', achievementSpy)
        saveGameScore.mockImplementationOnce(
            async (
                _gameId: unknown,
                _score: unknown,
                onResult: (result: { newAchievements?: string[] }) => void
            ) => {
                onResult({ newAchievements: ['ach-1', 'ach-2'] })
                return undefined
            }
        )
        const handle = await initializeCircuitHackerGame(container, {
            onTimeUpdate: vi.fn(),
            onRotation: vi.fn(),
            onStart: vi.fn(),
            onEnd: vi.fn(),
        })
        await handle.start('easy')
        solveGameForTest(handle.getGame()!)
        await vi.runAllTimersAsync()
        expect(achievementSpy).toHaveBeenCalledTimes(1)
        const event = achievementSpy.mock.calls[0][0] as CustomEvent
        expect(event.detail.achievementIds).toEqual(['ach-1', 'ach-2'])
        window.removeEventListener('achievementsEarned', achievementSpy)
        handle.cleanup()
    })
})
