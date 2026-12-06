import {
  useEffect,
  useInsertionEffect,
  useRef,
  type JSX,
  type ReactNode,
} from 'react'
import { isEditableTarget } from '@/lib/keyboard'
import './standard-shell.css'

/**
 * Sheet content components (HPA-1293): Start, Pause, Results. Help and
 * Records arrive in a later slice. Each component exposes a `title` prop —
 * the node the island supplies to GameSheet as the focused heading (Start:
 * game title, Pause: 'Paused', Results: the outcome heading) — but renders
 * no heading itself: GameSheet owns the dialog heading.
 */

export interface StartSheetProps {
  /** Pass-through: the node the island passes to GameSheet's heading. */
  title?: ReactNode
  gameTitle: string
  /** Exactly 3 short rules. */
  rules: string[]
  /** Known personal best or '—'; supplied later by the island. */
  best?: ReactNode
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
}

export function StartSheet(props: StartSheetProps): JSX.Element {
  // gameTitle is not rendered here — GameSheet renders it as the heading.
  const {
    rules,
    best,
    option,
    onStart,
    startDisabled,
    startPending,
    startLabel = 'Start',
    error,
    onHelp,
    onRecords,
  } = props
  const disabled = startDisabled === true || startPending === true

  return (
    <div className="std-sheet-body">
      <div className="std-sheet-top">
        <span className="std-kicker">Before you play</span>
        {best !== undefined && <span className="std-label">Best · {best}</span>}
      </div>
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
        <button
          type="button"
          id="start-btn"
          className="std-btn std-btn-primary"
          onClick={onStart}
          disabled={disabled}
        >
          {startLabel}
        </button>
        {(onHelp !== undefined || onRecords !== undefined) && (
          <div className="std-pair">
            {onHelp !== undefined && (
              <button
                type="button"
                className="std-btn std-btn-secondary"
                onClick={onHelp}
              >
                How to play
              </button>
            )}
            {onRecords !== undefined && (
              <button
                type="button"
                className="std-btn std-btn-secondary"
                onClick={onRecords}
              >
                Records
              </button>
            )}
          </div>
        )}
      </div>
    </div>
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
  /** Handle 'p'/'P' inside the dialog as Resume (never from editable or
   * control targets, never an already-handled event). */
  resumeOnKeyP?: boolean
  /** Optional settings slot, only for games that already have settings. */
  children?: ReactNode
}

export function PauseSheet(props: PauseSheetProps): JSX.Element {
  const { onResume, onRestart, onEndGame, resumeOnKeyP, children } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const onResumeRef = useRef(onResume)
  useInsertionEffect(() => {
    onResumeRef.current = onResume
  })

  // Keydown on the DIALOG content (the closest dialog when hosted in
  // GameSheet, this root otherwise) — never a document-level handler, so
  // isGameKeyBlocked's dialog guard and gameplay key handlers cannot fight.
  useEffect(() => {
    if (!resumeOnKeyP) {
      return
    }
    const root = rootRef.current
    if (!root) {
      return
    }
    // The union's addEventListener overloads don't unify — listen with a
    // plain Event handler and narrow to KeyboardEvent inside.
    const scope = root.closest('dialog') ?? root
    const onKeyDown = (event: Event) => {
      const keyEvent = event as KeyboardEvent
      if (keyEvent.key !== 'p' && keyEvent.key !== 'P') {
        return
      }
      if (
        keyEvent.defaultPrevented ||
        keyEvent.ctrlKey ||
        keyEvent.metaKey ||
        keyEvent.altKey
      ) {
        return
      }
      const target = keyEvent.target
      if (isEditableTarget(target)) {
        return
      }
      if (target instanceof Element && target.closest('button, a')) {
        return
      }
      event.stopPropagation()
      onResumeRef.current()
    }
    scope.addEventListener('keydown', onKeyDown)
    return () => scope.removeEventListener('keydown', onKeyDown)
  }, [resumeOnKeyP])

  return (
    <div ref={rootRef} className="std-sheet-body">
      <div className="std-actions">
        <button
          type="button"
          className="std-btn std-btn-primary"
          onClick={onResume}
        >
          Resume
        </button>
        <button
          type="button"
          className="std-btn std-btn-secondary"
          onClick={onRestart}
        >
          Restart
        </button>
        {onEndGame !== undefined && (
          <button
            type="button"
            className="std-btn std-btn-secondary"
            onClick={onEndGame}
          >
            End Game
          </button>
        )}
      </div>
      {children !== undefined && (
        <div className="std-sheet-settings">{children}</div>
      )}
    </div>
  )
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
      <div className="std-sheet-top">
        <span className="std-kicker">Run complete</span>
        {record !== undefined && <span className="std-record">{record}</span>}
      </div>
      <div className="std-score-row">
        <span className="std-label">Score</span>
        <span className="std-score-value" id="final-score">
          {score}
        </span>
      </div>
      <dl className="std-rows">
        {stats.map(stat => (
          <div key={stat.label}>
            <dt>{stat.label}</dt>
            <dd>{stat.value}</dd>
          </div>
        ))}
      </dl>
      {saveStatus !== undefined && (
        <div className="std-save-status">{saveStatus}</div>
      )}
      <div className="std-actions">
        <button
          type="button"
          className="std-btn std-btn-primary"
          onClick={onPlayAgain}
        >
          Play again
        </button>
        <div className="std-pair">
          {onRecords !== undefined && (
            <button
              type="button"
              className="std-btn std-btn-secondary"
              onClick={onRecords}
            >
              Records
            </button>
          )}
          <a className="std-btn std-btn-secondary" href={allGamesHref}>
            All games
          </a>
        </div>
      </div>
    </div>
  )
}
