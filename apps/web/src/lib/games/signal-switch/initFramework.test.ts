import {
    type Mock,
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest'
import { initSignalSwitchGameFramework } from './initFramework'
import { SIGNAL_SWITCH_RULES } from '@cetus/games/signal-switch/types'
import { handleGameError } from '@cetus/games/core/errors'

const h = vi.hoisted(() => ({
    rendererInstances: [] as Array<{
        canvas: HTMLCanvasElement
        initialize: Mock
        render: Mock
        destroy: Mock
        getApp: Mock
    }>,
}))

vi.mock('./SignalSwitchRenderer', () => {
    class MockSignalSwitchRenderer {
        readonly canvas = document.createElement('canvas')

        initialize = vi.fn(async () => {
            document
                .getElementById('signal-switch-canvas')
                ?.appendChild(this.canvas)
        })

        render = vi.fn()

        destroy = vi.fn(() => {
            this.canvas.remove()
        })

        getApp = vi.fn(() => ({ canvas: this.canvas }))

        constructor() {
            h.rendererInstances.push({
                canvas: this.canvas,
                initialize: this.initialize,
                render: this.render,
                destroy: this.destroy,
                getApp: this.getApp,
            })
        }
    }

    return {
        SignalSwitchRenderer: vi.fn().mockImplementation(function () {
            return new MockSignalSwitchRenderer()
        }),
        createSignalSwitchRendererConfig: vi.fn(() => ({
            type: 'canvas',
            container: '#signal-switch-canvas',
            width: SIGNAL_SWITCH_RULES.canvasWidth,
            height: SIGNAL_SWITCH_RULES.canvasHeight,
            responsive: false,
        })),
    }
})

vi.mock('@cetus/games/core/errors', async importOriginal => {
    const actual =
        await importOriginal<typeof import('@cetus/games/core/errors')>()
    return { ...actual, handleGameError: vi.fn() }
})

// React owns the HUD/dock gate buttons (HPA-1292); the initializer needs
// the board host the island ref-passes (canvas + live region inside).
function setupDOM(): void {
    document.body.innerHTML = `
        <div id="signal-switch-container">
            <div id="signal-switch-canvas"></div>
            <p id="signal-switch-status" aria-live="polite"></p>
        </div>
    `
}

function getContainer(): HTMLElement {
    return document.getElementById('signal-switch-container') as HTMLElement
}

function statusText(): string {
    return document.getElementById('signal-switch-status')!.textContent ?? ''
}

function stubFinalSave(
    handle: NonNullable<
        Awaited<ReturnType<typeof initSignalSwitchGameFramework>>
    >
): void {
    vi.spyOn(handle.game.getScoreManager(), 'saveFinalScore').mockResolvedValue(
        {
            success: true,
        }
    )
}

describe('initSignalSwitchGameFramework', () => {
    let handle: Awaited<ReturnType<typeof initSignalSwitchGameFramework>>
    let rafCallbacks: FrameRequestCallback[]
    let eventReturnValueSpy: { mockRestore: () => void } | undefined
    const originalRandom = Math.random

    beforeEach(() => {
        setupDOM()
        h.rendererInstances.length = 0
        rafCallbacks = []
        eventReturnValueSpy = undefined
        Math.random = originalRandom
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
        Math.random = originalRandom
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
        const { SignalSwitchRenderer } = await import('./SignalSwitchRenderer')
        vi.mocked(SignalSwitchRenderer).mockImplementationOnce(function () {
            return failedRenderer as never
        })

        expect(
            await initSignalSwitchGameFramework(getContainer())
        ).toBeUndefined()
        expect(failedRenderer.destroy).toHaveBeenCalledTimes(1)
        expect(handleGameError).toHaveBeenCalledWith(
            expect.any(Error),
            'SignalSwitch'
        )
    })

    it('valid init renders exactly once and returns one handle', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())

        expect(handle).toBeDefined()
        expect(handle!.getGame()).toBe(handle!.game)
        expect(handle!.getState()).toEqual(handle!.game.getState())
        expect(h.rendererInstances).toHaveLength(1)
        expect(h.rendererInstances[0].render).toHaveBeenCalledTimes(1)
    })

    it('starts exactly one rAF update/render loop without state-change rendering', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        const renderMock = h.rendererInstances[0].render
        const updateSpy = vi.spyOn(handle!.game, 'update')
        const initialRenderCount = renderMock.mock.calls.length

        expect(initialRenderCount).toBe(1)
        expect(requestAnimationFrame).toHaveBeenCalledTimes(1)

        handle!.game.start()
        expect(renderMock).toHaveBeenCalledTimes(initialRenderCount)

        rafCallbacks[0](0)
        expect(updateSpy).toHaveBeenCalledTimes(1)
        expect(updateSpy).toHaveBeenLastCalledWith(0)
        expect(renderMock).toHaveBeenCalledTimes(initialRenderCount + 1)
        expect(requestAnimationFrame).toHaveBeenCalledTimes(2)

        rafCallbacks[1](16)
        expect(updateSpy).toHaveBeenLastCalledWith(0.016)
        expect(handle!.game.getState().drones[0]?.x).toBeGreaterThan(
            SIGNAL_SWITCH_RULES.droneSpawnX
        )
        expect(renderMock).toHaveBeenCalledTimes(initialRenderCount + 2)
        expect(requestAnimationFrame).toHaveBeenCalledTimes(3)
    })

    it('keyboard 1-4 cycles the matching lane', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        handle!.game.start()

        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: '2', bubbles: true })
        )
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: '9', bubbles: true })
        )

        const gateSignals = handle!.game.getState().gateSignals
        expect(gateSignals[1]).toBe('magenta')
        expect(gateSignals[0]).toBe('cyan')
    })

    it('ignores repeat/modifier/editable keyboard targets', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        handle!.game.start()
        const input = document.createElement('input')
        const textarea = document.createElement('textarea')
        const select = document.createElement('select')
        const editable = document.createElement('div')
        editable.contentEditable = 'true'
        Object.defineProperty(editable, 'isContentEditable', { value: true })
        document.body.append(input, textarea, select, editable)

        document.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: '1',
                repeat: true,
                bubbles: true,
            })
        )
        for (const modifier of ['ctrlKey', 'metaKey', 'altKey'] as const) {
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: '1',
                    [modifier]: true,
                    bubbles: true,
                })
            )
        }
        for (const target of [input, textarea, select, editable]) {
            target.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: '1',
                    bubbles: true,
                })
            )
        }

        expect(handle!.game.getState().gateSignals[0]).toBe('cyan')
    })

    it('open-dialog and button-target keydowns never reach lane input (isGameKeyBlocked)', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        handle!.game.start()
        const dialog = document.createElement('dialog')
        dialog.setAttribute('open', '')
        const button = document.createElement('button')
        const passthroughButton = document.createElement('button')
        passthroughButton.setAttribute('data-game-key-passthrough', '')
        document.body.append(dialog, button, passthroughButton)

        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: '1', bubbles: true })
        )
        button.dispatchEvent(
            new KeyboardEvent('keydown', { key: '1', bubbles: true })
        )
        // Even the dock-passthrough marker cannot beat a modal: ANY open
        // dialog blocks first.
        passthroughButton.dispatchEvent(
            new KeyboardEvent('keydown', { key: '1', bubbles: true })
        )

        if (!handle) {
            throw new Error('framework init returned undefined')
        }
        expect(handle.game.getState().gateSignals[0]).toBe('cyan')
    })

    it('dock-passthrough buttons (data-game-key-passthrough) pass lane keys through after click-focus', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        if (!handle) {
            throw new Error('framework init returned undefined')
        }
        handle.game.start()
        // The React dock's gate buttons carry this marker (DirectionPad
        // precedent); click/Tab focus must not swallow 1–4 steering.
        const button = document.createElement('button')
        button.setAttribute('data-signal-lane', '0')
        button.setAttribute('data-game-key-passthrough', '')
        document.body.append(button)
        button.focus()
        expect(document.activeElement).toBe(button)

        button.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: '1',
                bubbles: true,
                cancelable: true,
            })
        )

        expect(handle.game.getState().gateSignals[0]).toBe('magenta')
    })

    it('prevents default only on a successful key cycle', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())

        const idleEvent = new KeyboardEvent('keydown', {
            key: '1',
            bubbles: true,
            cancelable: true,
        })
        document.dispatchEvent(idleEvent)
        expect(idleEvent.defaultPrevented).toBe(false)

        handle!.game.start()
        const activeEvent = new KeyboardEvent('keydown', {
            key: '1',
            bubbles: true,
            cancelable: true,
        })
        document.dispatchEvent(activeEvent)
        expect(activeEvent.defaultPrevented).toBe(true)
    })

    it('overrides Pixi inline canvas dimensions to preserve aspect ratio', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        const el = document.querySelector<HTMLCanvasElement>(
            '#signal-switch-canvas canvas'
        )!

        expect(el.style.width).toBe('100%')
        expect(el.style.height).toBe('auto')
        expect(el.style.display).toBe('block')
        expect(el.style.touchAction).toBe('manipulation')
    })

    it('announces lane unlocks but not ordinary gate changes', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        ;(
            handle!.game as unknown as { config: { gateX: number } }
        ).config.gateX = 1_000_000
        handle!.game.start()

        for (let i = 0; i < 300; i += 1) {
            handle!.game.update(0.1)
        }

        expect(statusText()).toBe('Lane 3 online.')

        // A gate change (keyboard lane 1) must not overwrite the unlock
        // announcement.
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: '1', bubbles: true })
        )
        expect(statusText()).toBe('Lane 3 online.')
    })

    it('announces remaining integrity after a crash', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        handle!.game.start()

        // The authored teaching drone (magenta) hits the untouched cyan gate
        // deterministically; drive updates until integrity drops.
        for (
            let i = 0;
            i < 200 &&
            handle!.game.getState().integrity ===
                SIGNAL_SWITCH_RULES.startingIntegrity;
            i += 1
        ) {
            handle!.game.update(0.1)
        }

        expect(handle!.game.getState().integrity).toBe(
            SIGNAL_SWITCH_RULES.startingIntegrity - 1
        )
        expect(statusText()).toContain(
            String(SIGNAL_SWITCH_RULES.startingIntegrity - 1)
        )
    })

    it('reset resets the run and announces nothing until the next unlock', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        ;(
            handle!.game as unknown as { config: { gateX: number } }
        ).config.gateX = 1_000_000
        handle!.game.start()
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: '1', bubbles: true })
        )
        expect(
            handle!.game.getState().gateSignals.some(s => s === 'magenta')
        ).toBe(true)

        handle!.game.reset()

        expect(handle!.game.getState()).toMatchObject({
            isActive: false,
            gameStarted: false,
            isGameOver: false,
            integrity: SIGNAL_SWITCH_RULES.startingIntegrity,
            safePasses: 0,
            combo: 0,
        })
        expect(
            handle!.game.getState().gateSignals.every(s => s === 'cyan')
        ).toBe(true)
    })

    it('systems failure announces the lost signal and disables the gates', async () => {
        Math.random = () => 0
        handle = await initSignalSwitchGameFramework(getContainer())
        stubFinalSave(handle!)
        handle!.game.start()

        for (let i = 0; i < 400 && handle!.game.getState().isActive; i += 1) {
            handle!.game.update(0.1)
        }

        await vi.waitFor(() =>
            expect(statusText()).toBe('Signal lost. Systems failed.')
        )
    })

    it('manual end announces the ended shift', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        stubFinalSave(handle!)
        handle!.game.start()

        await handle!.game.end()

        expect(statusText()).toBe('Shift ended.')
    })

    it('timeout announces the completed shift and disables the gates', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        ;(
            handle!.game as unknown as { config: { gateX: number } }
        ).config.gateX = 1_000_000
        stubFinalSave(handle!)
        handle!.game.start()

        vi.advanceTimersByTime(90_000)
        await vi.waitFor(() =>
            expect(statusText()).toBe(
                'Shift complete. You survived the full run.'
            )
        )
    })

    it('active run beforeunload prevents navigation and sets returnValue', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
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
        handle = await initSignalSwitchGameFramework(getContainer())
        const idleEvent = new Event('beforeunload', { cancelable: true })
        const idlePreventDefaultSpy = vi.spyOn(idleEvent, 'preventDefault')
        window.dispatchEvent(idleEvent)
        expect(idlePreventDefaultSpy).not.toHaveBeenCalled()

        stubFinalSave(handle!)
        handle!.game.start()
        await handle!.game.end()
        const endedEvent = new Event('beforeunload', { cancelable: true })
        const endedPreventDefaultSpy = vi.spyOn(endedEvent, 'preventDefault')
        window.dispatchEvent(endedEvent)
        expect(endedPreventDefaultSpy).not.toHaveBeenCalled()
    })

    it('cleanup removes listeners, cancels rAF, destroys once, and is idempotent', async () => {
        handle = await initSignalSwitchGameFramework(getContainer())
        const rendererDestroySpy = vi.spyOn(handle!.renderer, 'destroy')
        const gameDestroySpy = vi.spyOn(handle!.game, 'destroy')
        const cancelAnimationFrameSpy = vi.mocked(cancelAnimationFrame)

        handle!.cleanup()
        handle!.cleanup()
        handle!.game.start()
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: '1', bubbles: true })
        )
        const event = new Event('beforeunload', { cancelable: true })
        const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
        window.dispatchEvent(event)

        expect(handle!.game.getState().gateSignals[0]).toBe('cyan')
        expect(preventDefaultSpy).not.toHaveBeenCalled()
        expect(cancelAnimationFrameSpy).toHaveBeenCalledTimes(1)
        expect(rendererDestroySpy).toHaveBeenCalledTimes(1)
        expect(gameDestroySpy).toHaveBeenCalledTimes(1)
    })

    it('forwards achievement/challenge completion payloads', async () => {
        const achievements = [{ id: 'first-shift' }]
        const challengeUpdates = {
            completedChallenges: [{ id: 'safe-passes' }],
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

        handle = await initSignalSwitchGameFramework(getContainer())
        handle!.game.start()
        await handle!.game.end()

        expect(showAchievementAward).toHaveBeenCalledWith(achievements)
        expect(showChallengeComplete).toHaveBeenCalledWith(challengeUpdates)
    })
})
