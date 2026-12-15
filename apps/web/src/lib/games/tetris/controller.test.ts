// Tetris controller tests (HPA-1291): mount() owns only the board
// initializer lifetime — it awaits and returns the init handle, keeps the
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

vi.mock('@/lib/games/tetris/initFramework', () => ({
    initTetrisGameFramework: initMock,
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
    setPreferences: Mock
    setSound: Mock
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
        setPreferences: vi.fn(),
        setSound: vi.fn(),
    }
}

describe('tetris controller', () => {
    let host: HTMLElement
    let abort: AbortController
    let handle: FakeHandle

    beforeEach(() => {
        vi.clearAllMocks()
        abort = new AbortController()
        handle = makeHandle()
        document.body.innerHTML = `
            <div id="host">
                <button id="start-btn">Loading</button>
                <button id="end-btn">End</button>
                <button id="pause-btn">Pause</button>
                <button id="reset-btn">Reset</button>
                <button id="restart-btn">Restart</button>
                <button id="play-again-btn">Again</button>
                <button id="hold-btn">Hold</button>
                <p id="score">decoy-score</p>
                <p id="level">decoy-level</p>
                <p id="lines">decoy-lines</p>
                <p id="final-score">decoy-final</p>
                <div id="game-over-overlay" class="hidden"></div>
                <p id="game-error" class="hidden">err</p>
            </div>
        `
        host = document.getElementById('host')!
        delete (window as Window & { tetrisGame?: unknown }).tetrisGame
        initMock.mockResolvedValue(handle)
    })

    afterEach(() => {
        if (!abort.signal.aborted) {
            abort.abort()
        }
        delete (window as Window & { tetrisGame?: unknown }).tetrisGame
        document.body.innerHTML = ''
    })

    it('awaits and returns the init handle with the Tetris renderer overrides', async () => {
        const result = await mount(host, abort.signal)
        expect(result).toBe(handle)
        expect(initMock).toHaveBeenCalledTimes(1)
        expect(initMock).toHaveBeenCalledWith({
            blockSize: 32,
            gameWidth: 320,
            gameHeight: 640,
            backgroundColor: 0x070b16,
            gridColor: 0xeaf6ff,
        })
        // No shell chrome DOM is touched (the legacy chrome IDs stay inert).
        expect(
            (document.getElementById('start-btn') as HTMLButtonElement)
                .textContent
        ).toBe('Loading')
        expect(document.getElementById('score')!.textContent).toBe(
            'decoy-score'
        )
        expect(document.getElementById('level')!.textContent).toBe(
            'decoy-level'
        )
        expect(document.getElementById('lines')!.textContent).toBe(
            'decoy-lines'
        )
        expect(document.getElementById('final-score')!.textContent).toBe(
            'decoy-final'
        )
        expect(
            document
                .getElementById('game-over-overlay')!
                .classList.contains('hidden')
        ).toBe(true)
        expect(
            document.getElementById('game-error')!.classList.contains('hidden')
        ).toBe(true)
        expect(
            (window as Window & { tetrisGame?: unknown }).tetrisGame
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
        expect(
            (document.getElementById('start-btn') as HTMLButtonElement)
                .textContent
        ).toBe('Loading')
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

    it('abort after init cleans the handle once and detaches lifecycle listeners', async () => {
        await mount(host, abort.signal)
        abort.abort()
        expect(handle.cleanup).toHaveBeenCalledTimes(1)
        abort.abort()
        expect(handle.cleanup).toHaveBeenCalledTimes(1)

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
