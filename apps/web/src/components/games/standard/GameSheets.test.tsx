import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UseRemoteDataResult } from '@cetus/app-core'
import type {
  BestScoreResponse,
  GameLeaderboardResponse,
} from '@cetus/shared/api-dto'
import { installDialogStubs } from '@/test/dialog-stubs'
import { GameSheet } from './GameSheet'
import {
  HelpSheet,
  PauseSheet,
  RecordLine,
  RecordsSheet,
  ResultsSheet,
  SaveStatusLine,
  SegmentedOption,
  StartEyebrow,
  StartSheet,
  type HelpSheetProps,
  type PauseSheetProps,
  type RecordLineProps,
  type RecordsSheetProps,
  type ResultsSheetProps,
  type SaveStatusLineProps,
  type SegmentedOptionProps,
  type StartSheetProps,
} from './GameSheets'
import { resolveRecordDisplay } from './recordDisplay'
import type { BestBaseline } from './useGameRecords'

let restoreDialogStubs: () => void

beforeEach(() => {
  restoreDialogStubs = installDialogStubs()
})

afterEach(() => {
  restoreDialogStubs()
  document.body.innerHTML = ''
})

describe('StartSheet', () => {
  function startProps(overrides: Partial<StartSheetProps> = {}) {
    return {
      gameTitle: 'Snake',
      rules: ['Eat food to grow', 'Avoid walls and tail', 'Survive 60 seconds'],
      onStart: vi.fn(),
      ...overrides,
    } satisfies StartSheetProps
  }

  it('renders the three rules and Start', () => {
    const props = startProps()
    render(<StartSheet {...props} />)
    // P1: the kicker row moved OUT of the body — the island renders it
    // through GameSheet's eyebrow slot above the heading (StartEyebrow).
    expect(screen.queryByText('Before you play')).not.toBeInTheDocument()
    expect(screen.getByText('01')).toBeInTheDocument()
    expect(screen.getByText('02')).toBeInTheDocument()
    expect(screen.getByText('03')).toBeInTheDocument()
    expect(screen.getByText('Eat food to grow')).toBeInTheDocument()
    expect(screen.getByText('Survive 60 seconds')).toBeInTheDocument()

    const start = screen.getByRole('button', { name: 'Start' })
    expect(start).toHaveAttribute('id', 'start-btn')
    expect(start).toBeEnabled()
    fireEvent.click(start)
    expect(props.onStart).toHaveBeenCalledTimes(1)
  })

  it('renders the single option when supplied', () => {
    render(<StartSheet {...startProps({ option: <div>Difficulty</div> })} />)
    expect(screen.getByText('Difficulty')).toBeInTheDocument()
  })

  it('disables Start while disabled or pending', () => {
    const { rerender } = render(
      <StartSheet {...startProps({ startDisabled: true })} />
    )
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    rerender(<StartSheet {...startProps({ startPending: true })} />)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
  })

  it('disables How to play / Records while a start is pending, then re-enables them', () => {
    const onHelp = vi.fn()
    const onRecords = vi.fn()
    const { rerender } = render(
      <StartSheet {...startProps({ onHelp, onRecords, startPending: true })} />
    )
    const help = screen.getByRole('button', { name: 'How to play' })
    const records = screen.getByRole('button', { name: 'Records' })
    expect(help).toBeDisabled()
    expect(records).toBeDisabled()
    fireEvent.click(help)
    fireEvent.click(records)
    expect(onHelp).not.toHaveBeenCalled()
    expect(onRecords).not.toHaveBeenCalled()

    // Setup settled (including a rejected start): both actions return.
    rerender(
      <StartSheet {...startProps({ onHelp, onRecords, startPending: false })} />
    )
    expect(screen.getByRole('button', { name: 'How to play' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Records' })).toBeEnabled()
  })

  it('renders a custom start label', () => {
    render(<StartSheet {...startProps({ startLabel: 'Begin the dive' })} />)
    expect(
      screen.getByRole('button', { name: 'Begin the dive' })
    ).toBeInTheDocument()
  })

  it('renders the error with its retry above Start', () => {
    render(
      <StartSheet
        {...startProps({
          error: (
            <>
              Could not load the game.{' '}
              <button type="button" onClick={() => {}}>
                Retry
              </button>
            </>
          ),
        })}
      />
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('shows How to play / Records only when their callbacks are supplied', () => {
    const { rerender, container } = render(<StartSheet {...startProps()} />)
    expect(
      screen.queryByRole('button', { name: 'How to play' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Records' })
    ).not.toBeInTheDocument()
    // The catalog escape is always present: the mandatory Start sheet
    // must not trap the player (GameBar is inert beneath the modal).
    expect(screen.getByRole('link', { name: 'All games' })).toHaveAttribute(
      'href',
      '/#catalog'
    )

    rerender(
      <StartSheet {...startProps({ onHelp: vi.fn(), onRecords: vi.fn() })} />
    )
    expect(
      screen.getByRole('button', { name: 'How to play' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Records' })).toBeInTheDocument()
    // The pair holds exactly the two optional actions; All games is its
    // own full-width row (three lg flex-1 controls wrap on phones).
    const pair = container.querySelector('.std-pair')
    expect(pair).not.toBeNull()
    expect(pair?.children).toHaveLength(2)
    const allGames = screen.getByRole('link', { name: 'All games' })
    expect(pair?.contains(allGames)).toBe(false)
    expect(allGames.className).toContain('w-full')
  })

  it('wires the supplied help/records callbacks', () => {
    const onHelp = vi.fn()
    const onRecords = vi.fn()
    render(<StartSheet {...startProps({ onHelp, onRecords })} />)
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    expect(onHelp).toHaveBeenCalledTimes(1)
    expect(onRecords).toHaveBeenCalledTimes(1)
  })
})

describe('SegmentedOption', () => {
  type SegDifficulty = 'easy' | 'medium' | 'hard'
  const OPTIONS: { value: SegDifficulty; label: string }[] = [
    { value: 'easy', label: 'Easy · 8×8' },
    { value: 'medium', label: 'Medium · 10×10' },
    { value: 'hard', label: 'Hard · 12×12' },
  ]

  function segProps(
    overrides: Partial<SegmentedOptionProps<SegDifficulty>> = {}
  ) {
    return {
      label: 'Difficulty',
      name: 'difficulty',
      options: OPTIONS,
      value: 'medium',
      onChange: vi.fn(),
      ...overrides,
    } satisfies SegmentedOptionProps<SegDifficulty>
  }

  it('renders one radio per option with the legend as its accessible name', () => {
    render(<SegmentedOption {...segProps()} />)
    const group = screen.getByRole('group', { name: 'Difficulty' })
    const radios = within(group).getAllByRole('radio')
    expect(radios).toHaveLength(3)
    expect(
      screen.getByRole('radio', { name: 'Easy · 8×8' })
    ).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Medium · 10×10' })).toBeChecked()
    expect(
      screen.getByRole('radio', { name: 'Hard · 12×12' })
    ).not.toBeChecked()
  })

  it('checked follows value; a change fires exactly once per selection', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <SegmentedOption {...segProps({ value: 'easy', onChange })} />
    )
    expect(screen.getByRole('radio', { name: 'Easy · 8×8' })).toBeChecked()

    fireEvent.click(screen.getByRole('radio', { name: 'Hard · 12×12' }))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('hard')
    // Controlled: still on the old value until the parent commits it.
    expect(
      screen.getByRole('radio', { name: 'Hard · 12×12' })
    ).not.toBeChecked()

    rerender(<SegmentedOption {...segProps({ value: 'hard', onChange })} />)
    expect(screen.getByRole('radio', { name: 'Hard · 12×12' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Easy · 8×8' })).not.toBeChecked()
  })

  it('disabled blocks changes', () => {
    const onChange = vi.fn()
    render(<SegmentedOption {...segProps({ disabled: true, onChange })} />)
    expect(screen.getByRole('radio', { name: 'Easy · 8×8' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Hard · 12×12' })).toBeDisabled()

    fireEvent.click(screen.getByRole('radio', { name: 'Easy · 8×8' }))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('radio', { name: 'Medium · 10×10' })).toBeChecked()
  })
})

describe('StartEyebrow', () => {
  it('renders the kicker and the Best value — the P1 row above the heading', () => {
    render(<StartEyebrow best="2 140" />)
    const row = screen.getByText('Before you play').closest('.std-sheet-top')
    expect(row).not.toBeNull()
    expect(screen.getByText('Best · 2 140')).toBeInTheDocument()
  })

  it('renders the kicker alone when no best is supplied', () => {
    render(<StartEyebrow />)
    expect(screen.getByText('Before you play')).toBeInTheDocument()
    expect(screen.queryByText(/Best ·/)).not.toBeInTheDocument()
  })
})

describe('PauseSheet', () => {
  function pauseProps(overrides: Partial<PauseSheetProps> = {}) {
    return {
      onResume: vi.fn(),
      onRestart: vi.fn(),
      ...overrides,
    } satisfies PauseSheetProps
  }

  it('renders Resume, Restart and the supplied End Game action', () => {
    const props = pauseProps({ onEndGame: vi.fn() })
    render(<PauseSheet {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    fireEvent.click(screen.getByRole('button', { name: 'End Game' }))
    expect(props.onResume).toHaveBeenCalledTimes(1)
    expect(props.onRestart).toHaveBeenCalledTimes(1)
    expect(props.onEndGame).toHaveBeenCalledTimes(1)
  })

  it('omits End Game when not supplied', () => {
    render(<PauseSheet {...pauseProps()} />)
    expect(
      screen.queryByRole('button', { name: 'End Game' })
    ).not.toBeInTheDocument()
  })

  it('shows How to play only when onHelp is supplied and wires it', () => {
    const { rerender } = render(<PauseSheet {...pauseProps()} />)
    expect(
      screen.queryByRole('button', { name: 'How to play' })
    ).not.toBeInTheDocument()

    const onHelp = vi.fn()
    rerender(<PauseSheet {...pauseProps({ onHelp })} />)
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    expect(onHelp).toHaveBeenCalledTimes(1)
  })

  /** Checked query for the sheet body the P handler sits on. */
  function sheetBody(): Element {
    const body = document.querySelector('.std-sheet-body')
    if (!body) {
      throw new Error('sheet body missing')
    }
    return body
  }

  interface PauseDialogHarness {
    openDialog: boolean
    sheet: PauseSheetProps
  }

  function pauseInDialog({ openDialog, sheet }: PauseDialogHarness) {
    return render(
      <GameSheet open={openDialog} sheet="pause" title="Paused">
        <PauseSheet {...sheet} />
      </GameSheet>
    )
  }

  it('resumes with P inside an open Pause dialog only when resumeOnKeyP is set', () => {
    const enabled = pauseProps({ resumeOnKeyP: true })
    const enabledMount = pauseInDialog({ openDialog: true, sheet: enabled })
    fireEvent.keyDown(sheetBody(), { key: 'p' })
    expect(enabled.onResume).toHaveBeenCalledTimes(1)
    // Close/unmount the enabled instance FIRST: a still-open dialog would
    // defer the second sheet's showModal, leaving its dialog closed — the
    // P no-op below would then pass for the wrong reason.
    enabledMount.unmount()

    const disabled = pauseProps()
    const disabledMount = pauseInDialog({ openDialog: true, sheet: disabled })
    const disabledDialog = disabledMount.container.querySelector('dialog')
    if (!disabledDialog) {
      throw new Error('disabled sheet dialog missing')
    }
    // The disabled dialog must be ACTUALLY open (not deferred behind
    // another dialog) before the P key is meaningful.
    expect(disabledDialog.open).toBe(true)
    // Send P to the DISABLED instance's own sheet body — document-wide
    // queries would hit the enabled mount rendered first.
    const disabledBody =
      disabledMount.container.querySelector('.std-sheet-body')
    if (!disabledBody) {
      throw new Error('disabled sheet body missing')
    }
    fireEvent.keyDown(disabledBody, { key: 'p' })
    expect(disabled.onResume).not.toHaveBeenCalled()
  })

  it('P with focus on the Pause heading resumes', () => {
    const props = pauseProps({ resumeOnKeyP: true })
    pauseInDialog({ openDialog: true, sheet: props })
    // The heading lives OUTSIDE the sheet body — the handler must see keys
    // from the whole open dialog, not only the body.
    const heading = document.querySelector<HTMLElement>('.std-sheet-title')
    if (!heading) {
      throw new Error('sheet heading missing')
    }
    heading.focus()
    expect(heading).toHaveFocus()
    fireEvent.keyDown(heading, { key: 'p' })
    expect(props.onResume).toHaveBeenCalledTimes(1)
  })

  it('accepts the uppercase key', () => {
    const props = pauseProps({ resumeOnKeyP: true })
    pauseInDialog({ openDialog: true, sheet: props })
    fireEvent.keyDown(sheetBody(), { key: 'P' })
    expect(props.onResume).toHaveBeenCalledTimes(1)
  })

  it('ignores modified P', () => {
    const props = pauseProps({ resumeOnKeyP: true })
    pauseInDialog({ openDialog: true, sheet: props })
    fireEvent.keyDown(sheetBody(), { key: 'p', ctrlKey: true })
    fireEvent.keyDown(sheetBody(), { key: 'p', metaKey: true })
    fireEvent.keyDown(sheetBody(), { key: 'p', altKey: true })
    expect(props.onResume).not.toHaveBeenCalled()
  })

  it('ignores a held-P repeat (auto-repeat after pausing must not bounce out)', () => {
    const props = pauseProps({ resumeOnKeyP: true })
    pauseInDialog({ openDialog: true, sheet: props })
    fireEvent.keyDown(sheetBody(), { key: 'p', repeat: true })
    expect(props.onResume).not.toHaveBeenCalled()
  })

  it('prevents the default on a handled P', () => {
    const props = pauseProps({ resumeOnKeyP: true })
    pauseInDialog({ openDialog: true, sheet: props })
    const event = new KeyboardEvent('keydown', {
      key: 'p',
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      sheetBody().dispatchEvent(event)
    })
    expect(props.onResume).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('ignores P from editable and control targets', () => {
    const props = pauseProps({
      resumeOnKeyP: true,
      children: <input aria-label="setting" />,
    })
    pauseInDialog({ openDialog: true, sheet: props })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'p' })
    expect(props.onResume).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Resume' }), {
      key: 'p',
    })
    expect(props.onResume).not.toHaveBeenCalled()
  })

  it('a custom control handling P (preventDefault) blocks Resume', () => {
    const props = pauseProps({
      resumeOnKeyP: true,
      children: (
        <div
          data-testid="custom-control"
          tabIndex={-1}
          onKeyDown={event => {
            event.preventDefault()
          }}
        />
      ),
    })
    pauseInDialog({ openDialog: true, sheet: props })
    fireEvent.keyDown(screen.getByTestId('custom-control'), { key: 'p' })
    expect(props.onResume).not.toHaveBeenCalled()
  })

  it('has no effect when the dialog is closed', () => {
    const props = pauseProps({ resumeOnKeyP: true })
    pauseInDialog({ openDialog: false, sheet: props })
    fireEvent.keyDown(sheetBody(), { key: 'p' })
    expect(props.onResume).not.toHaveBeenCalled()
  })

  it('ignores already-handled P events', () => {
    const props = pauseProps({ resumeOnKeyP: true })
    pauseInDialog({ openDialog: true, sheet: props })
    const event = new KeyboardEvent('keydown', {
      key: 'p',
      bubbles: true,
      cancelable: true,
    })
    event.preventDefault()
    act(() => {
      sheetBody().dispatchEvent(event)
    })
    expect(props.onResume).not.toHaveBeenCalled()
  })

  it('stops the handled P event from bubbling into gameplay handlers', () => {
    const props = pauseProps({ resumeOnKeyP: true })
    pauseInDialog({ openDialog: true, sheet: props })
    const documentSpy = vi.fn()
    document.addEventListener('keydown', documentSpy)
    try {
      fireEvent.keyDown(sheetBody(), { key: 'p' })
      expect(props.onResume).toHaveBeenCalledTimes(1)
      expect(documentSpy).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', documentSpy)
    }
  })
})

describe('ResultsSheet', () => {
  function resultsProps(overrides: Partial<ResultsSheetProps> = {}) {
    return {
      outcome: 'Run complete',
      score: 190,
      stats: [
        { label: 'Final length', value: 22 },
        { label: 'Food eaten', value: 19 },
        { label: 'Survived', value: '60 s' },
      ],
      onPlayAgain: vi.fn(),
      ...overrides,
    } satisfies ResultsSheetProps
  }

  it('renders the score, the three stats and the actions', () => {
    const props = resultsProps({ onRecords: vi.fn() })
    render(<ResultsSheet {...props} />)

    const score = document.getElementById('final-score')
    expect(score).toHaveTextContent('190')
    expect(screen.getByText('Final length')).toBeInTheDocument()
    expect(screen.getByText('22')).toBeInTheDocument()
    expect(screen.getByText('Food eaten')).toBeInTheDocument()
    expect(screen.getByText('Survived')).toBeInTheDocument()
    expect(screen.getByText('60 s')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    expect(props.onPlayAgain).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    expect(props.onRecords).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('link', { name: 'All games' })).toBeInTheDocument()
  })

  it('exposes All games as a real link with the default href', () => {
    render(<ResultsSheet {...resultsProps()} />)
    // A real anchor keeps middle-click / open-in-new-tab semantics; jsdom
    // cannot navigate on anchor clicks, so the href is the contract here.
    expect(screen.getByRole('link', { name: 'All games' })).toHaveAttribute(
      'href',
      '/#catalog'
    )
  })

  it('honours a custom allGamesHref on the All games link', () => {
    render(<ResultsSheet {...resultsProps({ allGamesHref: '/games' })} />)
    expect(screen.getByRole('link', { name: 'All games' })).toHaveAttribute(
      'href',
      '/games'
    )
  })

  it('omits Records without a callback', () => {
    render(<ResultsSheet {...resultsProps()} />)
    expect(
      screen.queryByRole('button', { name: 'Records' })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'All games' })).toBeInTheDocument()
  })

  it('drops the kicker when it equals the outcome heading; the score is left-grouped with the record on the right (V3)', () => {
    render(
      <ResultsSheet
        {...resultsProps({
          record: (
            <RecordLine
              display={resolveRecordDisplay(
                { status: 'known', value: 120 },
                { score: 190, saveStatus: 'saved' }
              )}
              score={190}
            />
          ),
        })}
      />
    )
    // GameSheet renders "Run complete" as the outcome heading right above
    // — a second "Run complete" kicker row would repeat it: gone.
    expect(screen.queryByText('Run complete')).not.toBeInTheDocument()
    // Left group: the Score label sits above the value in ONE block; the
    // record (previous best) is the row's right side.
    const row = document.querySelector('.std-score-row')
    const main = row?.querySelector('.std-score-main')
    expect(main).not.toBeNull()
    expect(main?.contains(document.getElementById('final-score'))).toBe(true)
    expect(main?.querySelector('.std-label')?.textContent).toBe('Score')
    const record = row?.querySelector('.std-record')
    expect(record?.textContent).toContain('Previous best')
    expect(record?.querySelector('.std-record-value')?.textContent).toBe('120')
  })

  it('keeps the kicker for a non-repeating outcome heading', () => {
    render(<ResultsSheet {...resultsProps({ outcome: 'Circuit powered!' })} />)
    expect(screen.getByText('Run complete')).toBeInTheDocument()
  })

  it('renders the record and save-status lines when supplied', () => {
    render(
      <ResultsSheet
        {...resultsProps({ record: 'New best', saveStatus: 'Score saved' })}
      />
    )
    expect(screen.getByText('New best')).toBeInTheDocument()
    expect(screen.getByText('Score saved')).toBeInTheDocument()
  })

  it('announces save updates from a persistent polite status region', () => {
    // The save-status slot mounts as role="status"/aria-live="polite"
    // and STAYS that one element while Results is open: a pending →
    // saved update re-renders inside it (announced politely) without
    // remounting the region or moving focus.
    const { rerender } = render(
      <ResultsSheet
        {...resultsProps({
          saveStatus: <SaveStatusLine status="pending" signedIn />,
        })}
      />
    )
    const region = screen.getByRole('status')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveTextContent('Saving score…')

    rerender(
      <ResultsSheet
        {...resultsProps({
          saveStatus: <SaveStatusLine status="saved" signedIn />,
        })}
      />
    )
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent('Score saved')
  })

  it('keeps the status region mounted but empty for an absent status', () => {
    render(
      <ResultsSheet
        {...resultsProps({
          saveStatus: <SaveStatusLine status={undefined} signedIn />,
        })}
      />
    )
    const region = screen.getByRole('status')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toBeEmptyDOMElement()
  })

  it('renders no status region without a saveStatus slot', () => {
    render(<ResultsSheet {...resultsProps()} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})

describe('HelpSheet', () => {
  function helpProps(overrides: Partial<HelpSheetProps> = {}) {
    return {
      title: 'How to play',
      sections: [
        {
          title: 'Rules',
          content: <p>Steer; eat food; survive 60 seconds.</p>,
        },
        { title: 'Scoring', content: <p>Each food is worth 10 points.</p> },
        { title: 'Controls', content: <p>Arrows/WASD, P, D-pad.</p> },
      ],
      onBack: vi.fn(),
      ...overrides,
    } satisfies HelpSheetProps
  }

  it('renders Rules expanded and Scoring/Controls collapsed', () => {
    render(<HelpSheet {...helpProps()} />)
    const details = document.querySelectorAll('details')
    expect(details).toHaveLength(3)
    expect(details[0].querySelector('summary')).toHaveTextContent('Rules')
    expect(details[0]).toHaveAttribute('open')
    expect(details[1].querySelector('summary')).toHaveTextContent('Scoring')
    expect(details[1]).not.toHaveAttribute('open')
    expect(details[2].querySelector('summary')).toHaveTextContent('Controls')
    expect(details[2]).not.toHaveAttribute('open')
  })

  it('toggles a collapsed section open from its summary', () => {
    render(<HelpSheet {...helpProps()} />)
    const scoring = document.querySelectorAll('details')[1]
    expect(scoring).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText('Scoring'))
    expect(scoring).toHaveAttribute('open')
  })

  it('renders the note prominently when supplied and omits it otherwise', () => {
    const { rerender } = render(<HelpSheet {...helpProps()} />)
    expect(screen.queryByText(/time keeps running/)).not.toBeInTheDocument()

    rerender(
      <HelpSheet
        {...helpProps({ note: 'This run is timed — time keeps running.' })}
      />
    )
    expect(screen.getByText(/time keeps running/)).toBeInTheDocument()
  })

  it('wires the Got it close action and renders no game actions', () => {
    const props = helpProps()
    render(<HelpSheet {...props} />)
    const close = screen.getByRole('button', { name: 'Got it' })
    expect(document.querySelectorAll('button')).toHaveLength(1)
    fireEvent.click(close)
    expect(props.onBack).toHaveBeenCalledTimes(1)
  })
})

describe('RecordsSheet', () => {
  function remote<T>(
    overrides: Partial<UseRemoteDataResult<T>> = {}
  ): UseRemoteDataResult<T> {
    return {
      data: undefined,
      loading: false,
      error: null,
      refresh: vi.fn(),
      ...overrides,
    }
  }

  const BOARD: GameLeaderboardResponse = {
    gameId: 'snake',
    gameName: 'Snake',
    leaderboard: [
      {
        rank: 1,
        name: 'Nova',
        username: 'nova',
        score: 220,
        created_at: '2026-01-01T00:00:00.000Z',
        image: null,
      },
      {
        rank: 2,
        name: 'Rex',
        username: null,
        score: 90,
        created_at: '2026-01-01T00:00:00.000Z',
        image: null,
      },
    ],
  }

  function recordsProps(overrides: Partial<RecordsSheetProps> = {}) {
    return {
      title: 'Records',
      signedIn: true,
      best: remote<BestScoreResponse>({ data: { bestScore: 120 } }),
      leaderboard: remote<GameLeaderboardResponse>({ data: BOARD }),
      onBack: vi.fn(),
      ...overrides,
    } satisfies RecordsSheetProps
  }

  it('signed-in: shows the personal best value and the ranked leaderboard (name + mono score)', () => {
    render(<RecordsSheet {...recordsProps()} />)
    expect(screen.getByText('Personal best')).toBeInTheDocument()
    expect(screen.getByText('120')).toBeInTheDocument()
    const rows = screen.getAllByRole('term')
    expect(rows[0]).toHaveTextContent('1. Nova')
    expect(rows[1]).toHaveTextContent('2. Rex')
    const scores = screen.getAllByRole('definition')
    expect(scores[0]).toHaveTextContent('220')
    expect(scores[1]).toHaveTextContent('90')
    expect(
      screen.queryByRole('link', {
        name: 'Sign in to track your personal best',
      })
    ).not.toBeInTheDocument()
  })

  it('signed-in: a resolved null best renders No score yet', () => {
    render(
      <RecordsSheet
        {...recordsProps({
          best: remote<BestScoreResponse>({ data: { bestScore: null } }),
        })}
      />
    )
    expect(screen.getByText('No score yet')).toBeInTheDocument()
  })

  it('signed-in: a resolved zero best renders the number 0, never No score yet', () => {
    // 0 is a real best (the baseline treats it as known 0): only a null
    // response is "no record yet". A ranked leaderboard row can also
    // carry a real 0 — it must render as a score, not as missing data.
    render(
      <RecordsSheet
        {...recordsProps({
          best: remote<BestScoreResponse>({ data: { bestScore: 0 } }),
          leaderboard: remote<GameLeaderboardResponse>({
            data: {
              ...BOARD,
              leaderboard: [
                {
                  rank: 1,
                  name: 'Zero',
                  username: null,
                  score: 0,
                  created_at: '2026-01-01T00:00:00.000Z',
                  image: null,
                },
              ],
            },
          }),
        })}
      />
    )
    expect(screen.getByText('Personal best')).toBeInTheDocument()
    // Both the best label and the ranked row's score render the real 0.
    expect(screen.getAllByText('0')).toHaveLength(2)
    expect(screen.queryByText('No score yet')).not.toBeInTheDocument()
    // The ranked row: name as the term, the 0 score as its definition.
    expect(screen.getByRole('term')).toHaveTextContent('1. Zero')
    expect(screen.getByRole('definition')).toHaveTextContent('0')
  })

  it('signed-in: unresolved best shows Loading…, unknown shows an em dash', () => {
    const { rerender } = render(
      <RecordsSheet
        {...recordsProps({
          best: remote<BestScoreResponse>({ loading: true }),
        })}
      />
    )
    expect(screen.getByText('Loading…')).toBeInTheDocument()

    rerender(
      <RecordsSheet {...recordsProps({ best: remote<BestScoreResponse>() })} />
    )
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('signed-in: best error offers Retry on best.refresh, stale value stays visible', () => {
    const best = remote<BestScoreResponse>({
      data: { bestScore: 120 },
      error: new Error('offline'),
    })
    render(<RecordsSheet {...recordsProps({ best })} />)
    // Stale value + error side by side. The retryable error announces
    // POLITELY (role="status"), never assertively.
    expect(screen.getByText('120')).toBeInTheDocument()
    expect(
      screen
        .getAllByRole('status')
        .find(el => el.textContent?.includes('Could not load your best score.'))
    ).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(best.refresh).toHaveBeenCalledTimes(1)
  })

  it('signed-in: leaderboard error offers Retry on leaderboard.refresh, stale rows stay', () => {
    const leaderboard = remote<GameLeaderboardResponse>({
      data: BOARD,
      error: new Error('offline'),
    })
    render(<RecordsSheet {...recordsProps({ leaderboard })} />)
    expect(screen.getAllByRole('term')).toHaveLength(2)
    expect(
      screen
        .getAllByRole('status')
        .find(el => el.textContent?.includes('Could not load the leaderboard.'))
    ).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(leaderboard.refresh).toHaveBeenCalledTimes(1)
  })

  it.each(['best', 'leaderboard'] as const)(
    'signed-in: %s Retry moves focus to the sheet heading before refreshing',
    failing => {
      const best = remote<BestScoreResponse>({
        data: { bestScore: 120 },
        error: failing === 'best' ? new Error('offline') : null,
      })
      const leaderboard = remote<GameLeaderboardResponse>({
        data: BOARD,
        error: failing === 'leaderboard' ? new Error('offline') : null,
      })
      render(
        <dialog open data-game-sheet="records">
          <h2 className="std-sheet-title" tabIndex={-1}>
            Records
          </h2>
          <RecordsSheet {...recordsProps({ best, leaderboard })} />
        </dialog>
      )
      const retry = screen.getByRole('button', { name: 'Retry' })
      retry.focus()
      expect(retry).toHaveFocus()

      fireEvent.click(retry)
      expect(screen.getByRole('heading', { name: 'Records' })).toHaveFocus()
      expect(
        failing === 'best' ? best.refresh : leaderboard.refresh
      ).toHaveBeenCalledTimes(1)
    }
  )

  it('signed-in: loading and empty leaderboard states', () => {
    const { rerender } = render(
      <RecordsSheet
        {...recordsProps({
          leaderboard: remote<GameLeaderboardResponse>({ loading: true }),
        })}
      />
    )
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    // The persistent polite region announces loading without focus moves.
    expect(
      screen
        .getAllByRole('status')
        .some(el => el.textContent?.includes('Loading leaderboard…'))
    ).toBe(true)

    rerender(
      <RecordsSheet
        {...recordsProps({
          leaderboard: remote<GameLeaderboardResponse>({
            data: { gameId: 'snake', gameName: 'Snake', leaderboard: [] },
          }),
        })}
      />
    )
    expect(screen.getByText('No scores yet')).toBeInTheDocument()
    // Completion (including the empty state) is announced politely too.
    expect(
      screen
        .getAllByRole('status')
        .some(el => el.textContent?.includes('No scores yet'))
    ).toBe(true)
    expect(screen.queryByRole('term')).not.toBeInTheDocument()

    // Idle (no data, no error, not loading): neutral — never an empty
    // claim, only response data can establish an empty board.
    rerender(
      <RecordsSheet
        {...recordsProps({ leaderboard: remote<GameLeaderboardResponse>() })}
      />
    )
    expect(screen.queryByText('No scores yet')).not.toBeInTheDocument()
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument()
    expect(screen.queryByRole('term')).not.toBeInTheDocument()
  })

  it('signed-in: a failed leaderboard fetch shows its error but NOT the empty state', () => {
    // An error does not establish that the board is empty.
    render(
      <RecordsSheet
        {...recordsProps({
          leaderboard: remote<GameLeaderboardResponse>({
            error: new Error('offline'),
          }),
        })}
      />
    )
    expect(
      screen
        .getAllByRole('status')
        .find(el => el.textContent?.includes('Could not load the leaderboard.'))
    ).toBeDefined()
    expect(screen.queryByText('No scores yet')).not.toBeInTheDocument()
    expect(screen.queryByRole('term')).not.toBeInTheDocument()
  })

  it('guest: sign-in prompt links signInHref and no personal best block renders', () => {
    render(<RecordsSheet {...recordsProps({ signedIn: false, best: null })} />)
    const prompt = screen.getByRole('link', {
      name: 'Sign in to track your personal best',
    })
    expect(prompt).toHaveAttribute('href', '/login')
    expect(screen.queryByText('Personal best')).not.toBeInTheDocument()
    // The public leaderboard still renders.
    expect(screen.getAllByRole('term')).toHaveLength(2)
  })

  it('guest: a custom signInHref wins over the default', () => {
    render(
      <RecordsSheet
        {...recordsProps({
          signedIn: false,
          best: null,
          signInHref: '/signup',
        })}
      />
    )
    expect(
      screen.getByRole('link', { name: 'Sign in to track your personal best' })
    ).toHaveAttribute('href', '/signup')
  })

  it('renders the note prominently when supplied and omits it otherwise', () => {
    const { rerender } = render(<RecordsSheet {...recordsProps()} />)
    expect(screen.queryByText(/time keeps running/)).not.toBeInTheDocument()

    rerender(
      <RecordsSheet
        {...recordsProps({
          note: 'Time keeps running while this sheet is open.',
        })}
      />
    )
    // Prominent like HelpSheet.note: the std-sheet-note callout.
    expect(document.querySelector('.std-sheet-note')).toHaveTextContent(
      'Time keeps running while this sheet is open.'
    )
  })

  it('wires Back and makes no other game actions available', () => {
    const props = recordsProps()
    render(<RecordsSheet {...props} />)
    expect(
      screen.getAllByRole('button').map(button => button.textContent)
    ).toEqual(['Back'])
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(props.onBack).toHaveBeenCalledTimes(1)
  })

  it('renders the optional content slot before Back while keeping pilot content and order', () => {
    render(
      <RecordsSheet {...recordsProps()}>
        <section aria-label="Visit history">
          <p>Dive 1 · 88% on target · ×4</p>
        </section>
      </RecordsSheet>
    )
    const history = screen.getByText('Dive 1 · 88% on target · ×4')
    const back = screen.getByRole('button', { name: 'Back' })
    // The slot sits after the pilot Personal best / Leaderboard content and
    // before Back in DOM (and therefore keyboard) order.
    expect(screen.getByText('Personal best')).toBeInTheDocument()
    expect(screen.getAllByRole('term')).toHaveLength(2)
    expect(
      history.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      screen.getByText('Personal best').compareDocumentPosition(history) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      screen.getAllByRole('button').map(button => button.textContent)
    ).toEqual(['Back'])
  })
})

describe('RecordLine', () => {
  function recordProps(
    baseline: BestBaseline,
    score: number,
    saveStatus: 'saved' | 'pending' | 'unconfirmed' | undefined
  ): RecordLineProps {
    return {
      display: resolveRecordDisplay(baseline, { score, saveStatus }),
      score,
    }
  }

  it('known baseline: muted Previous best label over the mono value, badge only on a qualifying New best (V3)', () => {
    const { rerender } = render(
      <RecordLine
        {...recordProps({ status: 'known', value: 120 }, 190, 'saved')}
      />
    )
    expect(screen.getByText('Previous best')).toBeInTheDocument()
    expect(screen.getByText('120')).toBeInTheDocument()
    expect(document.querySelector('.std-record-value')).toHaveTextContent('120')
    expect(screen.getByText('New best')).toBeInTheDocument()

    // Equal-to-best saved scores are not New best.
    rerender(
      <RecordLine
        {...recordProps({ status: 'known', value: 190 }, 190, 'saved')}
      />
    )
    expect(screen.getByText('Previous best')).toBeInTheDocument()
    expect(screen.getByText('190')).toBeInTheDocument()
    expect(screen.queryByText('New best')).not.toBeInTheDocument()
  })

  it('none baseline: value None (+ badge when qualified)', () => {
    render(<RecordLine {...recordProps({ status: 'none' }, 190, 'saved')} />)
    expect(screen.getByText('Previous best')).toBeInTheDocument()
    expect(screen.getByText('None')).toBeInTheDocument()
    expect(screen.getByText('New best')).toBeInTheDocument()
  })

  it('unknown baseline: value — and never a badge (even for a saved score)', () => {
    render(<RecordLine {...recordProps({ status: 'unknown' }, 190, 'saved')} />)
    expect(screen.getByText('Previous best')).toBeInTheDocument()
    expect(document.querySelector('.std-record-value')).toHaveTextContent('—')
    expect(screen.queryByText('New best')).not.toBeInTheDocument()
  })

  it('shows no badge while the save is only pending', () => {
    render(<RecordLine {...recordProps({ status: 'none' }, 190, 'pending')} />)
    expect(screen.getByText('None')).toBeInTheDocument()
    expect(screen.queryByText('New best')).not.toBeInTheDocument()
  })
})

describe('SaveStatusLine', () => {
  function statusProps(
    overrides: Partial<SaveStatusLineProps> = {}
  ): SaveStatusLineProps {
    return {
      status: 'saved',
      signedIn: true,
      ...overrides,
    } satisfies SaveStatusLineProps
  }

  it('pending renders the neutral Saving score… line', () => {
    render(<SaveStatusLine {...statusProps({ status: 'pending' })} />)
    expect(screen.getByText('Saving score…')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('saved renders Score saved', () => {
    render(<SaveStatusLine {...statusProps({ status: 'saved' })} />)
    expect(screen.getByText('Score saved')).toBeInTheDocument()
  })

  it('absent status renders nothing — never an error by itself', () => {
    render(<SaveStatusLine {...statusProps({ status: undefined })} />)
    expect(screen.queryByText(/not saved/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Score saved')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('unconfirmed guest: sign-in prompt to the default /login, no failure alert', () => {
    render(
      <SaveStatusLine
        {...statusProps({ status: 'unconfirmed', signedIn: false })}
      />
    )
    const prompt = screen.getByRole('link', {
      name: 'Sign in to save your scores',
    })
    expect(prompt).toHaveAttribute('href', '/login')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/not saved/i)).not.toBeInTheDocument()
  })

  it('unconfirmed UNAUTHENTICATED code is a sign-in prompt even when signed in; custom href wins', () => {
    const { rerender } = render(
      <SaveStatusLine
        {...statusProps({ status: 'unconfirmed', code: 'UNAUTHENTICATED' })}
      />
    )
    expect(
      screen.getByRole('link', { name: 'Sign in to save your scores' })
    ).toHaveAttribute('href', '/login')

    rerender(
      <SaveStatusLine
        {...statusProps({
          status: 'unconfirmed',
          code: 'UNAUTHENTICATED',
          signedIn: false,
          signInHref: '/signup',
        })}
      />
    )
    expect(
      screen.getByRole('link', { name: 'Sign in to save your scores' })
    ).toHaveAttribute('href', '/signup')
  })

  it('unconfirmed network failure says the save is unconfirmed, not definitely lost', () => {
    render(
      <SaveStatusLine
        {...statusProps({ status: 'unconfirmed', code: 'NETWORK_ERROR' })}
      />
    )
    expect(
      screen.getByText('Score not confirmed — network error')
    ).toBeInTheDocument()
    expect(screen.queryByText(/Score not saved/)).not.toBeInTheDocument()
  })

  it('unconfirmed server-rejected failure is a rejected write, not an uncertain one', () => {
    render(
      <SaveStatusLine
        {...statusProps({ status: 'unconfirmed', code: 'SCORE_REJECTED' })}
      />
    )
    expect(screen.getByText('Score not saved')).toBeInTheDocument()
    expect(screen.queryByText(/not confirmed/)).not.toBeInTheDocument()
  })

  it('unconfirmed score-context failure is a rejected write with the public reason', () => {
    render(
      <SaveStatusLine
        {...statusProps({
          status: 'unconfirmed',
          code: 'SCORE_CONTEXT_UNAVAILABLE',
        })}
      />
    )
    expect(
      screen.getByText('Score not saved — score service unavailable')
    ).toBeInTheDocument()
  })

  it('unconfirmed without a code says the save is unconfirmed only', () => {
    render(
      <SaveStatusLine
        {...statusProps({ status: 'unconfirmed', code: undefined })}
      />
    )
    expect(screen.getByText('Score not confirmed')).toBeInTheDocument()
    expect(screen.queryByText(/network|unavailable/i)).not.toBeInTheDocument()
  })
})
