import {
    useCallback,
    useEffect,
    useInsertionEffect,
    useRef,
    useState,
} from 'react'
import {
    INITIAL_SHEET_STATE,
    type GamePhase,
    type SheetContext,
    type SheetEvent,
    type SheetState,
    reconcilePhase,
    reduceSheet,
} from './sheetState'
import { REWARD_DIALOG_OPEN_EVENT } from '@/lib/rewardEvents'

export interface UseGameSheetsOptions {
    /** Actual session phase (drives reconciliation and event contexts). */
    status: GamePhase
    /** Pausable capability of the underlying game. */
    pausable: boolean
    /** Executed once per 'pause' effect (auto-pause on sheet entry). */
    pause: () => void
    /** Executed once per 'resume' effect (auto-resume on return to board). */
    resume: () => void
}

export interface UseGameSheetsResult {
    state: SheetState
    /** Stable dispatcher for the explicit sheet events. */
    send: (event: SheetEvent) => void
}

/**
 * Thin React adapter over the pure sheet reducer: holds state, reconciles
 * actual session phase changes (keyboard P, gameplay end, resets), and
 * executes each effect exactly once via the injected pause()/resume()
 * callbacks. All game actions stay with the island — this hook only runs
 * the effects the reducer requests, so it never resumes a finished or a
 * manually paused run and never pauses on its own.
 */
export function useGameSheets({
    status,
    pausable,
    pause,
    resume,
}: UseGameSheetsOptions): UseGameSheetsResult {
    const [state, setState] = useState<SheetState>(INITIAL_SHEET_STATE)

    // Latest-value refs: callers may pass inline callbacks, and events must
    // always reduce against the current props/state without re-subscribing.
    const stateRef = useRef(state)
    const ctxRef = useRef<SheetContext>({ status, pausable })
    const pauseRef = useRef(pause)
    const resumeRef = useRef(resume)

    // Publish committed state/phase/callbacks after the render commits
    // rather than during render, so a suspended or discarded render can
    // never expose uncommitted values to `send`. This runs as an INSERTION
    // effect: React fires every insertion effect during the mutation phase,
    // which completes before the layout phase — i.e. before ANY layout
    // effect anywhere in the tree, including CHILD components that receive
    // `send` (child layout effects run before parent layout effects). So
    // `send` can never reduce against the previous phase (e.g. resuming a
    // run that just finished), and the reconciliation effect below always
    // reads fresh values. Refs only — insertion effects must not set state.
    useInsertionEffect(() => {
        stateRef.current = state
        ctxRef.current = { status, pausable }
        pauseRef.current = pause
        resumeRef.current = resume
    })

    useEffect(() => {
        const pauseLiveRun = () => {
            // The committed session phase can lag a synchronous start; pause()
            // is a no-op unless the underlying game really is live.
            if (ctxRef.current.pausable) {
                pauseRef.current()
            }
        }
        document.addEventListener(REWARD_DIALOG_OPEN_EVENT, pauseLiveRun)
        return () => {
            document.removeEventListener(REWARD_DIALOG_OPEN_EVENT, pauseLiveRun)
        }
    }, [])

    const send = useCallback((event: SheetEvent) => {
        // Resume/back from Pause while the session is still paused: request
        // the resume but keep Pause open until the session publishes
        // running (reconciliation then closes it via a resume event with a
        // running context). If resume() changes nothing, Pause stays up and
        // the request can be retried instead of stranding a paused run
        // behind a closed sheet.
        if (
            (event.type === 'resume' || event.type === 'back') &&
            stateRef.current.sheet === 'pause' &&
            ctxRef.current.status === 'paused'
        ) {
            resumeRef.current()
            return
        }
        const { state: next, effects } = reduceSheet(
            stateRef.current,
            event,
            ctxRef.current
        )
        stateRef.current = next
        setState(next)
        for (const effect of effects) {
            if (effect === 'pause') {
                pauseRef.current()
            } else {
                resumeRef.current()
            }
        }
    }, [])

    // Reconcile actual phase changes into sheet events even when no explicit
    // event was sent. `send` is stable, so this subscribes once.
    const prevStatusRef = useRef(status)
    useEffect(() => {
        const prev = prevStatusRef.current
        prevStatusRef.current = status
        if (prev === status) {
            return
        }
        const event = reconcilePhase(prev, status, stateRef.current)
        if (event) {
            send(event)
        }
    }, [status, send])

    return { state, send }
}
