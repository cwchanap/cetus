import type { Page } from '@playwright/test'

/**
 * Lineage probe returned by `advanceGameTimeQueueingRAF`: SOME lineage
 * having executed on ≥3 DISTINCT CONSECUTIVE frame timestamps (t, t+16,
 * t+32 under the fake clock) proves a self-sustaining render loop resumed.
 */
export interface FrameLoopProbe {
    selfSustaining: boolean
    lineageCount: number
}

/** Page-window shape while the helper's markers are installed. */
interface RAFProbeWindow {
    requestAnimationFrame: (cb: FrameRequestCallback) => number
    __e2eOrigRAF?: (cb: FrameRequestCallback) => number
    __e2eQueuedFrames?: FrameRequestCallback[]
    __e2eFrameProbe?: () => FrameLoopProbe
}

/**
 * Advance the PAUSED fake clock across a long game-timer stretch without
 * firing thousands of faked rAF frames one by one: Playwright's runFor
 * delivers every 16ms frame of fake time, and with the Pixi canvas mounted
 * each frame synchronously re-renders the board in REAL time — a 60s+
 * advance took minutes on a loaded machine. rAF is suspended for the
 * advance: gameplay-relevant renders happen synchronously on input/start,
 * so only the idle redraw loop is silenced; no input/rotation may happen
 * while the stub is engaged.
 *
 * EVERY frame scheduled while the stub is engaged is QUEUED, not
 * discarded, and flushed back through the restored rAF after the advance
 * — keeping only the last frame could discard an earlier loop's callback
 * and leave that loop dead (its next-frame chain broken), and dropping a
 * one-shot frame could cancel work it would have scheduled (e.g. another
 * frame that arms a save timer). After the restore the rAF is wrapped so
 * callbacks are tracked by LOOP LINEAGE: a callback scheduled from OUTSIDE
 * an executing rAF callback gets a FRESH lineage id, while a callback
 * scheduled from INSIDE one INHERITS that callback's lineage id — exactly
 * what re-arming looks like. Each lineage records the ordered frame
 * timestamps its callbacks executed on (the rAF timestamp; under the fake
 * clock frames fire every 16 ticks, so consecutive frames are exactly 16
 * apart). The flush then runs `flushMs` more fake ticks so the flushed
 * frames — and any timer they arm — actually execute (a window < 1000
 * keeps a 1s countdown interval from adding a tick inside an exact-HUD
 * window), and returns the lineage probe for callers that assert render
 * liveness; callers that don't may ignore it.
 */
export async function advanceGameTimeQueueingRAF(
    page: Page,
    ms: number,
    flushMs: number
): Promise<FrameLoopProbe> {
    await page.evaluate(() => {
        const w = window as unknown as RAFProbeWindow
        w.__e2eOrigRAF = w.requestAnimationFrame
        w.__e2eQueuedFrames = []
        // EVERY frame scheduled during the advance is queued — dropping
        // one (e.g. keeping only the last) would kill that loop for good.
        w.requestAnimationFrame = cb => {
            w.__e2eQueuedFrames?.push(cb)
            return 0
        }
    })
    try {
        await page.clock.runFor(ms)
        // Restore, then flush EVERY queued frame through a wrapper that
        // tracks LOOP LINEAGE (see the docstring above for the lineage
        // semantics the probe relies on).
        await page.evaluate(() => {
            const w = window as unknown as RAFProbeWindow
            if (!w.__e2eOrigRAF) {
                return
            }
            const original = w.__e2eOrigRAF
            let nextLineage = 0
            let running: number | null = null
            const lineageFrames = new Map<number, number[]>()
            w.requestAnimationFrame = cb => {
                const lineage = running ?? ++nextLineage
                return original(timestamp => {
                    const outer = running
                    running = lineage
                    const frames = lineageFrames.get(lineage) ?? []
                    frames.push(timestamp)
                    lineageFrames.set(lineage, frames)
                    try {
                        cb(timestamp)
                    } finally {
                        running = outer
                    }
                })
            }
            for (const queued of w.__e2eQueuedFrames ?? []) {
                w.requestAnimationFrame(queued)
            }
            w.__e2eFrameProbe = () => {
                let selfSustaining = false
                for (const frames of lineageFrames.values()) {
                    const unique = [...new Set(frames)]
                    for (let i = 2; i < unique.length; i++) {
                        if (
                            unique[i] - unique[i - 1] === 16 &&
                            unique[i - 1] - unique[i - 2] === 16
                        ) {
                            selfSustaining = true
                        }
                    }
                }
                return { selfSustaining, lineageCount: lineageFrames.size }
            }
        })
        await page.clock.runFor(flushMs)
        return await page.evaluate(
            () =>
                (window as unknown as RAFProbeWindow).__e2eFrameProbe?.() ?? {
                    selfSustaining: false,
                    lineageCount: 0,
                }
        )
    } finally {
        await page.evaluate(() => {
            const w = window as unknown as RAFProbeWindow
            if (w.__e2eOrigRAF) {
                w.requestAnimationFrame = w.__e2eOrigRAF
                delete w.__e2eOrigRAF
            }
            delete w.__e2eQueuedFrames
            delete w.__e2eFrameProbe
        })
    }
}
