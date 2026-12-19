/**
 * Standard title-row tools shared by the shell screens (HPA-1292),
 * extracted from SnakeScreen: Help and Records in every phase, Pause for
 * a pausable live run only, End run for a live run when the island opts
 * in. The modal sheet makes the row inert while a sheet is open, so no
 * further phase guard is needed. Each icon button is marked
 * data-game-key-passthrough (like DirectionPad) so a clicked or Tab-focused
 * tool never swallows game keys after a sheet closes.
 */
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
}

export function ShellTools({
  onHelp,
  onRecords,
  onPause,
  onEndGame,
  running,
  pausable,
}: ShellToolsProps) {
  return (
    <>
      <button
        type="button"
        aria-label="How to play"
        data-game-key-passthrough=""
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
    </>
  )
}
