// 2048 controller tests (HPA-1291): mount() owns only the board initializer
// lifetime — it awaits and returns the init handle, keeps the
// visibility/pagehide lifecycle and cleans a handle exactly once on abort
// (including a late handle after abort). No shell chrome or sheet DOM.
import {
    type Mock,
    describe,
    it,
    expect,
    vi,
    beforeEach,
    afterEach,
} from 'vitest'

const { initMock } = vi.hoisted(() => ({
    initMock: vi.fn(),
}))

vi.mock('@/lib/games/2048/initFramework', () => ({
    init2048GameFramework: initMock,
}))

import { mount } from './controller'

interface FakeHandle {
    game: {
        pause: Mock
    }
    renderer: Record<string, never>
    cleanup: Mock
    restart: Mock
    getState: Mock
    endGame: Mock
    undo: Mock
    getDecision: Mock
    acknowledgeWin: Mock
    undoFromDecision: Mock
    setSound: Mock
    setReducedMotion: Mock
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function makeHandle(): FakeHandle {
    return {
        game: {
            pause: vi.fn(),
        },
        renderer: {},
        cleanup: vi.fn(),
        restart: vi.fn(),
        getState: vi.fn(),
        endGame: vi.fn().mockResolvedValue(undefined),
        undo: vi.fn(() => true),
        getDecision: vi.fn(() => null),
        acknowledgeWin: vi.fn(() => null),
        undoFromDecision: vi.fn(() => null),
        setSound: vi.fn(),
        setReducedMotion: vi.fn(),
    }
}

describe('2048 controller', () => {
    let host: HTMLElement
    let abort: AbortController
    let handle: FakeHandle

    beforeEach(() => {
        vi.clearAllMocks()
        abort = new AbortController()
        handle = makeHandle()
        document.body.innerHTML = `
            <div id="host">
                <button id="start-btn">decoy-start</button>
                <button id="end-btn">decoy-end</button>
                <button id="pause-btn">decoy-pause</button>
                <button id="reset-btn">decoy-reset</button>
                <button id="restart-btn">decoy-restart</button>
                <span id="score-display">decoy-score</span>
                <div id="game-over-overlay" class="hidden"></div>
                <span id="custom-final-score">decoy-final</span>
                <span id="final-moves">decoy-moves</span>
                <div id="load-status">decoy-load</div>
                <div id="game-error" class="hidden"></div>
            </div>
        `
        host = document.getElementById('host')!
        delete (window as Window & { game2048?: unknown }).game2048
        initMock.mockResolvedValue(handle)
    })

    afterEach(() => {
        if (!abort.signal.aborted) {
            abort.abort()
        }
        delete (window as Window & { game2048?: unknown }).game2048
        document.body.innerHTML = ''
    })

    it('awaits and returns the init handle with the 2048 renderer overrides', async () => {
        const result = await mount(host, abort.signal)
        expect(result).toBe(handle)
        expect(initMock).toHaveBeenCalledTimes(1)
        expect(initMock).toHaveBeenCalledWith({
            tileSize: 142.5,
            gap: 14,
            gameWidth: 640,
            gameHeight: 640,
            animationDuration: 110,
        })
        // No shell chrome DOM is touched (the legacy chrome IDs stay inert).
        expect(
            (document.getElementById('start-btn') as HTMLButtonElement)
                .textContent
        ).toBe('decoy-start')
        expect(document.getElementById('score-display')!.textContent).toBe(
            'decoy-score'
        )
        expect(document.getElementById('custom-final-score')!.textContent).toBe(
            'decoy-final'
        )
        expect(document.getElementById('final-moves')!.textContent).toBe(
            'decoy-moves'
        )
        expect(
            document
                .getElementById('game-over-overlay')!
                .classList.contains('hidden')
        ).toBe(true)
        expect(document.getElementById('load-status')!.textContent).toBe(
            'decoy-load'
        )
        expect(
            (window as Window & { game2048?: unknown }).game2048
        ).toBeUndefined()
    })

    it('does not require or touch any legacy sheet/chrome DOM', async () => {
        document.body.innerHTML = '<div id="host"></div>'
        host = document.getElementById('host')!
        const result = await mount(host, abort.signal)
        expect(result).toBe(handle)
    })

    it('resolves undefined when init yields no handle', async () => {
        initMock.mockResolvedValue(undefined)
        const result = await mount(host, abort.signal)
        expect(result).toBeUndefined()
        expect(handle.cleanup).not.toHaveBeenCalled()
    })

    it('catches init rejection, logs and resolves undefined without chrome writes', async () => {
        const consoleSpy = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {})
        initMock.mockRejectedValue(new Error('init fail'))
        const result = await mount(host, abort.signal)
        expect(result).toBeUndefined()
        expect(consoleSpy).toHaveBeenCalled()
        expect(document.getElementById('load-status')!.textContent).toBe(
            'decoy-load'
        )
        expect(
            document.getElementById('game-error')!.classList.contains('hidden')
        ).toBe(true)
        consoleSpy.mockRestore()
    })

    it('returns undefined immediately when the signal is already aborted', async () => {
        abort.abort()
        const result = await mount(host, abort.signal)
        expect(result).toBeUndefined()
        expect(initMock).not.toHaveBeenCalled()
    })

    it('cleans up a late-arriving handle once when aborted mid-init', async () => {
        let resolveInit!: (value: FakeHandle) => void
        initMock.mockImplementation(
            () =>
                new Promise(resolve => {
                    resolveInit = resolve
                })
        )
        const pending = mount(host, abort.signal)
        abort.abort()
        resolveInit(handle)
        await expect(pending).resolves.toBeUndefined()
        await flush()
        expect(handle.cleanup).toHaveBeenCalledTimes(1)
    })

    it('abort after init cleans the handle once and removes lifecycle listeners', async () => {
        await mount(host, abort.signal)
        abort.abort()
        expect(handle.cleanup).toHaveBeenCalledTimes(1)
        abort.abort()
        expect(handle.cleanup).toHaveBeenCalledTimes(1)

        // The pagehide listener must not survive abort (the legacy leak).
        const persisted = new Event('pagehide') as PageTransitionEvent
        Object.defineProperty(persisted, 'persisted', { value: true })
        window.dispatchEvent(persisted)
        expect(handle.game.pause).not.toHaveBeenCalled()
        const spy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        document.dispatchEvent(new Event('visibilitychange'))
        expect(handle.game.pause).not.toHaveBeenCalled()
        spy.mockRestore()
    })

    it('pauses on a persisted pagehide but cleans up once on a real unload', async () => {
        await mount(host, abort.signal)
        const persisted = new Event('pagehide') as PageTransitionEvent
        Object.defineProperty(persisted, 'persisted', { value: true })
        window.dispatchEvent(persisted)
        expect(handle.game.pause).toHaveBeenCalledTimes(1)
        expect(handle.cleanup).not.toHaveBeenCalled()

        const unload = new Event('pagehide') as PageTransitionEvent
        Object.defineProperty(unload, 'persisted', { value: false })
        window.dispatchEvent(unload)
        expect(handle.cleanup).toHaveBeenCalledTimes(1)
        // The abort that follows an unload must not double-clean.
        abort.abort()
        expect(handle.cleanup).toHaveBeenCalledTimes(1)
    })

    it('cleans a late handle once when pagehide unloads mid-init', async () => {
        let resolveInit!: (value: FakeHandle) => void
        initMock.mockImplementation(
            () =>
                new Promise(resolve => {
                    resolveInit = resolve
                })
        )
        const pending = mount(host, abort.signal)
        const unload = new Event('pagehide') as PageTransitionEvent
        Object.defineProperty(unload, 'persisted', { value: false })
        window.dispatchEvent(unload)
        resolveInit(handle)
        await expect(pending).resolves.toBeUndefined()
        expect(handle.cleanup).toHaveBeenCalledTimes(1)
    })

    it('pauses when the page becomes hidden', async () => {
        await mount(host, abort.signal)
        const spy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        document.dispatchEvent(new Event('visibilitychange'))
        expect(handle.game.pause).toHaveBeenCalledTimes(1)
        spy.mockRestore()
    })
})
