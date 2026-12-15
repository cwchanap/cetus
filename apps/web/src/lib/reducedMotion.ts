/**
 * Route-scoped reduced-motion bridge between a game island and the shared
 * reward presentation (AppNotifications). `null` means no scoped override:
 * rewards keep their baseline presentation (other routes unchanged). A game
 * with an effective reduced-motion state announces it while mounted and
 * clears it on unmount; nothing is written to site-wide preferences.
 */
const EVENT = 'cetus:reduced-motion-scope'

interface WindowWithReducedMotionScope {
    __cetusReducedMotionScope?: boolean | null
}

function scopedWindow(): WindowWithReducedMotionScope | null {
    if (typeof window === 'undefined') {
        return null
    }
    return window as unknown as WindowWithReducedMotionScope
}

export function setRewardReducedMotion(value: boolean | null): void {
    const w = scopedWindow()
    if (!w) {
        return
    }
    w.__cetusReducedMotionScope = value
    window.dispatchEvent(
        new CustomEvent<boolean | null>(EVENT, { detail: value })
    )
}

export function getRewardReducedMotion(): boolean | null {
    return scopedWindow()?.__cetusReducedMotionScope ?? null
}

export function onRewardReducedMotionChange(
    listener: (value: boolean | null) => void
): () => void {
    if (typeof window === 'undefined') {
        return () => {}
    }
    const handler = (event: Event) => {
        listener((event as CustomEvent<boolean | null>).detail ?? null)
    }
    window.addEventListener(EVENT, handler)
    return () => {
        window.removeEventListener(EVENT, handler)
    }
}
