import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type ReactNode,
  type Ref,
} from 'react'
import { GAMES, type Game, type GameID } from '@cetus/shared/games'
import {
  DEPTH_LABELS,
  getCatalogNumber,
  getDepth,
} from '@cetus/shared/organisms'
import { SHEET_CONFIRMED_CLOSE_EVENT } from './GameSheet'
import type { GamePhase } from './sheetState'
import './standard-shell.css'

// Islands are SSR-rendered then hydrated: useLayoutEffect warns during
// SSR, so fall back to useEffect on the server (the measurement is
// client-only anyway).
const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

export interface ShellHudItem {
  label: string
  value: string | number
  /** Stable hook for tests/e2e. */
  id?: string
}

export interface StandardGameShellProps {
  /** Builds the specimen kicker. */
  gameId: GameID
  /** Sentence-case game title. */
  title: string
  /** Exposed for reward gating; decides focus return after sheet close. */
  phase: GamePhase
  /** Title-row icon buttons the island supplies (Help, Records, Pause, End run). */
  tools?: ReactNode
  /** At most 4 are rendered; the first is the large score. */
  hud: ShellHudItem[]
  /** 0..1, clamped; null/undefined hides the bar. */
  timerFraction?: number | null
  /** Stable board content inside the focusable host. */
  board: ReactNode
  /** Host with tabIndex=-1 (the island may pass its own ref). */
  boardHostRef?: Ref<HTMLElement>
  /** Host id (default 'game-board'). */
  boardId?: string
  /** Desktop-only line under the board. */
  hint?: ReactNode
  /** Optional control dock under the board. */
  dock?: ReactNode
  /** Extra class on the dock wrapper (e.g. a touch-only visibility modifier). */
  dockClassName?: string
  /** Natural board size in px that caps the host (Snake passes 500). */
  boardMaxPx?: number
  /** Board width / height; finite positive, default 1 (square). */
  boardAspect?: number
  /** 'aspect' (default) keeps the square aspect-ratio host. 'auto' lets
   * the host height follow the board's content — for DOM-card boards
   * taller than the shell's ~260px degenerate board floor (Ruling R7),
   * which the square's overflow:hidden would clip. 'ice-slide' is 'auto'
   * PLUS the stage's remaining-height cap, bounded below by the board's
   * measured content minimum so short viewports scroll instead of clipping
   * (N1: the Ice Slide canvas is a replaced element that scales to the cap;
   * the generic 'auto' contract must stay uncapped so content-driven DOM
   * boards never clip). */
  boardFit?: 'aspect' | 'auto' | 'ice-slide'
  /** Render the desktop hint row after the dock row (routes whose dock is
   * visually attached under the board). */
  hintLast?: boolean
  /** The active <GameSheet>…</GameSheet> (or null). */
  children?: ReactNode
}

/** "N°·NN · Zone" like the homepage SpecimenCard; unknown/inactive → zone. */
export function gameKicker(id: GameID, games: Game[] = GAMES): string {
  const zone = DEPTH_LABELS[getDepth(id)].label
  const catalogNumber = getCatalogNumber(id, games)
  if (catalogNumber === undefined) {
    return zone
  }
  return `N°·${String(catalogNumber).padStart(2, '0')} · ${zone}`
}

/**
 * Standard game shell (HPA-1293): title row / HUD / square board / hint /
 * dock, plus the persistent sheet dialog rendered as a child. The board is
 * never unmounted when a sheet opens. After the sheet dialog closes the
 * SHELL returns focus: to the board host during running/paused play (never
 * a toolbar button — arrow/WASD/P must work immediately), not at all while
 * another dialog (a reward) holds the top layer, and to the first enabled
 * tool button otherwise.
 */
export function StandardGameShell({
  gameId,
  title,
  phase,
  tools,
  hud,
  timerFraction,
  board,
  boardHostRef,
  boardId = 'game-board',
  hint,
  dock,
  dockClassName,
  boardMaxPx: boardMaxPxProp,
  boardAspect: boardAspectProp,
  boardFit = 'aspect',
  hintLast = false,
  children,
}: StandardGameShellProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)
  const trowRef = useRef<HTMLDivElement>(null)
  const hudRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLElement | null>(null)
  const hintRef = useRef<HTMLDivElement | null>(null)
  const dockRef = useRef<HTMLDivElement | null>(null)

  // V2/V7 composition: board, hint (desktop) and dock form ONE centered
  // column inside the stage, 14px apart. The container-units board budget
  // must exclude the rows below the board — measured, not hardcoded (the
  // dock's height is the island's content: the D-pad renders only on
  // coarse pointers, the safe-area inset rides on the dock's padding).
  const [belowReserve, setBelowReserve] = useState(0)
  const hasHint = hint !== undefined && hint !== null && hint !== false
  const hasDock = dock !== undefined && dock !== null && dock !== false
  useIsomorphicLayoutEffect(() => {
    const remeasure = () => {
      const hint = hasHint ? hintRef.current : null
      const dock = hasDock ? dockRef.current : null
      let reserve = 0
      if (hint && hint.getClientRects().length > 0) {
        reserve += hint.getBoundingClientRect().height + 14
      }
      if (dock && dock.getClientRects().length > 0) {
        reserve += dock.getBoundingClientRect().height + 14
      }
      setBelowReserve(reserve)
    }
    remeasure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(remeasure)
    if (hasHint && hintRef.current) {
      observer.observe(hintRef.current)
    }
    if (hasDock && dockRef.current) {
      observer.observe(dockRef.current)
    }
    return () => {
      observer.disconnect()
    }
  }, [hasHint, hasDock])

  // The Ice Slide cap is a maximum only while the board's minimum content
  // fits inside it. Measure the content column in a compressed zero-height
  // pass (its normal height can be the canvas's larger natural bitmap size)
  // and expose that independent floor as the host's minimum so a short
  // viewport scrolls the page instead of clipping the mode panels.
  useIsomorphicLayoutEffect(() => {
    if (boardFit !== 'ice-slide') {
      return
    }
    const host = hostRef.current
    if (!host?.firstElementChild) {
      return
    }
    const measure = () => {
      const root = host.firstElementChild as HTMLElement | null
      if (!root) {
        return
      }
      const height = root.style.height
      const maxHeight = root.style.maxHeight
      const minHeight = root.style.minHeight
      root.style.height = '0px'
      root.style.maxHeight = '0px'
      root.style.minHeight = '0px'
      const border = host.offsetHeight - host.clientHeight
      const next = `${root.scrollHeight + border}px`
      root.style.height = height
      root.style.maxHeight = maxHeight
      root.style.minHeight = minHeight
      if (host.style.getPropertyValue('--std-board-content-min') !== next) {
        host.style.setProperty('--std-board-content-min', next)
      }
    }
    measure()
    if (
      typeof ResizeObserver === 'undefined' ||
      typeof MutationObserver === 'undefined'
    ) {
      return
    }
    const resizeObserver = new ResizeObserver(measure)
    const observeContent = () => {
      const root = host.firstElementChild
      if (!root) {
        return
      }
      resizeObserver.observe(root)
      for (const child of root.children) {
        resizeObserver.observe(child)
      }
    }
    observeContent()
    const mutationObserver = new MutationObserver(() => {
      observeContent()
      measure()
    })
    mutationObserver.observe(host, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
      subtree: true,
    })
    return () => {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      host.style.removeProperty('--std-board-content-min')
    }
  }, [boardFit])

  // S4: the NON-container-query fallback sizes the board by width only,
  // so a 540px board plus the chrome rows can exceed the viewport height
  // and scroll the document (e.g. at 1280×800). When container units are
  // unsupported, the shell measures the NON-BOARD chrome rows (title row
  // + HUD + hint + dock, plus the stage's own padding and the column gaps
  // below the board) with a ResizeObserver and publishes --std-chrome on
  // the stage; the fallback CSS caps the square board at
  // calc(100dvh - 56px - var(--std-chrome)) on BOTH axes. This is a chrome
  // measurement only — the game itself is never resized from JS. The CQ
  // path (1cqw supported) keeps its cqh-based sizing and never runs this
  // measurement. jsdom's CSS.supports claims 1cqw support and has no
  // ResizeObserver, so unit tests mock both.
  const [chromeReserve, setChromeReserve] = useState(0)
  useIsomorphicLayoutEffect(() => {
    if (
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('width', '1cqw')
    ) {
      return
    }
    const remeasure = () => {
      // 28px = the stage's own padding-block (2×14); each row below the
      // board adds its height plus one 14px column gap — the constants
      // the fallback CSS lays out with.
      let reserve = 28
      if (trowRef.current) {
        reserve += trowRef.current.getBoundingClientRect().height
      }
      if (hudRef.current) {
        reserve += hudRef.current.getBoundingClientRect().height
      }
      if (
        hasHint &&
        hintRef.current &&
        hintRef.current.getClientRects().length > 0
      ) {
        reserve += hintRef.current.getBoundingClientRect().height + 14
      }
      if (
        hasDock &&
        dockRef.current &&
        dockRef.current.getClientRects().length > 0
      ) {
        reserve += dockRef.current.getBoundingClientRect().height + 14
      }
      setChromeReserve(reserve)
    }
    remeasure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(remeasure)
    for (const row of [
      trowRef.current,
      hudRef.current,
      hasHint ? hintRef.current : null,
      hasDock ? dockRef.current : null,
    ]) {
      if (row) {
        observer.observe(row)
      }
    }
    return () => {
      observer.disconnect()
    }
  }, [hasHint, hasDock])

  // Stable identity: a fresh callback ref would make React detach and
  // reattach (null → element) on every HUD update.
  const setHostRef = useCallback(
    (el: HTMLElement | null) => {
      hostRef.current = el
      if (typeof boardHostRef === 'function') {
        const cleanup = boardHostRef(el)
        // React 19: a callback ref may return a cleanup instead of being
        // called with null on detach — preserve it (plus clearing hostRef).
        if (el && typeof cleanup === 'function') {
          return () => {
            cleanup()
            hostRef.current = null
          }
        }
      } else if (boardHostRef) {
        ;(boardHostRef as { current: HTMLElement | null }).current = el
      }
    },
    [boardHostRef]
  )

  const phaseRef = useRef(phase)
  useInsertionEffect(() => {
    phaseRef.current = phase
  })

  // Focus return only on GameSheet's confirmed-close event (its verified
  // !open branch): the native `close` in capture phase runs BEFORE
  // GameSheet can reopen a slipped Escape, so it cannot tell a real close
  // from a reopen. The dialog can also open/close between renders (a
  // reward's close event opens a deferred sheet), so prop sampling after
  // render cannot be trusted either.
  useEffect(() => {
    const root = rootRef.current
    if (!root) {
      return
    }
    const onSheetClose = (event: Event) => {
      const dialog = event.target
      if (!(dialog instanceof HTMLDialogElement)) {
        return
      }
      if (!dialog.hasAttribute('data-game-sheet')) {
        return
      }
      // Defensive: a confirmed close should be closed; if it reopened
      // synchronously inside onClosed, it owns focus again.
      if (dialog.open) {
        return
      }
      // A reward dialog owns the top layer — never move focus.
      if (document.querySelector('dialog[open]')) {
        return
      }
      if (phaseRef.current === 'running' || phaseRef.current === 'paused') {
        hostRef.current?.focus({ preventScroll: true })
        return
      }
      const firstTool = toolsRef.current?.querySelector<HTMLElement>(
        'button:not([disabled]), a, [tabindex]'
      )
      firstTool?.focus({ preventScroll: true })
    }
    root.addEventListener(SHEET_CONFIRMED_CLOSE_EVENT, onSheetClose)
    return () =>
      root.removeEventListener(SHEET_CONFIRMED_CLOSE_EVENT, onSheetClose)
  }, [])

  // C4: when a FOREIGN (reward) dialog closes while NO game sheet is
  // open, focus returns to the board host unless it already sits inside
  // the board. The listener exists in that state too — the sheet dialog
  // may never have opened — and never steals focus while any dialog is
  // still open (a replacement reward won the top layer). Our own sheet
  // dialogs are excluded both as the event source and while open: their
  // closes run the phase-dependent return above / GameSheet's F5 restore.
  useEffect(() => {
    const onForeignClose = (event: Event) => {
      const foreign = event.target
      if (!(foreign instanceof HTMLDialogElement)) {
        return
      }
      if (foreign.hasAttribute('data-game-sheet')) {
        return
      }
      // A replacement dialog still owns the top layer — never steal.
      if (document.querySelector('dialog[open]')) {
        return
      }
      const active = document.activeElement
      if (active instanceof Node && hostRef.current?.contains(active)) {
        return
      }
      hostRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('close', onForeignClose, true)
    return () => {
      document.removeEventListener('close', onForeignClose, true)
    }
  }, [])

  const boardMaxPx = boardMaxPxProp ?? 560
  const boardAspect =
    typeof boardAspectProp === 'number' &&
    Number.isFinite(boardAspectProp) &&
    boardAspectProp > 0
      ? boardAspectProp
      : 1

  const hintNode = hasHint ? (
    <div ref={hintRef} className="std-hint">
      {hint}
    </div>
  ) : null
  const dockNode = hasDock ? (
    <div
      ref={dockRef}
      className={dockClassName ? `std-dock ${dockClassName}` : 'std-dock'}
    >
      {dock}
    </div>
  ) : null

  const timerPercent =
    timerFraction === null || timerFraction === undefined
      ? null
      : Math.round(Math.min(1, Math.max(0, timerFraction)) * 100)

  return (
    <div ref={rootRef} className="std-shell" data-game-phase={phase}>
      <div ref={trowRef} className="std-trow">
        <div className="std-trow-text">
          <p className="std-kicker">{gameKicker(gameId)}</p>
          <h1 className="std-title">{title}</h1>
        </div>
        {tools !== undefined && (
          <div ref={toolsRef} className="std-tools">
            {tools}
          </div>
        )}
      </div>
      <div ref={hudRef} className="std-hud">
        <div className="std-hud-row">
          {hud.slice(0, 4).map((item, index) => (
            <div className="std-stat" key={item.id ?? item.label}>
              <span className="std-stat-label">{item.label}</span>
              <span
                id={item.id}
                className={
                  index === 0 ? 'std-stat-value std-stat-big' : 'std-stat-value'
                }
              >
                {item.value}
              </span>
            </div>
          ))}
        </div>
        {timerPercent !== null && (
          <div
            className="std-tbar"
            role="progressbar"
            aria-label="Timer"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={timerPercent}
          >
            <span
              className="std-tbar-fill"
              style={{ width: `${timerPercent}%` }}
            />
          </div>
        )}
      </div>
      <div
        className="std-stage"
        data-board-fit={boardFit === 'aspect' ? undefined : boardFit}
        style={
          {
            '--std-below': `${belowReserve}px`,
            '--std-chrome': `${chromeReserve}px`,
          } as CSSProperties
        }
      >
        <div
          ref={setHostRef}
          id={boardId}
          tabIndex={-1}
          className="std-board-host"
          data-board-fit={boardFit === 'aspect' ? undefined : boardFit}
          style={
            {
              '--std-board-max': `${boardMaxPx}px`,
              '--std-board-aspect': `${boardAspect}`,
            } as CSSProperties
          }
        >
          {board}
        </div>
        {/* V2/V7: hint and dock are the column's next rows — directly
            under the board on BOTH viewports, the whole group centered
            in the stage's remaining space. Routes with a board-attached
            dock put the desktop hint last (hintLast). */}
        {hintLast ? (
          <>
            {dockNode}
            {hintNode}
          </>
        ) : (
          <>
            {hintNode}
            {dockNode}
          </>
        )}
      </div>
      {children}
    </div>
  )
}
