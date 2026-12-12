// Shared jsdom <dialog> stubs (HPA-1293). jsdom ships a bare
// HTMLDialogElement (only the `open` attribute reflector — no
// showModal/show/close); these stubs toggle the attribute and emit 'close'
// like the spec. Extracted from the field-plate polyfills so the standard
// shell tests can install ONLY the dialog behavior.
export function installDialogStubs(): () => void {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
        this.open = true
    }
    HTMLDialogElement.prototype.show = function (this: HTMLDialogElement) {
        this.open = true
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
        if (!this.open) {
            return
        }
        this.open = false
        this.dispatchEvent(new Event('close'))
    }

    // No teardown: jsdom has no native dialog methods, and a React passive
    // effect can legitimately fire after a test's afterEach has begun
    // (testing-library's auto-cleanup unmount runs after it). Deleting the
    // stubs there turns that benign late call into
    // `dialog.showModal is not a function` and takes the whole tree down.
    // The stubs are per-file (vitest isolates environments) and
    // reinstalling is idempotent, so they simply stay for the file's life.
    return () => {}
}
