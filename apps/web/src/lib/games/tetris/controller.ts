/**
 * Tetris Challenge controller (HPA-1291): bridges the island's board host and
 * abort lifetime to the game initializer. mount() awaits and returns the
 * initializer handle (the island builds the BaseGame session from it), keeps
 * the pagehide/visibility lifecycle and cleans the handle exactly once on
 * abort — including a handle that arrives after the abort. React owns the
 * shell chrome, sheets, preferences and records; no legacy panel/sheet DOM
 * is read or written here.
 */
import {
    initTetrisGameFramework,
    type TetrisInitResult,
} from '@/lib/games/tetris/initFramework'

export async function mount(
    _host: HTMLElement,
    signal: AbortSignal
): Promise<TetrisInitResult | undefined> {
    if (signal.aborted) {
        return undefined
    }

    let disposed = false
    let handle: TetrisInitResult | undefined
    let cleaned = false

    const cleanupHandle = () => {
        if (!handle || cleaned) {
            return
        }
        cleaned = true
        handle.cleanup()
    }

    const detachLifecycle = () => {
        window.removeEventListener('pagehide', onPageHide)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        signal.removeEventListener('abort', onAbort)
    }

    const onPageHide = (event: PageTransitionEvent) => {
        if (event.persisted) {
            handle?.game.pause()
            return
        }
        disposed = true
        detachLifecycle()
        cleanupHandle()
    }

    const onVisibilityChange = () => {
        if (document.hidden) {
            handle?.game.pause()
        }
    }

    const onAbort = () => {
        disposed = true
        detachLifecycle()
        cleanupHandle()
    }

    window.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisibilityChange)
    signal.addEventListener('abort', onAbort, { once: true })

    try {
        handle = await initTetrisGameFramework({
            blockSize: 32,
            gameWidth: 320,
            gameHeight: 640,
            backgroundColor: 0x070b16,
            gridColor: 0xeaf6ff,
        })
    } catch (error) {
        if (!disposed) {
            console.error('Failed to initialize Tetris Challenge:', error)
        }
        detachLifecycle()
        return undefined
    }

    if (!handle) {
        detachLifecycle()
        return undefined
    }

    if (disposed) {
        cleanupHandle()
        return undefined
    }

    return handle
}
