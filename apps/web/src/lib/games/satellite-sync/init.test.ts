import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AchievementRarity } from '@cetus/shared/achievements'
import { initializeSatelliteSync } from './init'

vi.mock('pixi.js', () => {
    const mockApp = {
        canvas: document.createElement('canvas'),
        screen: { width: 520, height: 520 },
        init: vi.fn().mockResolvedValue(undefined),
        stage: { addChild: vi.fn() },
        destroy: vi.fn(),
    }
    return {
        Application: vi.fn(function () {
            return mockApp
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
    }
})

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

    it('submits the score and reports the fail on timeout', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const onFail = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail,
            onWin: vi.fn(),
        })
        await handle.start()
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        expect(saveGameScore).toHaveBeenCalled()
        expect(onFail).toHaveBeenCalledTimes(1)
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

    it('surfaces a score-save failure via onError without throwing', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        const container = setupDom()
        const onError = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            onGameStart: vi.fn(),
            onTimeUpdate: vi.fn(),
            onScoreUpdate: vi.fn(),
            onLock: vi.fn(),
            onComboReset: vi.fn(),
            onLevelClear: vi.fn(),
            onFail: vi.fn(),
            onWin: vi.fn(),
            onError,
        })
        vi.mocked(saveGameScore).mockImplementationOnce(
            (_id, _score, _onSuccess, onErrorCb) => {
                onErrorCb?.('Network down')
                return Promise.resolve()
            }
        )
        await handle.start()
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        expect(onError).toHaveBeenCalledWith(
            'Score Not Saved',
            expect.stringContaining('Network down')
        )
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
        // Let the level-1 timer expire -> onFail -> submitScore.
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        expect(achievementsSpy).toHaveBeenCalled()
        const detail = (achievementsSpy.mock.calls[0][0] as CustomEvent).detail
        expect(detail.achievementIds).toContain('satellite_sync_combo')
        window.removeEventListener('achievementsEarned', achievementsSpy)
        handle.cleanup()
    })

    it('surfaces a non-string score-save error as "Unknown error"', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        vi.mocked(saveGameScore).mockImplementationOnce(
            (_id, _score, _onSuccess, onErrorCb) => {
                // Non-string error exercises the typeof fallback branch.
                onErrorCb?.({ status: 500 } as unknown as string)
                return Promise.resolve()
            }
        )
        const container = setupDom()
        const onError = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            ...baseCallbacks(),
            onError,
        })
        await handle.start()
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        expect(onError).toHaveBeenCalledWith(
            'Score Not Saved',
            expect.stringContaining('Unknown error')
        )
        handle.cleanup()
    })

    it('surfaces a thrown score-save error via onError', async () => {
        const { saveGameScore } = await import('@/lib/services/scoreService')
        vi.mocked(saveGameScore).mockImplementationOnce(() =>
            Promise.reject(new Error('server exploded'))
        )
        const container = setupDom()
        const onError = vi.fn()
        const handle = await initializeSatelliteSync(container, {
            ...baseCallbacks(),
            onError,
        })
        await handle.start()
        vi.advanceTimersByTime(61_000)
        await Promise.resolve()
        await Promise.resolve()
        expect(onError).toHaveBeenCalledWith(
            'Score Not Saved',
            expect.stringContaining('server exploded')
        )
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
        // Let the level-1 timer expire -> onFail -> submitScore.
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
        const handle = await initializeSatelliteSync(container, {
            ...baseCallbacks(),
            onWin,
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
        handle.cleanup()
    })
})
