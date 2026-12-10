import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useRef,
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
  /** Decides focus return after the sheet dialog closes. */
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
  /** Natural board size in px that caps the host (Snake passes 500). */
  boardMaxPx?: number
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
  boardMaxPx: boardMaxPxProp,
  children,
}: StandardGameShellProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLElement | null>(null)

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
      // A game sheet is open: its own machinery owns focus.
      if (document.querySelector('dialog[data-game-sheet][open]')) {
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

  const timerPercent =
    timerFraction === null || timerFraction === undefined
      ? null
      : Math.round(Math.min(1, Math.max(0, timerFraction)) * 100)

  return (
    <div ref={rootRef} className="std-shell">
      <div className="std-trow">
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
      <div className="std-hud">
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
      <div className="std-stage">
        <div
          ref={setHostRef}
          id={boardId}
          tabIndex={-1}
          className="std-board-host"
          style={{ '--std-board-max': `${boardMaxPx}px` } as CSSProperties}
        >
          {board}
        </div>
      </div>
      {hint !== undefined && <div className="std-hint">{hint}</div>}
      {dock !== undefined && <div className="std-dock">{dock}</div>}
      {children}
    </div>
  )
}
