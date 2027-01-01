import {
    type Mock,
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest'
import { initRhythmReactorGameFramework } from './initFramework'
import { RHYTHM_REACTOR_RULES } from '@cetus/games/rhythm-reactor/types'
import { handleGameError } from '@cetus/games/core/errors'
import { RhythmReactorRenderer } from './RhythmReactorRenderer'

interface MockRendererInstance {
    canvas: HTMLCanvasElement
    initialize: Mock
    render: Mock
    destroy: Mock
    getApp: Mock
}

const h = vi.hoisted(() => ({
    rendererInstances: [] as MockRendererInstance[],
}))

vi.mock('./RhythmReactorRenderer', () => {
    class MockRhythmReactorRenderer {
        readonly canvas = document.createElement('canvas')

        initialize = vi.fn(async () => {
            document
                .getElementById('rhythm-reactor-canvas')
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
        RhythmReactorRenderer: vi.fn().mockImplementation(function () {
            return new MockRhythmReactorRenderer()
        }),
        createRhythmReactorRendererConfig: vi.fn(() => ({
            type: 'canvas',
            container: '#rhythm-reactor-canvas',
            width: RHYTHM_REACTOR_RULES.canvasWidth,
            height: RHYTHM_REACTOR_RULES.canvasHeight,
            responsive: false,
        })),
    }
})

vi.mock('@cetus/games/core/errors', async importOriginal => {
    const actual =
        await importOriginal<typeof import('@cetus/games/core/errors')>()
    return { ...actual, handleGameError: vi.fn() }
})

// React owns the HUD/dock lane buttons (HPA-1292); the initializer needs
// the board host the island ref-passes (canvas + live region) plus the
// shell HUD spans the same-tick e2e writer targets.
function setupDOM(): void {
    document.body.innerHTML = `
        <div id="rhythm-reactor-container">
            <div id="rhythm-reactor-canvas"></div>
            <p id="rhythm-reactor-status" aria-live="polite"></p>
        </div>
        <span id="rhythm-reactor-score">0</span>
        <span id="rhythm-reactor-time">60</span>
        <span id="rhythm-reactor-combo">0</span>
        <span id="rhythm-reactor-stability">60</span>
        <span id="rhythm-reactor-judgment">READY</span>
    `
}

function getContainer(): HTMLElement {
    return document.getElementById('rhythm-reactor-container') as HTMLElement
}

function statusText(): string {
    return document.getElementById('rhythm-reactor-status')?.textContent ?? ''
}

function stubFinalSave(
    handle: NonNullable<
        Awaited<ReturnType<typeof initRhythmReactorGameFramework>>
    >
): void {
    vi.spyOn(handle.game.getScoreManager(), 'saveFinalScore').mockResolvedValue(
        { success: true }
    )
}

function advanceToFirstNote(
    handle: NonNullable<
        Awaited<ReturnType<typeof initRhythmReactorGameFramework>>
    >
): void {
    handle.game.start()
    for (let index = 0; index < 20; index += 1) {
        handle.game.update(0.1)
    }
}

describe('initRhythmReactorGameFramework', () => {
    let handle: Awaited<ReturnType<typeof initRhythmReactorGameFramework>>
    let rafCallbacks: FrameRequestCallback[]
    let eventReturnValueSpy: { mockRestore: () => void } | undefined

    beforeEach(() => {
        setupDOM()
        h.rendererInstances.length = 0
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

    it('cleans a partial renderer when renderer setup fails', async () => {
        const failedRenderer = {
            initialize: vi.fn().mockRejectedValue(new Error('renderer failed')),
            destroy: vi.fn(),
            render: vi.fn(),
            getApp: vi.fn(() => ({ canvas: document.createElement('canvas') })),
        }
        vi.mocked(RhythmReactorRenderer).mockImplementationOnce(function () {
            return failedRenderer as never
        })

        expect(
            await initRhythmReactorGameFramework(getContainer())
        ).toBeUndefined()
        expect(failedRenderer.destroy).toHaveBeenCalledTimes(1)
        expect(handleGameError).toHaveBeenCalledWith(
            expect.any(Error),
            'RhythmReactor'
        )
    })

    it('uses block layout and manipulation touch behavior on the canvas', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        const el = document.querySelector<HTMLCanvasElement>(
            '#rhythm-reactor-canvas canvas'
        )!

        expect(el.style.display).toBe('block')
        expect(el.style.touchAction).toBe('manipulation')
    })

    it('maps case-insensitive DFJK keyboard input through hitLane', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        const hitLane = vi.spyOn(handle!.game, 'hitLane')
        hitLane.mockReturnValue({ accepted: true, judgment: 'miss', points: 0 })
        handle!.game.start()

        for (const key of ['D', 'F', 'J', 'K']) {
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key,
                    bubbles: true,
                    cancelable: true,
                })
            )
        }

        expect(hitLane.mock.calls.map(([lane]) => lane)).toEqual([0, 1, 2, 3])
    })

    it('ignores repeat, modifier, and editable keyboard events', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        const hitLane = vi.spyOn(handle!.game, 'hitLane')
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
                key: 'd',
                repeat: true,
                bubbles: true,
            })
        )
        for (const modifier of ['ctrlKey', 'metaKey', 'altKey'] as const) {
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'd',
                    [modifier]: true,
                    bubbles: true,
                })
            )
        }
        for (const target of [input, textarea, select, editable]) {
            target.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'd',
                    bubbles: true,
                })
            )
        }

        expect(hitLane).not.toHaveBeenCalled()
    })

    it('open-dialog and button-target keydowns never reach lane input (isGameKeyBlocked)', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        const hitLane = vi.spyOn(handle!.game, 'hitLane')
        handle!.game.start()
        const dialog = document.createElement('dialog')
        dialog.setAttribute('open', '')
        const button = document.createElement('button')
        const passthroughButton = document.createElement('button')
        passthroughButton.setAttribute('data-game-key-passthrough', '')
        document.body.append(dialog, button, passthroughButton)

        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'd', bubbles: true })
        )
        button.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'd', bubbles: true })
        )
        // Even the dock-passthrough marker cannot beat a modal: ANY open
        // dialog blocks first.
        passthroughButton.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'd', bubbles: true })
        )
        button.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        )

        expect(hitLane).not.toHaveBeenCalled()
    })

    it('dock-passthrough buttons (data-game-key-passthrough) pass DFJK through after click-focus', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        if (!handle) {
            throw new Error('framework init returned undefined')
        }
        const hitLane = vi.spyOn(handle.game, 'hitLane')
        hitLane.mockReturnValue({ accepted: true, judgment: 'miss', points: 0 })
        handle.game.start()
        // The React dock's lane buttons carry this marker (DirectionPad
        // precedent); click/Tab focus must not swallow D/F/J/K steering.
        const button = document.createElement('button')
        button.setAttribute('data-rhythm-lane', '0')
        button.setAttribute('data-game-key-passthrough', '')
        document.body.append(button)
        button.focus()
        expect(document.activeElement).toBe(button)

        button.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'd',
                bubbles: true,
                cancelable: true,
            })
        )

        expect(hitLane).toHaveBeenCalledWith(0)
    })

    it('syncs combo, stability, score, and time same-tick', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        advanceToFirstNote(handle!)
        handle!.game.hitLane(0)

        // Same-tick DOM writes are the frozen e2e contract
        // (performPerfectRhythmInput reads the HUD in the same evaluate).
        expect(
            document.getElementById('rhythm-reactor-combo')
        ).toHaveTextContent('×1')
        expect(
            document.getElementById('rhythm-reactor-stability')
        ).toHaveTextContent('64')
        expect(
            document.getElementById('rhythm-reactor-score')
        ).toHaveTextContent('100')
        expect(
            document.getElementById('rhythm-reactor-judgment')
        ).toHaveTextContent('PERFECT')

        vi.advanceTimersByTime(1000)
        expect(
            document.getElementById('rhythm-reactor-time')
        ).toHaveTextContent('59s')
    })

    it('ticks the shell clock through the countdown timer (onTimeUpdate)', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        handle!.game.start()
        // One real GameTimer second elapses: the captured onTimeUpdate
        // writes the ceil'd remainder into the shell HUD span.
        vi.advanceTimersByTime(1000)
        expect(
            document.getElementById('rhythm-reactor-time')
        ).toHaveTextContent('59s')
    })

    it('announces judgments and completion through the live region', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        stubFinalSave(handle!)
        advanceToFirstNote(handle!)
        handle!.game.hitLane(0)

        expect(statusText()).toContain('PERFECT')

        await handle!.game.end()
        expect(statusText()).toContain('complete')
    })

    it('announces a note miss as "Miss." rather than "MISS hit."', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        handle!.game.start()
        // First chart note hits at 2.0s with a 0.4s miss window; advance past
        // 2.4s without hitting it so it auto-expires into a non-stray miss.
        for (let index = 0; index < 25; index += 1) {
            handle!.game.update(0.1)
        }

        expect(handle!.game.getState().misses).toBeGreaterThan(0)
        expect(handle!.game.getState().strayPresses).toBe(0)
        expect(statusText()).toBe('Miss.')
    })

    it('reset resets the run and re-syncs the same-tick HUD', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        advanceToFirstNote(handle!)
        handle!.game.hitLane(0)
        expect(statusText()).toContain('PERFECT')

        handle!.game.reset()

        expect(handle!.game.getState()).toMatchObject({
            isActive: false,
            isPaused: false,
            isGameOver: false,
            gameStarted: false,
            timeRemaining: RHYTHM_REACTOR_RULES.duration,
            perfectHits: 0,
            goodHits: 0,
            misses: 0,
            strayPresses: 0,
            combo: 0,
            stability: RHYTHM_REACTOR_RULES.initialStability,
            lastJudgment: null,
        })
        // The same-tick writer re-syncs the HUD spans too.
        expect(
            document.getElementById('rhythm-reactor-combo')
        ).toHaveTextContent('×0')
        expect(
            document.getElementById('rhythm-reactor-time')
        ).toHaveTextContent(`${RHYTHM_REACTOR_RULES.duration}s`)
        expect(
            document.getElementById('rhythm-reactor-judgment')
        ).toHaveTextContent('READY')
        // The reset announced the ready state.
        expect(statusText()).toBe('Ready.')
    })

    it('warns beforeunload only while active', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        stubFinalSave(handle!)
        eventReturnValueSpy = vi.spyOn(Event.prototype, 'returnValue', 'set')
        handle!.game.start()

        const activeEvent = new Event('beforeunload', { cancelable: true })
        const activePreventDefaultSpy = vi.spyOn(activeEvent, 'preventDefault')
        window.dispatchEvent(activeEvent)

        expect(activePreventDefaultSpy).toHaveBeenCalledTimes(1)
        expect(eventReturnValueSpy).toHaveBeenCalledWith(
            'You have a game in progress. Are you sure you want to leave?'
        )

        await handle!.game.end()
        const endedEvent = new Event('beforeunload', { cancelable: true })
        const endedPreventDefaultSpy = vi.spyOn(endedEvent, 'preventDefault')
        window.dispatchEvent(endedEvent)

        expect(endedPreventDefaultSpy).not.toHaveBeenCalled()
    })

    it('runs one rAF update/render loop and clamps delta to maxUpdateDelta', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        const render = h.rendererInstances[0].render
        const update = vi.spyOn(handle!.game, 'update')

        expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
        handle!.game.start()
        rafCallbacks[0](0)

        expect(update).toHaveBeenLastCalledWith(0)
        expect(render).toHaveBeenCalledTimes(2)
        expect(requestAnimationFrame).toHaveBeenCalledTimes(2)

        rafCallbacks[1](1000)
        expect(update).toHaveBeenLastCalledWith(
            RHYTHM_REACTOR_RULES.maxUpdateDelta
        )
        expect(render).toHaveBeenCalledTimes(3)
        expect(requestAnimationFrame).toHaveBeenCalledTimes(3)
    })

    it('cleans up listeners and resources idempotently', async () => {
        handle = await initRhythmReactorGameFramework(getContainer())
        const rendererDestroy = vi.spyOn(handle!.renderer, 'destroy')
        const gameDestroy = vi.spyOn(handle!.game, 'destroy')
        const cancel = vi.mocked(cancelAnimationFrame)
        handle!.cleanup()
        handle!.cleanup()

        handle!.game.start()
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'd', bubbles: true })
        )
        const event = new Event('beforeunload', { cancelable: true })
        const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
        window.dispatchEvent(event)

        expect(handle!.game.getState().strayPresses).toBe(0)
        expect(preventDefaultSpy).not.toHaveBeenCalled()
        expect(cancel).toHaveBeenCalledTimes(1)
        expect(rendererDestroy).toHaveBeenCalledTimes(1)
        expect(gameDestroy).toHaveBeenCalledTimes(1)
    })
})
