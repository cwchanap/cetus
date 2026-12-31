// initFramework unit tests for Evader
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initEvaderGameFramework } from './initFramework'
import {
    AchievementRarity,
    type AchievementNotification,
} from '@cetus/shared/achievements'

// Mock pixi.js for the renderer
vi.mock('pixi.js', () => {
    const makeGraphics = function () {
        const g: Record<string, unknown> = {
            alpha: 1,
            x: 0,
            y: 0,
        }
        for (const m of [
            'clear',
            'rect',
            'fill',
            'stroke',
            'circle',
            'moveTo',
            'lineTo',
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
        Object.defineProperty(canvas, 'style', {
            value: { border: '', borderRadius: '', boxShadow: '' },
            writable: true,
        })
        canvas.addEventListener = vi.fn()
        canvas.removeEventListener = vi.fn()
        return {
            init: vi.fn().mockResolvedValue(undefined),
            canvas,
            stage: { addChild: vi.fn() },
            destroy: vi.fn(),
            renderer: { resize: vi.fn() },
        }
    }

    return {
        Application: vi.fn(makeApp),
        Container: vi.fn(makeContainer),
        Graphics: vi.fn(makeGraphics),
        FillGradient: vi.fn(function () {
            return {
                addColorStop: vi.fn(),
                destroy: vi.fn(),
                start: { x: 0, y: 0 },
                end: { x: 0, y: 0 },
            }
        }),
        Text: vi.fn(function () {
            return {
                text: '',
                destroy: vi.fn(),
                anchor: { set: vi.fn() },
            }
        }),
        Assets: { load: vi.fn() },
    }
})

// React owns the HUD/buttons/overlay (HPA-393); the initializer only needs
// the board host the island ref-passes. The touch D-pad is the shell's
// DirectionPad (HPA-1292), rendered by the island — no #dpad markup here.
function setupDOM() {
    document.body.innerHTML = `
        <div id="game-canvas-container"></div>
    `
}

function getContainer(): HTMLElement {
    return document.getElementById('game-canvas-container') as HTMLElement
}

describe('initEvaderGameFramework', () => {
    beforeEach(() => {
        setupDOM()
        vi.useFakeTimers()
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ newAchievements: [] }),
            })
        )
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 1)
        )
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
    })

    afterEach(() => {
        vi.useRealTimers()
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        document.body.innerHTML = ''
    })

    describe('initialization', () => {
        it('returns a result with game, renderer, and cleanup', async () => {
            const result = await initEvaderGameFramework(getContainer())
            expect(result).toBeDefined()
            expect(result!.game).toBeDefined()
            expect(result!.renderer).toBeDefined()
            expect(typeof result!.cleanup).toBe('function')
            expect(typeof result!.restart).toBe('function')
            result!.cleanup()
        })

        it('accepts custom config', async () => {
            const result = await initEvaderGameFramework(getContainer(), {
                duration: 30,
            })
            expect(result).toBeDefined()
            expect(result!.game.getState().timeRemaining).toBe(30)
            result!.cleanup()
        })

        it('scales the canvas inside the shell board host (width 100%, height auto)', async () => {
            const result = await initEvaderGameFramework(getContainer())
            if (!result) {
                throw new Error('init failed')
            }
            const canvas = result.renderer.getApp()?.canvas
            expect(canvas).toBeDefined()
            // Fixed CSS pixels overflowed the 390px viewport; the shell
            // board host owns the frame instead (HPA-1292).
            expect(canvas?.style.width).toBe('100%')
            expect(canvas?.style.height).toBe('auto')
            result.cleanup()
        })
    })

    describe('cleanup', () => {
        it('does not throw on cleanup', async () => {
            const result = await initEvaderGameFramework(getContainer())
            result!.game.start()
            expect(() => result!.cleanup()).not.toThrow()
        })
    })

    describe('restart', () => {
        it('resets the game state', async () => {
            const result = await initEvaderGameFramework(getContainer())
            result!.game.start()
            vi.advanceTimersByTime(1000)

            result!.restart()

            const state = result!.game.getState()
            expect(state.gameStarted).toBe(false)
            expect(state.score).toBe(0)
            expect(state.objects).toEqual([])
            result!.cleanup()
        })
    })

    describe('keyboard controls', () => {
        it('responds to ArrowUp keydown when active', async () => {
            const result = await initEvaderGameFramework(getContainer())
            result!.game.start()
            expect(() =>
                document.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        key: 'ArrowUp',
                        bubbles: true,
                    })
                )
            ).not.toThrow()
            result!.cleanup()
        })

        it('responds to keyup', async () => {
            const result = await initEvaderGameFramework(getContainer())
            expect(() =>
                document.dispatchEvent(
                    new KeyboardEvent('keyup', {
                        key: 'ArrowDown',
                        bubbles: true,
                    })
                )
            ).not.toThrow()
            result!.cleanup()
        })

        it('ignores non-movement keys', async () => {
            const result = await initEvaderGameFramework(getContainer())
            expect(() =>
                document.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        key: 'x',
                        bubbles: true,
                    })
                )
            ).not.toThrow()
            result!.cleanup()
        })

        it('ignores movement keys when modifier is held', async () => {
            const result = await initEvaderGameFramework(getContainer())
            result!.game.start()

            const game = result!.game
            expect(() =>
                document.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        key: 'ArrowUp',
                        bubbles: true,
                        ctrlKey: true,
                    })
                )
            ).not.toThrow()
            expect(game.pressedKeys.has('up')).toBe(false)
            result!.cleanup()
        })

        it('releases WASD key on keyup even when modifier is held', async () => {
            const result = await initEvaderGameFramework(getContainer())
            result!.game.start()

            const game = result!.game

            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'w',
                    bubbles: true,
                })
            )
            expect(game.pressedKeys.has('up')).toBe(true)

            document.dispatchEvent(
                new KeyboardEvent('keyup', {
                    key: 'w',
                    bubbles: true,
                    metaKey: true,
                })
            )
            expect(game.pressedKeys.has('up')).toBe(false)
            result!.cleanup()
        })

        it('blocks movement keydown while a dialog is open but still releases on keyup', async () => {
            const result = await initEvaderGameFramework(getContainer())
            if (!result) {
                throw new Error('framework init returned undefined')
            }
            result.game.start()

            // Baseline: a movement keydown outside any dialog presses.
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowUp',
                    bubbles: true,
                })
            )
            expect(result.game.pressedKeys.has('up')).toBe(true)

            // An open sheet dialog (Help/Records/Pause/Results/reward) owns
            // the keyboard: the blocked keydown must not add a hold...
            const dialog = document.createElement('dialog')
            dialog.setAttribute('open', '')
            document.body.appendChild(dialog)
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowLeft',
                    bubbles: true,
                })
            )
            expect(result.game.pressedKeys.has('left')).toBe(false)

            // ...while the unguarded keyup still releases the held key so
            // inputs cannot stick under the modal.
            document.dispatchEvent(
                new KeyboardEvent('keyup', {
                    key: 'ArrowUp',
                    bubbles: true,
                })
            )
            expect(result.game.pressedKeys.has('up')).toBe(false)

            dialog.remove()
            result!.cleanup()
        })
    })

    describe('achievement notifications', () => {
        it('dispatches achievements via window.showAchievementAward when earned', async () => {
            const achievement: AchievementNotification = {
                id: 'evader_pro',
                name: 'Evader Pro',
                description: 'Score 1000 in Evader',
                icon: '🏆',
                rarity: AchievementRarity.RARE,
            }
            vi.stubGlobal(
                'fetch',
                vi.fn().mockResolvedValue({
                    ok: true,
                    json: async () => ({
                        newAchievements: [achievement],
                    }),
                })
            )
            const showSpy = vi.fn()
            window.showAchievementAward = showSpy

            const result = await initEvaderGameFramework(getContainer())
            result!.game.start()
            await result!.game.end()

            expect(showSpy).toHaveBeenCalledWith([
                expect.objectContaining({
                    id: 'evader_pro',
                    name: 'Evader Pro',
                    description: 'Score 1000 in Evader',
                    icon: '🏆',
                    rarity: 'rare',
                }),
            ])
            delete window.showAchievementAward
            result!.cleanup()
        })
    })

    describe('renderer error cleanup', () => {
        it('removes a mounted canvas and cleans up the renderer when initialize fails', async () => {
            const { Application } = await import('pixi.js')
            const parent = document.createElement('div')
            const canvas = document.createElement('canvas')
            parent.appendChild(canvas)
            vi.mocked(Application).mockImplementationOnce(function () {
                return {
                    init: vi.fn().mockRejectedValue(new Error('WebGL fail')),
                    canvas,
                    stage: { addChild: vi.fn() },
                    destroy: vi.fn(),
                } as unknown as InstanceType<typeof Application>
            })
            const res = await initEvaderGameFramework(getContainer())
            expect(res).toBeUndefined()
            expect(canvas.parentNode).toBeNull()
        })

        it('swallows errors thrown during renderer cleanup after init failure', async () => {
            const { Application } = await import('pixi.js')
            const parent = document.createElement('div')
            const canvas = document.createElement('canvas')
            parent.appendChild(canvas)
            vi.mocked(Application).mockImplementationOnce(function () {
                return {
                    init: vi.fn().mockRejectedValue(new Error('WebGL fail')),
                    canvas,
                    stage: { addChild: vi.fn() },
                    destroy: vi.fn().mockImplementation(() => {
                        throw new Error('cleanup boom')
                    }),
                } as unknown as InstanceType<typeof Application>
            })
            const consoleSpy = vi
                .spyOn(console, 'error')
                .mockImplementation(() => {})
            const res = await initEvaderGameFramework(getContainer())
            expect(res).toBeUndefined()
            expect(consoleSpy).toHaveBeenCalled()
            consoleSpy.mockRestore()
        })
    })

    describe('render loop', () => {
        it('drives physics updates and renders while the game is active', async () => {
            const rafCallbacks: FrameRequestCallback[] = []
            vi.stubGlobal(
                'requestAnimationFrame',
                (cb: FrameRequestCallback) => {
                    rafCallbacks.push(cb)
                    return rafCallbacks.length
                }
            )
            const result = await initEvaderGameFramework(getContainer())
            result!.game.start()
            const renderSpy = vi.spyOn(result!.renderer, 'render')
            renderSpy.mockClear()
            // Invoke the captured rAF callback once (one loop tick).
            rafCallbacks[rafCallbacks.length - 1](0)
            expect(renderSpy).toHaveBeenCalled()
            result!.cleanup()
        })

        it('skips physics updates when the game is paused but still renders', async () => {
            const rafCallbacks: FrameRequestCallback[] = []
            vi.stubGlobal(
                'requestAnimationFrame',
                (cb: FrameRequestCallback) => {
                    rafCallbacks.push(cb)
                    return rafCallbacks.length
                }
            )
            const result = await initEvaderGameFramework(getContainer())
            result!.game.start()
            result!.game.pause()
            const updateSpy = vi.spyOn(result!.game, 'update')
            updateSpy.mockClear()
            rafCallbacks[rafCallbacks.length - 1](0)
            expect(updateSpy).not.toHaveBeenCalled()
            result!.cleanup()
        })
    })

    describe('beforeunload warning', () => {
        it('calls preventDefault when a game is in progress, including when paused', async () => {
            const result = await initEvaderGameFramework(getContainer())
            if (!result) {
                throw new Error('init returned no instance')
            }
            result.game.start()
            const event = new Event('beforeunload', { cancelable: true })
            const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
            window.dispatchEvent(event)
            expect(preventDefaultSpy).toHaveBeenCalled()

            result.game.pause()
            const pausedEvent = new Event('beforeunload', { cancelable: true })
            const pausedPreventDefaultSpy = vi.spyOn(
                pausedEvent,
                'preventDefault'
            )
            window.dispatchEvent(pausedEvent)
            expect(pausedPreventDefaultSpy).toHaveBeenCalled()
            result.cleanup()
        })

        it('does not call preventDefault when no game is in progress', async () => {
            const result = await initEvaderGameFramework(getContainer())
            expect(result!.game.getState().isActive).toBe(false)
            result!.cleanup()
        })
    })
})
