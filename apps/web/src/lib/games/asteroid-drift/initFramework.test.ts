import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AsteroidDriftRenderer } from './AsteroidDriftRenderer'
import { initAsteroidDriftGameFramework } from './initFramework'
import { handleGameError } from '@cetus/games/core/errors'
import type { AsteroidDriftState } from '@cetus/games/asteroid-drift/types'

vi.mock('./AsteroidDriftRenderer', () => {
    class MockAsteroidDriftRenderer {
        readonly canvas = document.createElement('canvas')

        initialize = vi.fn(async () => {
            document
                .getElementById('asteroid-drift-canvas')
                ?.appendChild(this.canvas)
        })

        render = vi.fn()

        destroy = vi.fn(() => {
            this.canvas.remove()
        })

        getApp = vi.fn(() => ({ canvas: this.canvas }))
    }

    return {
        AsteroidDriftRenderer: vi.fn().mockImplementation(function () {
            return new MockAsteroidDriftRenderer()
        }),
        createAsteroidDriftRendererConfig: vi.fn(() => ({
            type: 'canvas',
            container: '#asteroid-drift-canvas',
            width: 800,
            height: 480,
            responsive: false,
        })),
    }
})

vi.mock('@cetus/games/core/errors', async importOriginal => {
    const actual =
        await importOriginal<typeof import('@cetus/games/core/errors')>()
    return { ...actual, handleGameError: vi.fn() }
})

// React owns the HUD badges/buttons/overlay and the DirectionPad dock
// (HPA-1292); the initializer needs only the board host the island
// ref-passes.
function setupDOM(): void {
    document.body.innerHTML = `
        <div id="asteroid-drift-container">
            <div id="asteroid-drift-canvas"></div>
            <p id="asteroid-drift-status" aria-live="polite"></p>
        </div>
    `
}

function getContainer(): HTMLElement {
    return document.getElementById('asteroid-drift-container') as HTMLElement
}

function canvas(): HTMLCanvasElement {
    return document.querySelector<HTMLCanvasElement>(
        '#asteroid-drift-canvas canvas'
    )!
}

function statusText(): string {
    return document.getElementById('asteroid-drift-status')!.textContent ?? ''
}

/** Drop every active asteroid so an idle player can never collide. */
function clearAsteroids(game: { getState: () => AsteroidDriftState }): void {
    game.getState().asteroids.length = 0
}

describe('initAsteroidDriftGameFramework', () => {
    let handle: Awaited<ReturnType<typeof initAsteroidDriftGameFramework>>
    let rafCallbacks: FrameRequestCallback[]
    let eventReturnValueSpy: { mockRestore: () => void } | undefined

    beforeEach(() => {
        setupDOM()
        rafCallbacks = []
        eventReturnValueSpy = undefined
        vi.clearAllMocks()
        vi.useFakeTimers()
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({
                    newAchievements: [],
                    challengeUpdates: undefined,
                }),
            })
        )
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn((callback: FrameRequestCallback) => {
                rafCallbacks.push(callback)
                return rafCallbacks.length
            })
        )
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
        handle = undefined
    })

    afterEach(() => {
        eventReturnValueSpy?.mockRestore()
        eventReturnValueSpy = undefined
        handle?.cleanup()
        vi.useRealTimers()
        vi.unstubAllGlobals()
        document.body.replaceChildren()
    })

    it('cleans renderer and returns undefined when renderer setup fails', async () => {
        const failedRenderer = {
            initialize: vi.fn().mockRejectedValue(new Error('renderer failed')),
            destroy: vi.fn(),
            render: vi.fn(),
            getApp: vi.fn(() => ({ canvas: document.createElement('canvas') })),
        }
        vi.mocked(AsteroidDriftRenderer).mockImplementationOnce(function () {
            return failedRenderer as unknown as AsteroidDriftRenderer
        })

        expect(
            await initAsteroidDriftGameFramework(getContainer())
        ).toBeUndefined()
        expect(failedRenderer.destroy).toHaveBeenCalledTimes(1)
        expect(handleGameError).toHaveBeenCalledWith(
            expect.any(Error),
            'AsteroidDrift'
        )
    })

    it('returns getGame() and getState()', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())

        expect(handle).toBeDefined()
        expect(handle!.getGame()).toBe(handle!.game)
        expect(handle!.getState()).toEqual(handle!.game.getState())
    })

    it('renders the idle state exactly once before any rAF tick', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())

        // The mock renderer records every render call; the initializer must
        // have painted the idle state exactly once before any rAF tick.
        expect(vi.mocked(handle!.renderer.render).mock.calls).toHaveLength(1)
        expect(handle!.game.getState().isActive).toBe(false)
    })

    it('overrides Pixi inline canvas dimensions to preserve aspect ratio', async () => {
        // PixiJSRenderer(autoDensity: true) writes inline width/height in CSS
        // px. The initializer must override them so a narrow viewport shrinks
        // the canvas uniformly instead of stretching it vertically.
        handle = await initAsteroidDriftGameFramework(getContainer())
        const el = canvas()

        expect(el.style.width).toBe('100%')
        expect(el.style.height).toBe('auto')
    })

    it('starts exactly one rAF update/render loop with monotonic clamped deltas', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        const updateSpy = vi.spyOn(handle!.game, 'update')
        const renderSpy = vi.spyOn(handle!.renderer, 'render')
        const initialRenderCount = renderSpy.mock.calls.length

        expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
        handle!.game.start()
        rafCallbacks[0](0)

        // First frame has no previous sample: step zero, still render.
        expect(updateSpy).toHaveBeenCalledTimes(1)
        expect(updateSpy).toHaveBeenLastCalledWith(0)
        expect(renderSpy).toHaveBeenCalledTimes(initialRenderCount + 1)
        expect(requestAnimationFrame).toHaveBeenCalledTimes(2)

        rafCallbacks[1](16)

        expect(updateSpy).toHaveBeenLastCalledWith(0.016)
        expect(renderSpy).toHaveBeenCalledTimes(initialRenderCount + 2)
        expect(requestAnimationFrame).toHaveBeenCalledTimes(3)

        // A huge gap is outer-clamped to maxUpdateDelta (0.1).
        rafCallbacks[2](1_000_000)

        expect(updateSpy).toHaveBeenLastCalledWith(0.1)
        expect(requestAnimationFrame).toHaveBeenCalledTimes(4)
    })

    it('renders but does not update while the game is inactive', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        const updateSpy = vi.spyOn(handle!.game, 'update')
        const renderSpy = vi.spyOn(handle!.renderer, 'render')
        const initialRenderCount = renderSpy.mock.calls.length

        rafCallbacks[0](0)
        rafCallbacks[1](100)

        expect(updateSpy).not.toHaveBeenCalled()
        expect(renderSpy).toHaveBeenCalledTimes(initialRenderCount + 2)
    })

    it('announces the run start and nothing else during plain updates', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        handle!.game.start()

        expect(statusText()).toBe('Drift started.')

        // Spawn traffic passes by (asteroids cleared) without events that
        // qualify for announcements: the live region stays untouched.
        for (let i = 0; i < 60; i++) {
            clearAsteroids(handle!.game)
            handle!.game.update(0.1)
        }

        expect(statusText()).toBe('Drift started.')
    })

    it('announces orb collection', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        handle!.game.start()
        handle!.game.pressDirection('right')
        handle!.game.update(0.1)

        // Force an orb onto the ship so one update collects it.
        const player = handle!.game.getState().player
        ;(
            handle!.game as unknown as { state: AsteroidDriftState }
        ).state.energyOrb = {
            id: 'orb-test',
            x: player.x,
            y: player.y,
            radius: 12,
            ageSeconds: 0,
        }
        clearAsteroids(handle!.game)
        handle!.game.update(0.05)

        expect(handle!.game.getState().orbsCollected).toBe(1)
        expect(statusText()).toBe('Energy orb collected.')
    })

    it('collision announces the ship loss', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        handle!.game.start()

        // The deterministic intro asteroid reaches the centered idle player
        // in about three seconds; drive the public update loop until it does.
        for (let i = 0; i < 100 && handle!.game.getState().isActive; i++) {
            handle!.game.update(0.1)
        }

        await vi.waitFor(() =>
            expect(statusText()).toBe('Collision. Ship lost.')
        )
    })

    it('manual end announces the ended drift', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        handle!.game.start()

        await handle!.game.end()

        expect(statusText()).toBe('Drift ended.')
    })

    it('full simulation announces the completed drift', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        handle!.game.start()

        for (let i = 0; i < 900; i++) {
            clearAsteroids(handle!.game)
            handle!.game.update(0.1)
        }
        vi.advanceTimersByTime(90_000)

        await vi.waitFor(() =>
            expect(statusText()).toBe(
                'Drift complete. You survived the full run.'
            )
        )
    })

    it('early wall expiry announces the ended drift with partial survival', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        handle!.game.start()

        for (let i = 0; i < 40; i++) {
            clearAsteroids(handle!.game)
            handle!.game.update(0.1)
        }
        vi.advanceTimersByTime(90_000)

        await vi.waitFor(() =>
            expect(statusText()).toBe(
                'Drift ended. The run expired before full simulation.'
            )
        )
        // Partial credit only: some simulated survival, far short of 90.
        expect(handle!.game.getGameStats().survivalSeconds).toBe(3)
    })

    it('active run beforeunload prevents navigation and sets returnValue', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        handle!.game.start()
        const event = new Event('beforeunload', { cancelable: true })
        const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
        eventReturnValueSpy = vi.spyOn(Event.prototype, 'returnValue', 'set')

        window.dispatchEvent(event)

        expect(preventDefaultSpy).toHaveBeenCalledTimes(1)
        expect(eventReturnValueSpy).toHaveBeenCalledWith(
            'You have a game in progress. Are you sure you want to leave?'
        )
    })

    it('idle/ended run beforeunload does not block', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        const idleEvent = new Event('beforeunload', { cancelable: true })
        const idlePreventDefaultSpy = vi.spyOn(idleEvent, 'preventDefault')
        window.dispatchEvent(idleEvent)
        expect(idlePreventDefaultSpy).not.toHaveBeenCalled()

        handle!.game.start()
        await handle!.game.end()
        const endedEvent = new Event('beforeunload', { cancelable: true })
        const endedPreventDefaultSpy = vi.spyOn(endedEvent, 'preventDefault')
        window.dispatchEvent(endedEvent)
        expect(endedPreventDefaultSpy).not.toHaveBeenCalled()
    })

    describe('keyboard controls', () => {
        it('maps arrows and WASD to the four directions while active', async () => {
            handle = await initAsteroidDriftGameFramework(getContainer())
            handle!.game.start()

            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowUp',
                    bubbles: true,
                })
            )
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'a', bubbles: true })
            )
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowRight',
                    bubbles: true,
                })
            )
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'S', bubbles: true })
            )

            expect(handle!.game.pressedDirections).toEqual(
                new Set(['up', 'left', 'right', 'down'])
            )
        })

        it('ignores repeat, modifier combos, editable targets, and unrelated keys', async () => {
            handle = await initAsteroidDriftGameFramework(getContainer())
            handle!.game.start()
            const input = document.createElement('input')
            const textarea = document.createElement('textarea')
            const select = document.createElement('select')
            const editable = document.createElement('div')
            editable.contentEditable = 'true'
            Object.defineProperty(editable, 'isContentEditable', {
                value: true,
            })
            document.body.append(input, textarea, select, editable)

            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowUp',
                    repeat: true,
                    bubbles: true,
                })
            )
            for (const modifier of ['ctrlKey', 'metaKey', 'altKey'] as const) {
                document.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        key: 'ArrowUp',
                        [modifier]: true,
                        bubbles: true,
                    })
                )
            }
            for (const target of [input, textarea, select, editable]) {
                target.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        key: 'ArrowUp',
                        bubbles: true,
                    })
                )
            }
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'x', bubbles: true })
            )

            expect(handle!.game.pressedDirections).toEqual(new Set())
        })

        it('does not press directions before the game starts', async () => {
            handle = await initAsteroidDriftGameFramework(getContainer())

            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowUp',
                    bubbles: true,
                })
            )

            expect(handle!.game.pressedDirections).toEqual(new Set())
        })

        it('keyup releases the mapped direction even after game end', async () => {
            handle = await initAsteroidDriftGameFramework(getContainer())
            handle!.game.start()
            await handle!.game.end()

            expect(() => {
                document.dispatchEvent(
                    new KeyboardEvent('keyup', {
                        key: 'w',
                        bubbles: true,
                    })
                )
            }).not.toThrow()
            expect(handle!.game.pressedDirections).toEqual(new Set())
        })

        it('blocks movement keydown while a dialog is open but still releases on keyup (isGameKeyBlocked)', async () => {
            const mounted = await initAsteroidDriftGameFramework(getContainer())
            handle = mounted
            if (!mounted) {
                throw new Error('framework init returned undefined')
            }
            const game = mounted.game
            game.start()

            // Baseline: a movement keydown outside any dialog presses.
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowUp',
                    bubbles: true,
                })
            )
            expect(game.pressedDirections.has('up')).toBe(true)

            // An open sheet dialog (Help/Records/Results/reward) owns the
            // keyboard: the blocked keydown must not add a thrust hold...
            const dialog = document.createElement('dialog')
            dialog.setAttribute('open', '')
            document.body.appendChild(dialog)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            expect(game.pressedDirections.has('left')).toBe(false)

            // ...while the unguarded keyup still releases the held key so
            // inputs cannot stick under the modal.
            document.dispatchEvent(
                new KeyboardEvent('keyup', {
                    key: 'ArrowUp',
                    bubbles: true,
                })
            )
            expect(game.pressedDirections.has('up')).toBe(false)

            dialog.remove()
        })

        it('window blur releases held keyboard and touch directions', async () => {
            const mounted = await initAsteroidDriftGameFramework(getContainer())
            handle = mounted
            if (!mounted) {
                throw new Error('framework init returned undefined')
            }
            const game = mounted.game
            game.start()

            // Hold a keyboard direction and a touch direction (the touch
            // hold is what the React dock's press produces). A keyup is
            // not guaranteed to reach the document if the player switches
            // tabs while holding a key, so blur must release both sources.
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowUp',
                    bubbles: true,
                })
            )
            game.pressDirection('left', 'touch')
            expect(game.pressedDirections).toEqual(new Set(['up', 'left']))

            window.dispatchEvent(new Event('blur'))

            expect(game.pressedDirections).toEqual(new Set())
        })
    })

    it('cleanup removes listeners, cancels rAF once, and is idempotent', async () => {
        handle = await initAsteroidDriftGameFramework(getContainer())
        const rendererDestroySpy = vi.spyOn(handle!.renderer, 'destroy')
        const gameDestroySpy = vi.spyOn(handle!.game, 'destroy')
        const cancelAnimationFrameSpy = vi.mocked(cancelAnimationFrame)

        handle!.cleanup()
        handle!.cleanup()
        handle!.game.start()
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
        )
        const event = new Event('beforeunload', { cancelable: true })
        const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
        window.dispatchEvent(event)

        expect(handle!.game.pressedDirections).toEqual(new Set())
        expect(preventDefaultSpy).not.toHaveBeenCalled()
        expect(cancelAnimationFrameSpy).toHaveBeenCalledTimes(1)
        expect(rendererDestroySpy).toHaveBeenCalledTimes(1)
        expect(gameDestroySpy).toHaveBeenCalledTimes(1)
    })

    it('forwards achievement/challenge completion payloads', async () => {
        const achievements = [{ id: 'first-charge' }]
        const challengeUpdates = {
            completedChallenges: [{ id: 'orbs' }],
            xpEarned: 10,
            levelUp: false,
        }
        vi.mocked(fetch).mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                newAchievements: achievements,
                challengeUpdates,
            }),
        } as Response)
        const showAchievementAward = vi.fn()
        const showChallengeComplete = vi.fn()
        vi.stubGlobal('showAchievementAward', showAchievementAward)
        vi.stubGlobal('showChallengeComplete', showChallengeComplete)

        handle = await initAsteroidDriftGameFramework(getContainer())
        handle!.game.start()
        await handle!.game.end()

        expect(showAchievementAward).toHaveBeenCalledWith(achievements)
        expect(showChallengeComplete).toHaveBeenCalledWith(challengeUpdates)
    })
})
