// Shared jsdom <dialog> stubs (HPA-1293). jsdom ships a bare
// HTMLDialogElement (only the `open` attribute reflector — no
// showModal/show/close); these stubs toggle the attribute and emit 'close'
// like the spec. Extracted from the field-plate polyfills so the standard
// shell tests can install ONLY the dialog behavior. Returns a restore
// function for afterEach teardown.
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

    return () => {
        delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>)
            .showModal
        delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).show
        delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close
    }
}
