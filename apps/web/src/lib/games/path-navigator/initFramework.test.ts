import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initPathNavigatorGameFramework } from './initFramework'

// Mock score service (used by BaseGame saveFinalScore fallback path)
vi.mock('@/lib/services/scoreService', () => ({
    saveGameScore: vi.fn().mockResolvedValue({ success: true }),
    submitScore: vi.fn().mockResolvedValue({
        success: true,
        newAchievements: [],
    }),
}))

// Mock pixi.js so the renderer can initialize in jsdom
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
            'poly',
        ]) {
            g[m] = vi.fn(() => g)
        }
        g['destroy'] = vi.fn()
        return g
    }
    const makeContainer = function () {
        return {
            addChild: vi.fn(),
            removeChild: vi.fn(),
            removeChildren: vi.fn(),
            destroy: vi.fn(),
            x: 0,
            y: 0,
        }
    }
    const makeApp = function () {
        const canvas = document.createElement('canvas')
        Object.assign(canvas, { width: 800, height: 600 })
        Object.defineProperty(canvas, 'style', {
            value: { border: '', borderRadius: '', cursor: '' },
            writable: true,
        })
        canvas.getBoundingClientRect = vi.fn().mockReturnValue({
            left: 0,
            top: 0,
            width: 800,
            height: 600,
        })
        return {
            init: vi.fn().mockResolvedValue(undefined),
            canvas,
            stage: { addChild: vi.fn() },
            renderer: { resize: vi.fn() },
            destroy: vi.fn(),
        }
    }
    return {
        Application: vi.fn(makeApp),
        Container: vi.fn(makeContainer),
        Graphics: vi.fn(makeGraphics),
        Assets: { load: vi.fn() },
        Text: vi.fn(),
        Sprite: vi.fn(),
        Texture: { EMPTY: {} },
    }
})

function setupDOM() {
    // React owns the HUD/buttons/overlay (HPA-393); the initializer only
    // needs the board host the island ref-passes.
    document.body.innerHTML = `
        <div id="path-navigator-container"></div>
    `
}

function getContainer(): HTMLElement {
    return document.getElementById('path-navigator-container') as HTMLElement
}

describe('initPathNavigatorGameFramework', () => {
    let instance:
        Awaited<ReturnType<typeof initPathNavigatorGameFramework>> | undefined

    beforeEach(() => {
        setupDOM()
        vi.clearAllMocks()
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 1)
        )
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ success: true }),
            })
        )
    })

    afterEach(() => {
        if (instance) {
            try {
                instance.cleanup()
            } catch {
                // ignore
            }
            instance = undefined
        }
        vi.unstubAllGlobals()
        document.body.innerHTML = ''
    })

    describe('initialization', () => {
        it('should return an instance with the framework API', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            expect(instance).toBeDefined()
            expect(instance!.game).toBeDefined()
            expect(instance!.renderer).toBeDefined()
            expect(typeof instance!.cleanup).toBe('function')
            expect(typeof instance!.restart).toBe('function')
            expect(typeof instance!.endGame).toBe('function')
            expect(typeof instance!.getState).toBe('function')
        })
    })

    describe('game lifecycle', () => {
        it('endGame should end the run and report game over', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            instance!.game.start()
            await instance!.endGame()

            await vi.waitFor(() => {
                expect(instance!.getState().isGameOver).toBe(true)
            })
        })

        it('restart should reset the game state', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            instance!.game.start()
            instance!.restart()

            const state = instance!.getState()
            expect(state.isActive).toBe(false)
            expect(state.currentLevel).toBe(1)
            expect(state.score).toBe(0)
        })
    })

    describe('keyboard controls', () => {
        it('should not move the cursor before the game starts', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            const stateBefore = instance!.getState()
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'ArrowUp' })
            )
            const stateAfter = instance!.getState()
            expect(stateAfter.cursor.x).toBe(stateBefore.cursor.x)
            expect(stateAfter.cursor.y).toBe(stateBefore.cursor.y)
        })

        it('should move the cursor with arrow keys once started', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            instance!.game.start()

            const beforeX = instance!.getState().cursor.x
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'ArrowRight' })
            )
            const afterX = instance!.getState().cursor.x
            expect(afterX).not.toBe(beforeX)
        })

        it('should ignore non-arrow keys', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            instance!.game.start()

            const beforeX = instance!.getState().cursor.x
            const beforeY = instance!.getState().cursor.y
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Enter' })
            )
            const afterX = instance!.getState().cursor.x
            const afterY = instance!.getState().cursor.y
            expect(afterX).toBe(beforeX)
            expect(afterY).toBe(beforeY)
        })
    })

    describe('keyboard guard (HPA-1292)', () => {
        it('should not move the cursor while a dialog is open, then move after it closes', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            const nav = instance
            if (!nav) {
                throw new Error('init returned no instance')
            }
            nav.game.start()

            const dialog = document.createElement('dialog')
            dialog.setAttribute('open', '')
            document.body.appendChild(dialog)
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'ArrowRight' })
            )
            expect(nav.getState().cursor.x).toBe(50)

            dialog.remove()
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'ArrowRight' })
            )
            expect(nav.getState().cursor.x).toBe(75)
        })
    })

    describe('movePlayer (HPA-1292 shared D-pad step)', () => {
        it('should apply the same 25px clamped cardinal step as the arrow keys', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            const nav = instance
            if (!nav) {
                throw new Error('init returned no instance')
            }
            nav.game.start()

            nav.movePlayer('right')
            expect(nav.getState().cursor.x).toBe(75)

            nav.movePlayer('up')
            expect(nav.getState().cursor.y).toBe(275)
        })

        it('should not move before the run starts', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            const nav = instance
            if (!nav) {
                throw new Error('init returned no instance')
            }

            nav.movePlayer('right')

            expect(nav.getState().cursor.x).toBe(50)
        })

        it('should clamp the step at all four board boundaries', async () => {
            // One fresh run per edge (a clamped edge step can leave the
            // path, which ends the run); the step must land exactly on the
            // boundary value, never past it (0 / width / height).
            const edges = [
                {
                    direction: 'left',
                    seed: { x: 10, y: 300 },
                    expected: { x: 0, y: 300 },
                },
                {
                    direction: 'right',
                    seed: { x: 790, y: 300 },
                    expected: { x: 800, y: 300 },
                },
                {
                    direction: 'up',
                    seed: { x: 400, y: 10 },
                    expected: { x: 400, y: 0 },
                },
                {
                    direction: 'down',
                    seed: { x: 400, y: 590 },
                    expected: { x: 400, y: 600 },
                },
            ] as const

            for (const edge of edges) {
                instance?.cleanup()
                instance = await initPathNavigatorGameFramework(getContainer())
                const nav = instance
                if (!nav) {
                    throw new Error('init returned no instance')
                }
                nav.game.start()
                nav.game.setCursorPosition(edge.seed.x, edge.seed.y)

                nav.movePlayer(edge.direction)

                expect(nav.getState().cursor.x).toBe(edge.expected.x)
                expect(nav.getState().cursor.y).toBe(edge.expected.y)
            }
        })
    })

    describe('canvas sizing (HPA-1292)', () => {
        it('should scale the canvas to the shell host (100% width, auto height)', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            const nav = instance
            if (!nav) {
                throw new Error('init returned no instance')
            }

            const app = nav.renderer.getApp()
            if (!app) {
                throw new Error('renderer returned no app')
            }
            expect(app.canvas.style.width).toBe('100%')
            expect(app.canvas.style.height).toBe('auto')
        })
    })

    describe('beforeunload warning', () => {
        it('should call preventDefault while active, including when paused', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            const nav = instance
            if (!nav) {
                throw new Error('init returned no instance')
            }
            nav.game.start()

            const activeEvent = new Event('beforeunload', { cancelable: true })
            const activePreventDefault = vi.spyOn(activeEvent, 'preventDefault')
            window.dispatchEvent(activeEvent)
            expect(activePreventDefault).toHaveBeenCalled()

            nav.game.pause()
            const pausedEvent = new Event('beforeunload', { cancelable: true })
            const pausedPreventDefault = vi.spyOn(pausedEvent, 'preventDefault')
            window.dispatchEvent(pausedEvent)
            expect(pausedPreventDefault).toHaveBeenCalled()
        })
    })

    describe('cleanup', () => {
        it('should not throw and should tear down listeners', async () => {
            instance = await initPathNavigatorGameFramework(getContainer())
            expect(() => instance!.cleanup()).not.toThrow()
            instance = undefined
        })
    })
})
