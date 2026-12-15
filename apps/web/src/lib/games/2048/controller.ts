/**
 * 2048 controller (HPA-1291): bridges the island's board host and abort
 * lifetime to the game initializer. mount() awaits and returns the
 * initializer handle (the island builds the BaseGame session from it), keeps
 * the pagehide/visibility lifecycle and cleans the handle exactly once on
 * abort — including a handle that arrives after the abort. React owns the
 * shell chrome, HUD, decision/results sheets, preferences and records; no
 * legacy panel/sheet DOM is read or written here.
 */
import {
    init2048GameFramework,
    type Game2048InitResult,
} from '@/lib/games/2048/initFramework'

export async function mount(
    _host: HTMLElement,
    signal: AbortSignal
): Promise<Game2048InitResult | undefined> {
    if (signal.aborted) {
        return undefined
    }

    let disposed = false
    let handle: Game2048InitResult | undefined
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
        handle = await init2048GameFramework({
            tileSize: 142.5,
            gap: 14,
            gameWidth: 640,
            gameHeight: 640,
            animationDuration: 110,
        })
    } catch (error) {
        if (!disposed) {
            console.error('Failed to initialize 2048:', error)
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
