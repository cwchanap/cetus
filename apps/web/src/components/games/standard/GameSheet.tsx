import {
  createContext,
  useCallback,
  useEffect,
  useInsertionEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import type { GameSheetId } from './sheetState'
import './standard-shell.css'

export interface GameSheetProps {
  /** A sheet is active — the dialog should be shown. */
  open: boolean
  /** Identity of the active sheet; content is the latest sheet's content. */
  sheet: GameSheetId
  /** Accessible name; rendered as the focused heading (tabIndex -1). */
  title: ReactNode
  /** Eyebrow row rendered ABOVE the heading (P1, mockup A: the Start
   * sheet's "Before you play · Best" row). Purely visual: the h2 stays
   * the dialog's accessible name and the initial focus target — the
   * programmatic focus() does not care about visual DOM order. */
  eyebrow?: ReactNode
  /** Stable id for aria-labelledby (default: useId). */
  titleId?: string
  /** Start/Results: Escape and backdrop cannot dismiss. */
  mandatory?: boolean
  /** Non-mandatory sheets: Escape/backdrop requested → island decides. */
  onDismiss?: () => void
  /** After the dialog actually closed. */
  onClosed?: () => void
  /** Scrollable content. */
  children: ReactNode
  /** Actions pinned below the content. */
  footer?: ReactNode
}

/** Handler that sees keys from the whole open dialog. */
type SheetKeyDownHandler = (event: ReactKeyboardEvent<HTMLElement>) => void

/**
 * Registers a keydown handler on the WHOLE open dialog: GameSheet attaches
 * it to the .std-sheet wrapper that contains heading + content + footer, so
 * keys focused on the heading reach it, while a control's own React handler
 * still runs first (React bubble order) and can preventDefault() to block
 * it. Consumers register via context (PauseSheet's P-to-resume); the null
 * default applies to sheets rendered standalone (no dialog wrapper).
 */
export const sheetKeyDownRegistry = createContext<
  ((handler: SheetKeyDownHandler | null) => void) | null
>(null)

/**
 * ONE persistent native <dialog> for every game sheet: it stays mounted
 * across sheet switches (content/title swap in place) so the board, its
 * renderer and the run are never unmounted. showModal/close are synced in
 * an effect. If another dialog is already in the top layer (the designed
 * case: a reward dialog), opening defers until that dialog closes instead
 * of stealing the top layer — the sheet content still updates immediately.
 *
 * Focus: on open and on sheet change the content scroll resets to top and
 * the heading takes focus (preventScroll). Return-to-board focus after a
 * close is the SHELL's job (phase-dependent); this component only reports
 * closes via onClosed.
 */
export function GameSheet({
  open,
  sheet,
  title,
  eyebrow,
  titleId,
  mandatory = false,
  onDismiss,
  onClosed,
  children,
  footer,
}: GameSheetProps): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const generatedId = useId()
  const headingId = titleId ?? generatedId

  // Latest-value refs: listeners (native and the deferred-open continuation)
  // are attached across renders, so they must read committed props, never a
  // stale closure (same publish-after-commit pattern as useGameSheets).
  const openRef = useRef(open)
  const mandatoryRef = useRef(mandatory)
  const onDismissRef = useRef(onDismiss)
  const onClosedRef = useRef(onClosed)
  const detachForeignRef = useRef<(() => void) | null>(null)
  // C5: detach for the deferred RE-ENTRY armed by the native close below
  // (a browser-initiated close while a reward owns the top layer).
  const detachReentryRef = useRef<(() => void) | null>(null)
  // Registered dialog-wide keydown handler (sheetKeyDownRegistry), attached
  // at the .std-sheet wrapper below.
  const [sheetKeyDown, setSheetKeyDown] = useState<SheetKeyDownHandler | null>(
    null
  )
  // Functional form: passing the handler to the raw setter would make
  // React treat it as a state UPDATER and call it with the previous state.
  const registerSheetKeyDown = useCallback(
    (handler: SheetKeyDownHandler | null) => {
      setSheetKeyDown(() => handler)
    },
    []
  )
  useInsertionEffect(() => {
    openRef.current = open
    mandatoryRef.current = mandatory
    onDismissRef.current = onDismiss
    onClosedRef.current = onClosed
  })

  const focusHeading = useCallback(() => {
    const content = contentRef.current
    if (content) {
      content.scrollTop = 0
    }
    headingRef.current?.focus({ preventScroll: true })
  }, [])

  // showModal/close sync + top-layer deferral. While deferred the JSX keeps
  // the latest sheet content rendered, so the dialog opens showing it.
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) {
      return
    }
    openRef.current = open
    if (!open) {
      detachForeignRef.current?.()
      detachForeignRef.current = null
      // A pending C5 re-entry dies with the sheet being closed.
      detachReentryRef.current?.()
      detachReentryRef.current = null
      if (dialog.open) {
        dialog.close()
      }
      return
    }
    if (dialog.open) {
      return
    }
    const foreign = document.querySelector('dialog[open]')
    if (!foreign) {
      dialog.showModal()
      focusHeading()
      return
    }
    const onForeignClose = () => {
      detachForeignRef.current?.()
      detachForeignRef.current = null
      if (!openRef.current || dialog.open) {
        return
      }
      // A replacement reward may already own the top layer — keep deferring
      // behind it instead of stealing the top layer back.
      const next = document.querySelector('dialog[open]')
      if (next) {
        next.addEventListener('close', onForeignClose)
        detachForeignRef.current = () =>
          next.removeEventListener('close', onForeignClose)
        return
      }
      dialog.showModal()
      focusHeading()
    }
    foreign.addEventListener('close', onForeignClose)
    detachForeignRef.current = () =>
      foreign.removeEventListener('close', onForeignClose)
    // Navigating away (unmount) or an effect re-run must detach the
    // listener so it can never showModal a detached dialog.
    return () => {
      detachForeignRef.current?.()
      detachForeignRef.current = null
    }
  }, [open, focusHeading])

  // F5: when a FOREIGN (reward) dialog closes while OUR sheet is open,
  // native focus restoration can land nowhere — the focused control may
  // have been replaced by a sheet change that happened underneath the
  // reward (e.g. Help's Back → Results). After the close dispatch
  // settles: if our sheet is still open, no other dialog owns the top
  // layer and focus is not inside our dialog, focus the current sheet
  // heading. Never steals focus while a reward is still open (the check
  // runs only when the top layer is clear).
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || !open) {
      return
    }
    const onForeignClose = (event: Event) => {
      const foreign = event.target
      if (!(foreign instanceof HTMLDialogElement) || foreign === dialog) {
        return
      }
      // SYNCHRONOUS in the close dispatch: native restoration has already
      // settled (the previously focused element or — when it was removed —
      // body); the reward's React unmount afterwards only removes
      // NON-focused nodes, so heading focus given here survives it. A
      // replacement reward that opens within the same task re-takes the
      // top layer (and focus) after this check.
      if (!openRef.current || !dialog.open) {
        return
      }
      // Another dialog owns the top layer — never steal focus. OUR own
      // (still open) sheet dialog does not count.
      const topLayer = [...document.querySelectorAll('dialog[open]')].some(
        other => other !== dialog
      )
      if (topLayer) {
        return
      }
      const active = document.activeElement
      if (active instanceof Node && dialog.contains(active)) {
        return
      }
      focusHeading()
    }
    document.addEventListener('close', onForeignClose, true)
    return () => {
      document.removeEventListener('close', onForeignClose, true)
    }
  }, [open, focusHeading])

  // On sheet change while open: reset scroll and focus the new heading
  // (the sheet identity changed, the dialog did not close).
  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog?.open) {
      return
    }
    focusHeading()
  }, [open, sheet, focusHeading])

  // Native listeners: jsdom + React delegation are not guaranteed to deliver
  // dialog cancel/close through synthetic handlers, and the test stubs
  // dispatch plain Events.
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) {
      return
    }
    const onCancel = (event: Event) => {
      // Escape never silently dismisses; mandatory sheets also ignore it.
      event.preventDefault()
      if (!mandatoryRef.current) {
        onDismissRef.current?.()
      }
    }
    const onClose = () => {
      // F11: a browser-initiated close (close watcher, Android back) while
      // the sheet is still wanted never dismisses — re-enter the top
      // layer. An open foreign dialog (reward) still wins: no re-show
      // beneath it, and that close IS reported so the shell's sheet state
      // stays consistent. A re-shown close never happened from the app's
      // view, so onClosed is not reported for it.
      if (openRef.current && !dialog.open) {
        const foreign = document.querySelector('dialog[open]')
        if (!foreign) {
          dialog.showModal()
          return
        }
        // C5: DEFER the re-entry to the reward's close (chaining across a
        // replacement reward like the open-time deferral) — Start/Results
        // are mandatory and must not stay closed with `open` still true.
        const reenter = () => {
          detachReentryRef.current?.()
          detachReentryRef.current = null
          if (!openRef.current || dialog.open) {
            return
          }
          const next = document.querySelector('dialog[open]')
          if (next) {
            next.addEventListener('close', reenter)
            detachReentryRef.current = () =>
              next.removeEventListener('close', reenter)
            return
          }
          dialog.showModal()
          focusHeading()
        }
        foreign.addEventListener('close', reenter)
        detachReentryRef.current = () =>
          foreign.removeEventListener('close', reenter)
        onClosedRef.current?.()
        return
      }
      onClosedRef.current?.()
    }
    dialog.addEventListener('cancel', onCancel)
    dialog.addEventListener('close', onClose)
    return () => {
      detachReentryRef.current?.()
      detachReentryRef.current = null
      dialog.removeEventListener('cancel', onCancel)
      dialog.removeEventListener('close', onClose)
    }
  }, [])

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDialogElement>) => {
    // Backdrop clicks never close by themselves; non-mandatory sheets ask
    // the island (which sends 'back' or keeps the sheet open).
    if (event.target === dialogRef.current && !mandatory) {
      onDismiss?.()
    }
  }

  return (
    <dialog
      ref={dialogRef}
      data-game-sheet=""
      data-sheet={sheet}
      aria-labelledby={headingId}
      onClick={handleBackdropClick}
    >
      <div
        className="std-sheet"
        onKeyDown={event => {
          sheetKeyDown?.(event)
        }}
      >
        {/* P1: the eyebrow rides above the focused heading — focus() still
            lands on the h2 (the accessible name), whatever the visual
            order. */}
        {eyebrow}
        <h2
          ref={headingRef}
          id={headingId}
          className="std-sheet-title"
          tabIndex={-1}
        >
          {title}
        </h2>
        <div ref={contentRef} className="std-sheet-content">
          <sheetKeyDownRegistry.Provider value={registerSheetKeyDown}>
            {children}
          </sheetKeyDownRegistry.Provider>
        </div>
        {footer !== undefined && (
          <div className="std-sheet-footer">{footer}</div>
        )}
      </div>
    </dialog>
  )
}
