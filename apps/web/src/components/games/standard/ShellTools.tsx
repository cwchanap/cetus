import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

/**
 * Standard title-row tools shared by the shell screens (HPA-1292),
 * extracted from SnakeScreen: Help and Records in every phase, Pause for
 * a pausable live run only, End run for a live run when the island opts
 * in. The modal sheet makes the row inert while a sheet is open, so no
 * further phase guard is needed. Each icon button is marked
 * data-game-key-passthrough (like DirectionPad) so a clicked or Tab-focused
 * tool never swallows game keys after a sheet closes, and owns its
 * Enter/Space activation (Ruling R25, mirroring
 * DirectionPad.handleKeyDown/handleKeyUp) so a game handler can never
 * steal the keyboard activation from a focused tool.
 */

const handleToolKeyDown =
  (action: () => void) => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }
    // preventDefault BEFORE discarding repeats: it both cancels the
    // browser's built-in click (no double-fire) and marks the event
    // handled, so isGameKeyBlocked keeps document-level game handlers
    // (e.g. Gravity Flip's Space) from reinterpreting this key.
    event.preventDefault()
    if (event.repeat) {
      return
    }
    action()
  }

const handleToolKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
  if (event.key !== 'Enter' && event.key !== ' ') {
    return
  }
  // Stop Firefox synthesizing a Space click on keyup (it fires even when
  // keydown was prevented) — that click would double-fire the action.
  event.preventDefault()
}
export interface ShellToolsProps {
  onHelp: () => void
  onRecords: () => void
  /** Live-run phase: the Pause tool renders only while a run is live. */
  running: boolean
  /** Session capability — nonpausable games (Mine Grid) never pause. */
  pausable: boolean
  /**
   * Pairs the sheet event with its own pause call — the sheet reducer
   * never pauses on its own; keyboard P reconciles instead. Omit for a
   * nonpausable screen (no Pause tool renders).
   */
  onPause?: () => void
  /** Manual stop preserved from the pre-shell End Game controls. */
  onEndGame?: () => void
  /**
   * I1: the nonpausable screens' Restart tool — their only restart path
   * (no Pause sheet exists for them). Renders only while a run is live;
   * wired to the session's reset lifecycle (discards the attempt, no
   * score submission).
   */
  onRestart?: () => void
}

export function ShellTools({
  onHelp,
  onRecords,
  onPause,
  onEndGame,
  onRestart,
  running,
  pausable,
}: ShellToolsProps) {
  return (
    <>
      <button
        type="button"
        aria-label="How to play"
        data-game-key-passthrough=""
        onKeyDown={handleToolKeyDown(onHelp)}
        onKeyUp={handleToolKeyUp}
        onClick={onHelp}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
          <circle cx="12" cy="17" r=".5" fill="currentColor" />
        </svg>
      </button>
      <button
        type="button"
        aria-label="Records"
        data-game-key-passthrough=""
        onKeyDown={handleToolKeyDown(onRecords)}
        onKeyUp={handleToolKeyUp}
        onClick={onRecords}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M8 21h8M12 17v4M17 4H7v6a5 5 0 0 0 10 0V4Z" />
          <path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3" />
        </svg>
      </button>
      {running && pausable && onPause ? (
        <button
          type="button"
          aria-label="Pause"
          data-game-key-passthrough=""
          onKeyDown={handleToolKeyDown(onPause)}
          onKeyUp={handleToolKeyUp}
          onClick={onPause}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M9 5v14M15 5v14" />
          </svg>
        </button>
      ) : undefined}
      {running && onEndGame ? (
        <button
          type="button"
          aria-label="End run"
          data-game-key-passthrough=""
          onKeyDown={handleToolKeyDown(onEndGame)}
          onKeyUp={handleToolKeyUp}
          onClick={onEndGame}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <rect
              x="7"
              y="7"
              width="10"
              height="10"
              rx="1.5"
              fill="currentColor"
              stroke="none"
            />
          </svg>
        </button>
      ) : undefined}
      {running && onRestart ? (
        <button
          type="button"
          aria-label="Restart"
          data-game-key-passthrough=""
          onKeyDown={handleToolKeyDown(onRestart)}
          onKeyUp={handleToolKeyUp}
          onClick={onRestart}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M3 12a9 9 0 1 0 3-6.7" />
            <path d="M3 4v5h5" />
          </svg>
        </button>
      ) : undefined}
    </>
  )
}
