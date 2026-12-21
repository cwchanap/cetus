import { useEffect, useInsertionEffect, useRef } from 'react'
import { SHEET_CONFIRMED_CLOSE_EVENT } from './GameSheet'

/**
 * Shared answer-input focus for the two text-input screens (O5, Quick
 * Math + Word Scramble): after ANY confirmed sheet close while the run is
 * live (Start, Help, Records, Pause-resume) the answer input regains
 * focus — closing Help mid-run must not drop keystrokes onto the board on
 * a 60-second game. Ordering per R26: a dialog-level bubble listener runs
 * before the shell's root-level host focus, and the queueMicrotask defer
 * runs only after the whole dispatch completes — the input's focus move
 * is always last, after the shell's synchronous host focus.
 */
export function useAnswerInputFocus(isRunning: boolean): void {
    // The confirmed-close report is a synchronous DOM event: keep the live
    // phase in a ref (updated pre-commit via the insertion effect) instead
    // of closing over render state.
    const runningRef = useRef(isRunning)
    useInsertionEffect(() => {
        runningRef.current = isRunning
    })
    useEffect(() => {
        const dialog = document.querySelector<HTMLDialogElement>(
            'dialog[data-game-sheet]'
        )
        if (!dialog) {
            /* c8 ignore start -- defensive: the Start sheet dialog exists at
               mount when this effect runs (screens render it on mount) */
            return
            /* c8 ignore stop */
        }
        const onSheetClose = () => {
            if (!runningRef.current) {
                return
            }
            queueMicrotask(() => {
                // Re-check inside the microtask: a slipped Escape can reopen the
                // sheet by then — focus must stay with the sheet, not the input.
                if (
                    !dialog.open &&
                    !document.querySelector('dialog[open]') &&
                    runningRef.current
                ) {
                    document.getElementById('answer-input')?.focus()
                }
            })
        }
        dialog.addEventListener(SHEET_CONFIRMED_CLOSE_EVENT, onSheetClose)
        return () =>
            dialog.removeEventListener(
                SHEET_CONFIRMED_CLOSE_EVENT,
                onSheetClose
            )
    }, [])
}
