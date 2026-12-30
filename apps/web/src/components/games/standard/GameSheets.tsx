import {
  useContext,
  useEffect,
  useInsertionEffect,
  useRef,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import type { GameSessionResult, UseRemoteDataResult } from '@cetus/app-core'
import { Button, buttonClassName } from '@cetus/ui'
import type {
  BestScoreResponse,
  GameLeaderboardResponse,
} from '@cetus/shared/api-dto'
import { isEditableTarget } from '@/lib/keyboard'
import { sheetKeyDownRegistry } from './GameSheet'
import type { RecordDisplay } from './recordDisplay'
import { moveFocusOutOfSheetError } from './sheetFocus'
import './standard-shell.css'

/**
 * Sheet content components (HPA-1293): Start, Pause, Results, Help and
 * Records. Each component exposes a `title` prop —
 * the node the island supplies to GameSheet as the focused heading (Start:
 * game title, Pause: 'Paused', Results: the outcome heading, Help: 'How to
 * play') — but renders no heading itself: GameSheet owns the dialog heading.
 * All actions use the shared @cetus/ui Button.
 */

export interface StartSheetProps {
  /** Pass-through: the node the island passes to GameSheet's heading. */
  title?: ReactNode
  gameTitle: string
  /** Exactly 3 short rules. */
  rules: string[]
  /** At most one Start option control. */
  option?: ReactNode
  onStart(): void
  startDisabled?: boolean
  startPending?: boolean
  startLabel?: string
  /** Fatal init/start error with retry; shown above Start. */
  error?: ReactNode
  onHelp?(): void
  onRecords?(): void
  /** Catalog escape from the mandatory Start sheet (the modal GameBar
   * is inert underneath), mirroring ResultsSheet. */
  allGamesHref?: string
}

export function StartSheet(props: StartSheetProps): JSX.Element {
  // gameTitle is not rendered here — GameSheet renders it as the heading.
  // The "Before you play · Best" kicker row is NOT part of the body: the
  // island renders it through GameSheet's eyebrow slot ABOVE the heading
  // (P1, mockup A) via <StartEyebrow>.
  const {
    rules,
    option,
    onStart,
    startDisabled,
    startPending,
    startLabel = 'Start',
    error,
    onHelp,
    onRecords,
    allGamesHref = '/#catalog',
  } = props
  const disabled = startDisabled === true || startPending === true

  return (
    <div className="std-sheet-body">
      <ul className="std-rules">
        {rules.map((rule, index) => (
          <li key={index}>
            <span className="std-rule-no">
              {String(index + 1).padStart(2, '0')}
            </span>
            <span>{rule}</span>
          </li>
        ))}
      </ul>
      {option !== undefined && <div className="std-option">{option}</div>}
      {error !== undefined && (
        <div className="std-sheet-error" role="alert">
          {error}
        </div>
      )}
      <div className="std-actions">
        <Button
          type="button"
          id="start-btn"
          variant="primary"
          size="lg"
          className="h-13 w-full"
          onClick={onStart}
          disabled={disabled}
        >
          {startLabel}
        </Button>
        {(onHelp !== undefined || onRecords !== undefined) && (
          <div className="std-pair">
            {onHelp !== undefined && (
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="flex-1"
                // Disabled while a start is pending: opening an optional
                // sheet during setup records origin 'start', so the
                // started/finished reconciliation that follows would
                // strand the live run behind the mandatory Start sheet.
                disabled={startPending === true}
                onClick={onHelp}
              >
                How to play
              </Button>
            )}
            {onRecords !== undefined && (
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="flex-1"
                disabled={startPending === true}
                onClick={onRecords}
              >
                Records
              </Button>
            )}
          </div>
        )}
        {/* A real anchor keeps middle-click / open-in-new-tab (same
            treatment as ResultsSheet's All games link). Full-width row of
            its own so the pair above stays two actions on narrow sheets. */}
        <a
          href={allGamesHref}
          className={buttonClassName('outline', 'lg', 'w-full')}
        >
          <span className="relative z-10 flex items-center gap-2">
            All games
          </span>
        </a>
      </div>
    </div>
  )
}

export interface SegmentedOptionProps<T extends string> {
  /** Fieldset legend / group accessible name (e.g. "Difficulty"). */
  label: string
  /** Radio group name. */
  name: string
  /** One entry per tier; the label is the radio's accessible name
   * (e.g. "Easy · 8×8"). */
  options: { value: T; label: string }[]
  value: T
  onChange(value: T): void
  disabled?: boolean
}

/**
 * The Start sheet's eyebrow row (P1, mockup A): the "Before you play ·
 * Best" kicker rendered ABOVE the focused heading through GameSheet's
 * slot — never inside the scrollable content. The h2 stays the dialog's
 * accessible name and the initial focus target (programmatic focus does
 * not care about visual order).
 */
export interface StartEyebrowProps {
  /** Known personal best or '—'; supplied by the island. */
  best?: ReactNode
  /** Visible scope/name of that best when the game needs more than "Best". */
  bestLabel?: string
}

export function StartEyebrow(props: StartEyebrowProps): JSX.Element {
  return (
    <div className="std-sheet-top">
      <span className="std-kicker">Before you play</span>
      {props.best !== undefined && (
        <span className="std-label">
          {props.bestLabel ?? 'Best'} · {props.best}
        </span>
      )}
    </div>
  )
}

/**
 * The Start sheet's at-most-one option as a segmented control (HPA-1293,
 * mockup .seg3): native radios in a fieldset/legend — accessible and
 * keyboard-ready with no custom roving tabindex. Fully controlled: the
 * checked segment follows `value` until the parent commits the change.
 * Circuit Hacker reuses it for its difficulty next.
 */
export function SegmentedOption<T extends string>(
  props: SegmentedOptionProps<T>
): JSX.Element {
  return (
    <fieldset className="std-seg" disabled={props.disabled}>
      <legend className="std-label">{props.label}</legend>
      <div className="std-seg-row">
        {props.options.map(option => {
          const checked = option.value === props.value
          return (
            <label
              key={option.value}
              className="std-seg-item"
              data-checked={checked || undefined}
            >
              <input
                type="radio"
                name={props.name}
                value={option.value}
                checked={checked}
                disabled={props.disabled}
                onChange={() => {
                  // Synthetic events reach a disabled radio's handler; a
                  // real user cannot (fieldset disabled).
                  if (props.disabled) {
                    return
                  }
                  props.onChange(option.value)
                }}
              />
              <span>{option.label}</span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

export interface PauseSheetProps {
  /** Pass-through: the node the island passes to GameSheet's heading. */
  title?: ReactNode
  onResume(): void
  /** Reset to Start — never a silent auto-start. */
  onRestart(): void
  /** Existing End Game action. */
  onEndGame?(): void
  /** Opens the Help sheet over the pause state (origin pause). */
  onHelp?(): void
  /** Handle 'p'/'P' inside the dialog as Resume (never from editable or
   * control targets, never an already-handled event). */
  resumeOnKeyP?: boolean
  /** Optional settings slot, only for games that already have settings. */
  children?: ReactNode
}

export function PauseSheet(props: PauseSheetProps): JSX.Element {
  const { onResume, onRestart, onEndGame, onHelp, resumeOnKeyP, children } =
    props
  const registerSheetKeyDown = useContext(sheetKeyDownRegistry)

  // Registered on GameSheet's heading+content wrapper via
  // sheetKeyDownRegistry, so P works from the WHOLE open dialog including
  // the focused heading. A control's own React handler still runs first
  // (React bubble order) and can preventDefault() to block Resume. Active
  // only while an open ancestor dialog exists — never standalone — so
  // gameplay document handlers never see a dialog-scoped key.
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'p' && event.key !== 'P') {
      return
    }
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return
    }
    if (isEditableTarget(event.target)) {
      return
    }
    if (event.target instanceof Element && event.target.closest('button, a')) {
      return
    }
    const dialog = event.currentTarget.closest('dialog')
    if (!dialog?.open) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    onResume()
  }

  // Latest-handler ref (publish-after-commit): the stable registration
  // below reads fresh props (onResume) without re-registering per render.
  const handlerRef = useRef(handleKeyDown)
  useInsertionEffect(() => {
    handlerRef.current = handleKeyDown
  })

  useEffect(() => {
    if (registerSheetKeyDown === null || resumeOnKeyP !== true) {
      return
    }
    const handler = (event: ReactKeyboardEvent<HTMLElement>) => {
      handlerRef.current(event)
    }
    registerSheetKeyDown(handler)
    return () => registerSheetKeyDown(null)
  }, [registerSheetKeyDown, resumeOnKeyP])

  return (
    <div className="std-sheet-body">
      <div className="std-actions">
        <Button
          type="button"
          variant="primary"
          size="lg"
          className="h-13 w-full"
          onClick={onResume}
        >
          Resume
        </Button>
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          onClick={onRestart}
        >
          Restart
        </Button>
        {onEndGame !== undefined && (
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="w-full"
            onClick={onEndGame}
          >
            End Game
          </Button>
        )}
        {onHelp !== undefined && (
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="w-full"
            onClick={onHelp}
          >
            How to play
          </Button>
        )}
      </div>
      {children !== undefined && (
        <div className="std-sheet-settings">{children}</div>
      )}
    </div>
  )
}

/** Timed-game outcome headline: positive remaining time means the player
 * ended the run manually; zero means the timer expired. */
export function timedRunHeadline(timeRemaining: number): string {
  return timeRemaining > 0 ? 'RUN ENDED' : "TIME'S UP!"
}

export interface ResultsSheetProps {
  /** Pass-through: the node the island passes to GameSheet's heading. */
  title?: ReactNode
  /** Outcome heading; GameSheet renders it, this component does not. */
  outcome: ReactNode
  score: number | string
  /** Exactly 3 stats. */
  stats: { label: string; value: number | string }[]
  /** Previous best / New best; supplied later by the island. */
  record?: ReactNode
  /** Uniform save-state line from GameSessionResult; supplied later. */
  saveStatus?: ReactNode
  onPlayAgain(): void
  onRecords?(): void
  allGamesHref?: string
}

export function ResultsSheet(props: ResultsSheetProps): JSX.Element {
  const {
    outcome,
    score,
    stats,
    record,
    saveStatus,
    onPlayAgain,
    onRecords,
    allGamesHref = '/#catalog',
  } = props

  return (
    <div className="std-sheet-body">
      {/* V3: the kicker is dropped when it would repeat the outcome
          heading right under it ("Run complete" twice); the New best
          stamp lives in the score row's record block. */}
      {outcome !== 'Run complete' && (
        <div className="std-sheet-top">
          <span className="std-kicker">Run complete</span>
        </div>
      )}
      <div className="std-score-row">
        {/* V3: the score is LEFT-GROUPED with its label; the previous
            best (record) sits on the right as a muted label over a mono
            value. */}
        <div className="std-score-main">
          <span className="std-label">Score</span>
          <span className="std-score-value" id="final-score">
            {score}
          </span>
        </div>
        {record !== undefined && <div className="std-record">{record}</div>}
      </div>
      <dl className="std-rows">
        {stats.map(stat => (
          <div key={stat.label}>
            <dt>{stat.label}</dt>
            <dd>{stat.value}</dd>
          </div>
        ))}
      </dl>
      {/* Persistent polite live region: the island always mounts this
          slot while Results is open, so a pending → saved/unconfirmed
          update announces without reopening the sheet or moving focus.
          An absent status renders it empty — neutral, nothing to
          announce. */}
      {saveStatus !== undefined && (
        <div className="std-save-status" role="status" aria-live="polite">
          {saveStatus}
        </div>
      )}
      <div className="std-actions">
        <Button
          type="button"
          variant="primary"
          size="lg"
          className="h-13 w-full"
          onClick={onPlayAgain}
        >
          Play again
        </Button>
        <div className="std-pair">
          {onRecords !== undefined && (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="flex-1"
              onClick={onRecords}
            >
              Records
            </Button>
          )}
          {/* A real anchor keeps middle-click / open-in-new-tab; shared
              Button look via buttonClassName. */}
          <a
            href={allGamesHref}
            className={buttonClassName('outline', 'lg', 'flex-1')}
          >
            <span className="relative z-10 flex items-center gap-2">
              All games
            </span>
          </a>
        </div>
      </div>
    </div>
  )
}

/**
 * The uniform Results record line (HPA-1293): the previous best as a
 * muted label over a mono value on the score row's right (V3) plus the
 * New best badge — the only record presentation any pilot game renders.
 * Magenta is reserved for the badge (V3): the previous best itself is
 * muted.
 */
export interface RecordLineProps {
  display: RecordDisplay
  score: number | string
}

export function RecordLine(props: RecordLineProps): JSX.Element | null {
  const { display } = props
  const value =
    display.previousBestKind === 'known'
      ? String(display.previousBest ?? '—')
      : display.previousBestKind === 'none'
        ? 'None'
        : '—'
  return (
    <>
      <span className="std-label">Previous best</span>
      <span className="std-record-value">{value}</span>
      {display.isNewBest && (
        // The run's score rides on the badge tooltip; the visible text is
        // fixed ("New best") so every pilot renders the same line.
        <span className="std-record-badge" title={`New best · ${props.score}`}>
          New best
        </span>
      )}
    </>
  )
}

/**
 * The uniform save-status line (HPA-1293): pending → neutral "Saving
 * score…", saved → "Score saved", unconfirmed → a sign-in prompt for a
 * guest or an UNAUTHENTICATED code. Score-context and server rejections
 * are known not to have committed; network/5xx/code-less failures only
 * mean the client never received the acknowledgment, so their copy stays
 * unconfirmed rather than claiming the score was lost. An absent status
 * renders NOTHING — it is never an error by itself and never a second
 * score-error overlay.
 */
export interface SaveStatusLineProps {
  status: GameSessionResult['saveStatus']
  code?: GameSessionResult['saveCode']
  signedIn: boolean
  signInHref?: string
}

export function SaveStatusLine(props: SaveStatusLineProps): JSX.Element | null {
  const { status, code, signedIn, signInHref = '/login' } = props
  if (status === undefined) {
    return null
  }
  if (status === 'pending') {
    return <span>Saving score…</span>
  }
  if (status === 'saved') {
    return <span>Score saved</span>
  }
  if (!signedIn || code === 'UNAUTHENTICATED') {
    return (
      <a href={signInHref} className="std-save-signin">
        Sign in to save your scores
      </a>
    )
  }
  if (code === 'SCORE_REJECTED') {
    return <span>Score not saved</span>
  }
  if (code === 'SCORE_CONTEXT_UNAVAILABLE') {
    return <span>Score not saved — score service unavailable</span>
  }
  return (
    <span>
      Score not confirmed
      {code === 'NETWORK_ERROR' ? ' — network error' : ''}
    </span>
  )
}

export interface HelpSection {
  title: string
  content: ReactNode
}

/** Default Help sheet heading: the island resolves it for GameSheet's
 * focused heading (HelpSheet renders no heading itself). */
export const HELP_SHEET_DEFAULT_TITLE = 'How to play'

export interface HelpSheetProps {
  /** Pass-through: the island supplies it to GameSheet as the heading
   * (default HELP_SHEET_DEFAULT_TITLE). */
  title?: string
  /** Collapsible sections — Rules, Scoring, Controls in that order. */
  sections: HelpSection[]
  /** Prominent note above the sections (e.g. a nonpausable-game warning). */
  note?: ReactNode
  onBack(): void
}

/**
 * Help content: pure information — collapsible native details/summary
 * sections (the first one starts expanded, P2 sentence-case summaries with
 * a right-aligned +/– indicator) and a close action ("Got it", mockup D).
 * No game actions beyond closing.
 */
export function HelpSheet(props: HelpSheetProps): JSX.Element {
  const { sections, note, onBack } = props
  return (
    <div className="std-sheet-body">
      {note !== undefined && <div className="std-sheet-note">{note}</div>}
      <div className="std-help">
        {sections.map((section, index) => (
          <details key={section.title} open={index === 0}>
            <summary>{section.title}</summary>
            <div className="std-help-content">{section.content}</div>
          </details>
        ))}
      </div>
      <div className="std-actions">
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          onClick={onBack}
        >
          Got it
        </Button>
      </div>
    </div>
  )
}

export interface RecordsSheetProps {
  /** Pass-through: the island supplies it to GameSheet's heading
   * (default 'Records'); rendered no heading here. */
  title?: string
  signedIn: boolean
  /** Private best data; null for guests (the endpoint needs a session). */
  best: UseRemoteDataResult<BestScoreResponse> | null
  leaderboard: UseRemoteDataResult<GameLeaderboardResponse>
  /** Visible scope/name of the unscoped rows when a game has scoped modes. */
  bestLabel?: string
  leaderboardLabel?: string
  /** Prominent note above the content (e.g. a nonpausable-game warning). */
  note?: ReactNode
  /** Optional game-specific section rendered after the leaderboard and
   * before Back (e.g. visit history). */
  children?: ReactNode
  onBack(): void
  signInHref?: string
}

/** Value cell of the Personal best row: loading, em-dash when unknown,
 * 'No score yet' for a resolved null, the number otherwise — stale data
 * stays visible (with its error below) while a refresh is in flight. */
function bestLabel(best: UseRemoteDataResult<BestScoreResponse>): string {
  if (best.loading && best.data === undefined) {
    return 'Loading…'
  }
  if (best.data === undefined) {
    return '—'
  }
  return best.data.bestScore === null
    ? 'No score yet'
    : String(best.data.bestScore)
}

/**
 * Records content (HPA-1293): read-only personal best + public
 * game-filtered leaderboard over data the island already fetched with
 * useGameRecords — no submission and no API calls of its own. Guests see
 * the public leaderboard and a sign-in prompt. Stale data stays visible
 * with its error; Retry re-runs the hook's own refresh.
 */
export function RecordsSheet(props: RecordsSheetProps): JSX.Element {
  const {
    signedIn,
    best,
    leaderboard,
    bestLabel: bestSectionLabel = 'Personal best',
    leaderboardLabel = 'Leaderboard',
    note,
    children,
    onBack,
    signInHref = '/login',
  } = props
  const entries = leaderboard.data?.leaderboard ?? []

  // Persistent polite live region for loading/completion: focus stays
  // on the sheet heading and routine refreshes announce only this
  // concise status (never the full leaderboard). Error text is omitted
  // here — the retryable error rows below are role="status" regions of
  // their own and announce themselves politely.
  const statusParts: string[] = []
  if (signedIn && best !== null) {
    if (best.loading && best.data === undefined) {
      statusParts.push('Loading your best score…')
    } else if (best.data !== undefined && best.error === null) {
      statusParts.push(`${bestSectionLabel}: ${bestLabel(best)}`)
    }
  }
  if (leaderboard.loading && leaderboard.data === undefined) {
    statusParts.push('Loading leaderboard…')
  } else if (leaderboard.data !== undefined && leaderboard.error === null) {
    statusParts.push(
      entries.length === 0 ? 'No scores yet' : 'Leaderboard loaded'
    )
  }

  return (
    <div className="std-sheet-body">
      {note !== undefined && <div className="std-sheet-note">{note}</div>}
      <div className="sr-only" role="status" aria-live="polite">
        {statusParts.join(' ')}
      </div>
      {signedIn && best !== null ? (
        <>
          <div className="std-sheet-top">
            <span className="std-kicker">{bestSectionLabel}</span>
            <span className="std-label">{bestLabel(best)}</span>
          </div>
          {best.error !== null && (
            <div className="std-sheet-error" role="status">
              Could not load your best score.{' '}
              <button
                type="button"
                onClick={() => {
                  moveFocusOutOfSheetError()
                  best.refresh()
                }}
              >
                Retry
              </button>
            </div>
          )}
        </>
      ) : (
        <a
          href={signInHref}
          className={buttonClassName('outline', 'lg', 'w-full')}
        >
          <span className="relative z-10">
            Sign in to track your personal best
          </span>
        </a>
      )}

      <div className="std-sheet-top">
        <span className="std-kicker">{leaderboardLabel}</span>
      </div>
      {leaderboard.error !== null && (
        <div className="std-sheet-error" role="status">
          Could not load the leaderboard.{' '}
          <button
            type="button"
            onClick={() => {
              moveFocusOutOfSheetError()
              leaderboard.refresh()
            }}
          >
            Retry
          </button>
        </div>
      )}
      {leaderboard.loading && leaderboard.data === undefined ? (
        <p className="std-help-content">Loading…</p>
      ) : leaderboard.data !== undefined && entries.length === 0 ? (
        // Empty ONLY on response data with an empty leaderboard — an
        // idle (never fetched) or failed result proves nothing about
        // the board and renders neutrally instead.
        <p className="std-help-content">No scores yet</p>
      ) : entries.length > 0 ? (
        <dl className="std-rows">
          {entries.map(entry => (
            <div key={entry.rank}>
              <dt>
                {entry.rank}. {entry.name}
              </dt>
              <dd>{entry.score}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {children}

      <div className="std-actions">
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          onClick={onBack}
        >
          Back
        </Button>
      </div>
    </div>
  )
}
