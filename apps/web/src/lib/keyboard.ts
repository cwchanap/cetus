/**
 * Web keyboard helpers shared by game initializers.
 *
 * `isEditableTarget` needs HTMLElement/DOM typings, so it lives on the web
 * side of the package boundary (HPA-447 Stage 2); portable game logic must
 * stay DOM-free.
 */

/**
 * Check if an event target is an editable form control (or contenteditable
 * element) whose keystrokes must not be hijacked by game keyboard shortcuts.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) {
        return false
    }
    return (
        target.isContentEditable ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
    )
}

/**
 * Check if a keyboard event must not reach game document handlers: an open
 * dialog owns the keyboard (native modal focus containment — the sheet's own
 * handlers act instead), editable targets and button/anchor descendants act
 * on their own keys, and already-handled events must never be reinterpreted
 * as game input. The native reward dialog (AppNotifications' modal reward
 * presentation) is EXEMPT: it does not pause the run and acts only on
 * Escape through its own cancel listener, so the live game beneath it keeps
 * its keyboard (steering, P to pause — a pause sheet requested under it
 * defers per GameSheet's foreign-dialog ruling).
 */
export function isGameKeyBlocked(event: KeyboardEvent): boolean {
    if (event.defaultPrevented) {
        return true
    }
    if (
        document.querySelector('dialog[open]:not([data-cetus-reward-dialog])')
    ) {
        return true
    }
    if (isEditableTarget(event.target)) {
        return true
    }
    return (
        event.target instanceof Element &&
        event.target.closest('button, a') !== null
    )
}
