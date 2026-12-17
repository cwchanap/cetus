/** Keep modal focus on the stable sheet heading when a focused error control is about to unmount. */
export function moveFocusOutOfSheetError(): void {
    document.activeElement
        ?.closest('.std-sheet-error')
        ?.closest('dialog[data-game-sheet]')
        ?.querySelector<HTMLElement>('.std-sheet-title')
        ?.focus({ preventScroll: true })
}
