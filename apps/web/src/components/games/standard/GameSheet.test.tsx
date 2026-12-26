import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GameID } from '@cetus/shared/games'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { installDialogStubs } from '@/test/dialog-stubs'
import { GameSheet, SHEET_CONFIRMED_CLOSE_EVENT } from './GameSheet'
import { ResultsSheet, StartSheet } from './GameSheets'
import type { GameSheetId } from './sheetState'
import { StandardGameShell } from './StandardGameShell'

let restoreDialogStubs: () => void

beforeEach(() => {
  restoreDialogStubs = installDialogStubs()
})

afterEach(() => {
  restoreDialogStubs()
  document.body.innerHTML = ''
})

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

interface HarnessProps {
  open?: boolean
  sheet?: GameSheetId
  phase?: 'idle' | 'running' | 'paused' | 'finished'
  mandatory?: boolean
  tools?: ReactNode
  eyebrow?: ReactNode
  onDismiss?: () => void
  onClosed?: () => void
}

/** Minimal shell + sheet harness (the shape the Snake island will use). */
function SheetHarness({
  open = false,
  sheet = 'start',
  phase = 'idle',
  mandatory = false,
  tools,
  eyebrow,
  onDismiss,
  onClosed,
}: HarnessProps) {
  return (
    <StandardGameShell
      gameId={GameID.SNAKE}
      title="Snake"
      phase={phase}
      hud={[{ label: 'Score', value: 0 }]}
      board={<p>the board</p>}
      tools={tools}
    >
      <GameSheet
        open={open}
        sheet={sheet}
        eyebrow={eyebrow}
        title={
          sheet === 'pause'
            ? 'Paused'
            : sheet === 'results'
              ? 'Run complete'
              : 'Snake'
        }
        mandatory={mandatory}
        onDismiss={onDismiss}
        onClosed={onClosed}
      >
        <p data-testid="sheet-content">{sheet} content</p>
      </GameSheet>
    </StandardGameShell>
  )
}

describe('GameSheet', () => {
  it('P1: renders the eyebrow above the heading; the h2 stays the accessible name and the initial focus target', () => {
    render(
      <SheetHarness open eyebrow={<p data-testid="eyebrow">eyebrow row</p>} />
    )
    const dialog = sheetDialog()
    const eyebrow = dialog.querySelector('[data-testid="eyebrow"]')
    const heading = dialog.querySelector('.std-sheet-title')
    expect(eyebrow).not.toBeNull()
    expect(heading).not.toBeNull()
    // Visual order: the eyebrow row precedes the focused heading...
    expect(eyebrow?.nextElementSibling).toBe(heading)
    // ...but the accessible name and the initial focus are still the h2.
    expect(dialog).toHaveAccessibleName('Snake')
    expect(heading).toHaveFocus()
  })

  it('opens via showModal when open turns true and closes on false', () => {
    const { rerender } = render(<SheetHarness />)
    const dialog = sheetDialog()
    expect(dialog.open).toBe(false)
    rerender(<SheetHarness open />)
    expect(dialog.open).toBe(true)
    rerender(<SheetHarness open={false} />)
    expect(dialog.open).toBe(false)
  })

  it('focuses the heading on open and on sheet change, resetting scroll', () => {
    const { rerender } = render(<SheetHarness open={false} />)
    const dialog = sheetDialog()
    const heading = dialog.querySelector<HTMLElement>('.std-sheet-title')
    const content = dialog.querySelector<HTMLElement>('.std-sheet-content')
    if (!heading || !content) {
      throw new Error('sheet heading/content missing')
    }

    rerender(<SheetHarness open />)
    expect(heading).toHaveFocus()

    Object.defineProperty(content, 'scrollTop', {
      value: 120,
      writable: true,
      configurable: true,
    })
    rerender(<SheetHarness open sheet="results" />)
    expect(
      screen.getByRole('heading', { name: 'Run complete' })
    ).toBeInTheDocument()
    expect(heading).toHaveFocus()
    expect(content.scrollTop).toBe(0)
  })

  it('mandatory sheets: Escape is prevented and onDismiss is not called', () => {
    const onDismiss = vi.fn()
    render(<SheetHarness open mandatory onDismiss={onDismiss} />)
    const dialog = sheetDialog()
    const cancelled = fireEvent(
      dialog,
      new Event('cancel', { cancelable: true })
    )
    expect(cancelled).toBe(false)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('mandatory sheets: a backdrop click does nothing', () => {
    const onDismiss = vi.fn()
    render(<SheetHarness open mandatory onDismiss={onDismiss} />)
    fireEvent.click(sheetDialog())
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('non-mandatory sheets: Escape requests dismissal once', () => {
    const onDismiss = vi.fn()
    render(<SheetHarness open onDismiss={onDismiss} />)
    // preventDefault() happens for BOTH kinds — Escape never silently
    // dismisses; non-mandatory sheets only ASK the island via onDismiss.
    const cancelled = fireEvent(
      sheetDialog(),
      new Event('cancel', { cancelable: true })
    )
    expect(cancelled).toBe(false)
    expect(sheetDialog().open).toBe(true)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('non-mandatory sheets: a backdrop click requests dismissal, content clicks do not', () => {
    const onDismiss = vi.fn()
    render(<SheetHarness open onDismiss={onDismiss} />)
    fireEvent.click(screen.getByTestId('sheet-content'))
    expect(onDismiss).not.toHaveBeenCalled()
    fireEvent.click(sheetDialog())
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('reports onClosed when open turns false and the dialog closes', () => {
    const onClosed = vi.fn()
    const { rerender } = render(<SheetHarness open onClosed={onClosed} />)
    rerender(<SheetHarness open={false} onClosed={onClosed} />)
    expect(sheetDialog().open).toBe(false)
    expect(onClosed).toHaveBeenCalledTimes(1)
  })

  it('reports a prop-driven close exactly once — the late native close adds nothing', () => {
    const onClosed = vi.fn()
    const confirmed = vi.fn()
    const { rerender } = render(<SheetHarness open onClosed={onClosed} />)
    document.addEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
    // Chromium queues the native close as a LATER task: hold it back and
    // deliver it by hand (jsdom's stub would fire it inside close()).
    const dialog = sheetDialog()
    dialog.close = function closeWithoutEvent(this: HTMLDialogElement) {
      this.open = false
    }
    rerender(<SheetHarness open={false} onClosed={onClosed} />)
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(confirmed).toHaveBeenCalledTimes(1)
    act(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(confirmed).toHaveBeenCalledTimes(1)
    document.removeEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
  })

  it('dedupes two queued native closes after a close-reopen-close (per-close count)', () => {
    const onClosed = vi.fn()
    const confirmed = vi.fn()
    const { rerender } = render(<SheetHarness open onClosed={onClosed} />)
    document.addEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
    const dialog = sheetDialog()
    dialog.close = function closeWithoutEvent(this: HTMLDialogElement) {
      this.open = false
    }
    // Two prop-driven closes before EITHER queued native close is delivered
    // (Chromium can hold both): a single pending flag is consumed by the
    // first late close and the second would report a THIRD close.
    rerender(<SheetHarness open={false} onClosed={onClosed} />)
    rerender(<SheetHarness open onClosed={onClosed} />)
    rerender(<SheetHarness open={false} onClosed={onClosed} />)
    expect(onClosed).toHaveBeenCalledTimes(2)
    expect(confirmed).toHaveBeenCalledTimes(2)
    act(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    act(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    expect(onClosed).toHaveBeenCalledTimes(2)
    expect(confirmed).toHaveBeenCalledTimes(2)
    document.removeEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
  })

  it('mixed interleaving: prop close → queued native → reopen → native close with a reward open reports exactly twice', () => {
    const onClosed = vi.fn()
    const confirmed = vi.fn()
    const { rerender } = render(<SheetHarness open onClosed={onClosed} />)
    document.addEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
    const dialog = sheetDialog()
    dialog.close = function closeWithoutEvent(this: HTMLDialogElement) {
      this.open = false
    }
    // The reviewer's exact sequence: prop-driven close (report #1) with
    // its native close still queued → reopen → browser-initiated native
    // close while a reward dialog owns the top layer → the queued native
    // events are delivered in order.
    rerender(<SheetHarness open={false} onClosed={onClosed} />)
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(confirmed).toHaveBeenCalledTimes(1)
    rerender(<SheetHarness open onClosed={onClosed} />)
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)
    act(() => {
      dialog.close()
    })
    expect(dialog.open).toBe(false)
    // Queued events, in order: the first belongs to the ALREADY reported
    // prop-driven close (consume the count, return — no report, no C5);
    // the second is the genuine native close (C5 reports it — R27).
    act(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    act(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    // Exactly 2 reports for 2 closes (the pre-fix fall-through made 3).
    expect(onClosed).toHaveBeenCalledTimes(2)
    expect(confirmed).toHaveBeenCalledTimes(2)
    document.removeEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
    foreign.remove()
  })

  it('defers re-entry behind an open foreign dialog, then re-opens when it closes (C5)', () => {
    const onClosed = vi.fn()
    const confirmed = vi.fn()
    render(<SheetHarness open onClosed={onClosed} />)
    // The sheet is shown; then a reward dialog opens above it before the
    // browser closes the sheet dialog (the race the guard protects).
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)

    // No re-show while the reward owns the top layer; the close is
    // reported so the shell's sheet state stays consistent.
    document.addEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
    act(() => {
      sheetDialog().close()
    })
    expect(sheetDialog().open).toBe(false)
    expect(onClosed).toHaveBeenCalledTimes(1)
    // Pure C5 (no prior synchronous report): exactly one report — R27.
    expect(confirmed).toHaveBeenCalledTimes(1)

    // The reward closes: the deferred re-entry puts the mandatory sheet
    // back (it cannot stay closed with `open` still true) and focuses
    // its heading.
    act(() => {
      foreign.close()
    })
    expect(sheetDialog().open).toBe(true)
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(confirmed).toHaveBeenCalledTimes(1)
    expect(sheetDialog().querySelector('.std-sheet-title')).toHaveFocus()

    document.removeEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
    foreign.remove()
  })

  it('reopens when the dialog closes natively while still open (slipped Escape)', () => {
    const onClosed = vi.fn()
    const confirmed = vi.fn()
    document.addEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
    render(<SheetHarness open onClosed={onClosed} />)
    const dialog = sheetDialog()
    const showModal = vi.spyOn(dialog, 'showModal')
    // Simulate Chrome ignoring cancel's preventDefault: the native close
    // lands while React state still says open.
    act(() => {
      dialog.close()
    })
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(true)
    // The sheet never actually stayed closed, so nothing is reported.
    expect(onClosed).not.toHaveBeenCalled()
    expect(confirmed).not.toHaveBeenCalled()
    document.removeEventListener(SHEET_CONFIRMED_CLOSE_EVENT, confirmed)
  })

  it('ignores a close event that arrives while the dialog is still open', () => {
    const onClosed = vi.fn()
    render(<SheetHarness open onClosed={onClosed} />)
    const dialog = sheetDialog()
    // A close event without the dialog actually closing (open stays
    // true) must not report a close the DOM never made.
    act(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    expect(dialog.open).toBe(true)
    expect(onClosed).not.toHaveBeenCalled()
  })

  it('marks mandatory sheets closedby="none" and leaves others unset', () => {
    const { rerender } = render(<SheetHarness open mandatory />)
    expect(sheetDialog()).toHaveAttribute('closedby', 'none')
    rerender(<SheetHarness open mandatory={false} />)
    expect(sheetDialog()).not.toHaveAttribute('closedby')
  })

  it('abandons the deferred re-entry when open turns false before the reward closes (C5)', () => {
    const { rerender } = render(<SheetHarness open />)
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)

    act(() => {
      sheetDialog().close()
    })
    expect(sheetDialog().open).toBe(false)

    // The island decided the sheet is no longer wanted before the reward
    // dismissed: the pending re-entry must die with it.
    rerender(<SheetHarness open={false} />)
    act(() => {
      foreign.close()
    })
    expect(sheetDialog().open).toBe(false)

    foreign.remove()
  })

  it('chains the C5 re-entry across a replacement reward that opens in the same task', () => {
    render(<SheetHarness open />)
    const rewardA = document.createElement('dialog')
    rewardA.setAttribute('open', '')
    document.body.append(rewardA)
    act(() => {
      sheetDialog().close()
    })
    expect(sheetDialog().open).toBe(false)

    // A replacement reward is ALREADY open within A's close dispatch (the
    // re-entry check runs synchronously); B's close then triggers the
    // re-entry.
    const rewardB = document.createElement('dialog')
    rewardB.setAttribute('open', '')
    act(() => {
      document.body.append(rewardB)
      rewardA.close()
    })
    expect(sheetDialog().open).toBe(false)

    act(() => {
      rewardB.close()
    })
    expect(sheetDialog().open).toBe(true)

    rewardA.remove()
    rewardB.remove()
  })

  it('does not re-show the sheet when the deferred re-entry fires after it reopened (C5)', () => {
    const onClosed = vi.fn()
    render(<SheetHarness open onClosed={onClosed} />)
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)
    act(() => {
      sheetDialog().close()
    })
    expect(sheetDialog().open).toBe(false)

    // Another path re-shows the sheet before the reward closes; the
    // deferred re-entry must then stand down instead of showModal-ing
    // an already-open dialog.
    const showModal = vi.spyOn(sheetDialog(), 'showModal')
    act(() => {
      sheetDialog().showModal()
    })
    expect(showModal).toHaveBeenCalledTimes(1)
    act(() => {
      foreign.close()
    })
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(sheetDialog().open).toBe(true)
    expect(onClosed).toHaveBeenCalledTimes(1)

    foreign.remove()
  })

  it('defers showModal while a foreign dialog is open, then opens on its close', () => {
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)

    const { rerender } = render(<SheetHarness />)
    const dialog = sheetDialog()
    const showModal = vi.spyOn(dialog, 'showModal')

    rerender(<SheetHarness open />)
    expect(showModal).not.toHaveBeenCalled()
    expect(dialog.open).toBe(false)

    act(() => {
      foreign.close()
    })
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(true)
  })

  it('opens when the foreign dialog is removed instead of closed', async () => {
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)

    const { rerender } = render(<SheetHarness />)
    const dialog = sheetDialog()
    const showModal = vi.spyOn(dialog, 'showModal')

    rerender(<SheetHarness open />)
    expect(showModal).not.toHaveBeenCalled()
    expect(dialog.open).toBe(false)

    // A parent unmounting the reward dialog fires no 'close'; the deferred
    // sheet must still open once the blocker leaves the document.
    await act(async () => {
      foreign.remove()
    })
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(true)
  })

  it('abandons a pending deferral when open turns false again', () => {
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)

    const { rerender } = render(<SheetHarness open={false} />)
    const dialog = sheetDialog()
    const showModal = vi.spyOn(dialog, 'showModal')

    rerender(<SheetHarness open />)
    rerender(<SheetHarness open={false} />)
    act(() => {
      foreign.close()
    })
    expect(showModal).not.toHaveBeenCalled()
    expect(dialog.open).toBe(false)
  })

  describe('focus return (shell)', () => {
    it('returns focus to the board host after close while running', () => {
      const { rerender } = render(<SheetHarness open phase="running" />)
      rerender(<SheetHarness open={false} phase="running" />)
      expect(document.getElementById('game-board')).toHaveFocus()
    })

    it('returns focus to the board host after close while paused', () => {
      const { rerender } = render(<SheetHarness open phase="paused" />)
      rerender(<SheetHarness open={false} phase="paused" />)
      expect(document.getElementById('game-board')).toHaveFocus()
    })

    it('does not move focus at all when a slipped Escape reopens the sheet', () => {
      render(<SheetHarness open phase="running" />)
      const dialog = sheetDialog()
      const board = document.getElementById('game-board')
      if (!board) {
        throw new Error('board host missing')
      }
      const boardFocus = vi.spyOn(board, 'focus')
      // Native close lands while open is still true: GameSheet reopens and
      // refocuses the heading. The shell must not steal focus to the board
      // in between (capture-phase close ran before the reopen).
      act(() => {
        dialog.close()
      })
      expect(dialog.open).toBe(true)
      expect(boardFocus).not.toHaveBeenCalled()
      expect(board).not.toHaveFocus()
    })

    it('never moves focus to a tool button on active-play return', () => {
      const tools = (
        <>
          <button type="button">Help</button>
          <button type="button">Records</button>
        </>
      )
      const { rerender } = render(
        <SheetHarness open phase="running" tools={tools} />
      )
      rerender(<SheetHarness open={false} phase="running" tools={tools} />)
      expect(document.getElementById('game-board')).toHaveFocus()
      expect(screen.getByRole('button', { name: 'Help' })).not.toHaveFocus()
    })

    it("returns board focus synchronously on the prop-driven close, over Chromium's restore-inside-close (R26)", () => {
      // Chromium fires the native `close` event as a LATER task, after
      // close() itself restored focus to the opener (the Help tool the
      // sheet was opened from). Simulate that restore the only place an
      // engine puts it — a native-close listener re-focusing the opener —
      // and hold the sheet closed via the open prop: the confirmed-close
      // report must be SYNCHRONOUS, so the shell's host focus lands after
      // the restore and wins, before any keypress can hit the opener.
      const tools = (
        <>
          <button type="button">Help</button>
          <button type="button">Records</button>
        </>
      )
      const { rerender } = render(
        <SheetHarness phase="running" tools={tools} />
      )
      const helpBtn = screen.getByRole('button', { name: 'Help' })
      // The opener owns focus before the sheet opens (it was clicked).
      act(() => {
        helpBtn.focus()
      })
      rerender(<SheetHarness open phase="running" tools={tools} />)
      expect(sheetDialog().querySelector('.std-sheet-title')).toHaveFocus()
      const dialog = sheetDialog()
      const board = document.getElementById('game-board')
      if (!board) {
        throw new Error('board host missing')
      }
      const restoreOpener = () => {
        helpBtn.focus()
      }
      dialog.addEventListener('close', restoreOpener)
      rerender(<SheetHarness open={false} phase="running" tools={tools} />)
      dialog.removeEventListener('close', restoreOpener)
      // The restore ran inside close(); the synchronous confirmed-close
      // report then sent focus to the board host — the opener never keeps
      // it past the close.
      expect(board).toHaveFocus()
      expect(helpBtn).not.toHaveFocus()
      // Chromium's late native close arrives afterwards — the pending-close
      // count dedupes it, so the host keeps focus and no extra report fires.
      act(() => {
        dialog.dispatchEvent(new Event('close'))
      })
      expect(board).toHaveFocus()
    })

    it('does not move focus while a foreign dialog is open', () => {
      const foreign = document.createElement('dialog')
      foreign.tabIndex = -1
      foreign.setAttribute('open', '')
      document.body.append(foreign)
      foreign.focus()

      const { rerender } = render(<SheetHarness open phase="running" />)
      rerender(<SheetHarness open={false} phase="running" />)
      expect(foreign).toHaveFocus()
      expect(document.getElementById('game-board')).not.toHaveFocus()
    })

    it('does not move focus when the sheet closes while a reward is open', () => {
      // The sheet is open FIRST, then a reward dialog opens on top.
      const { rerender } = render(<SheetHarness open phase="running" />)
      expect(sheetDialog().open).toBe(true)

      const reward = document.createElement('dialog')
      reward.tabIndex = -1
      reward.setAttribute('open', '')
      document.body.append(reward)
      reward.focus()

      // The sheet closes while the reward is open — no focus move.
      rerender(<SheetHarness open={false} phase="running" />)
      expect(reward).toHaveFocus()
      expect(document.getElementById('game-board')).not.toHaveFocus()

      reward.remove()
    })

    it('returns focus to the board when a deferred sheet opened via a reward close closes again', () => {
      const foreign = document.createElement('dialog')
      foreign.setAttribute('open', '')
      document.body.append(foreign)

      const { rerender } = render(<SheetHarness phase="running" />)
      const dialog = sheetDialog()
      rerender(<SheetHarness open phase="running" />)
      expect(dialog.open).toBe(false) // deferred behind the reward

      // The reward's close event opens the deferred sheet WITHOUT a render,
      // so the shell never samples the open attribute in between.
      act(() => {
        foreign.close()
      })
      expect(dialog.open).toBe(true)

      // The player acts on the sheet (Start) → it closes; focus must still
      // return to the board host.
      rerender(<SheetHarness open={false} phase="running" />)
      expect(document.getElementById('game-board')).toHaveFocus()

      foreign.remove()
    })

    it('restores heading focus when a foreign dialog closes after a sheet swap removed the focused control', async () => {
      // F5: Help's Back focused → a reward opens on top → the run times
      // out and the sheet swaps to Results beneath the reward (Back is
      // removed) → the reward closes and native restoration cannot find
      // Back: the current sheet heading takes focus again.
      const { rerender } = render(
        <StandardGameShell
          gameId={GameID.SNAKE}
          title="Snake"
          phase="running"
          hud={[{ label: 'Score', value: 0 }]}
          board={<p>the board</p>}
        >
          <GameSheet open sheet="help" title="How to play">
            <button type="button" data-testid="help-back">
              Back
            </button>
          </GameSheet>
        </StandardGameShell>
      )
      const back = screen.getByTestId('help-back')
      back.focus()
      expect(back).toHaveFocus()

      const reward = document.createElement('dialog')
      reward.tabIndex = -1
      reward.setAttribute('open', '')
      document.body.append(reward)
      reward.focus()
      expect(reward).toHaveFocus()

      // Timeout beneath the reward: Results replaces Help; Back unmounts.
      rerender(
        <StandardGameShell
          gameId={GameID.SNAKE}
          title="Snake"
          phase="finished"
          hud={[{ label: 'Score', value: 10 }]}
          board={<p>the board</p>}
        >
          <GameSheet open sheet="results" title="Run complete">
            <button type="button" data-testid="results-play">
              Play again
            </button>
          </GameSheet>
        </StandardGameShell>
      )
      expect(screen.getByTestId('results-play')).toBeInTheDocument()

      act(() => {
        reward.close()
      })
      await waitFor(() => {
        expect(
          screen.getByRole('heading', { name: 'Run complete' })
        ).toHaveFocus()
      })
      reward.remove()
    })

    it('never steals focus from a replacement reward that opens within the close task', async () => {
      const { rerender } = render(
        <StandardGameShell
          gameId={GameID.SNAKE}
          title="Snake"
          phase="running"
          hud={[{ label: 'Score', value: 0 }]}
          board={<p>the board</p>}
        >
          <GameSheet open sheet="help" title="How to play">
            <button type="button" data-testid="help-back">
              Back
            </button>
          </GameSheet>
        </StandardGameShell>
      )
      screen.getByTestId('help-back').focus()

      const rewardA = document.createElement('dialog')
      rewardA.tabIndex = -1
      rewardA.setAttribute('open', '')
      document.body.append(rewardA)
      rewardA.focus()

      rerender(
        <StandardGameShell
          gameId={GameID.SNAKE}
          title="Snake"
          phase="finished"
          hud={[{ label: 'Score', value: 10 }]}
          board={<p>the board</p>}
        >
          <GameSheet open sheet="results" title="Run complete">
            <button type="button" data-testid="results-play">
              Play again
            </button>
          </GameSheet>
        </StandardGameShell>
      )

      // A queued reward opens within the same task as A's close — the
      // deferred check must see it on top and leave focus in reward B.
      const rewardB = document.createElement('dialog')
      rewardB.tabIndex = -1
      act(() => {
        rewardA.close()
        rewardB.setAttribute('open', '')
        document.body.append(rewardB)
        rewardB.focus()
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })
      expect(rewardB).toHaveFocus()
      expect(
        screen.getByRole('heading', { name: 'Run complete' })
      ).not.toHaveFocus()

      rewardA.remove()
      rewardB.remove()
    })

    it('does not restore heading focus while a replacement reward is already open at the close (F5)', () => {
      render(<SheetHarness open phase="running" />)
      const heading = sheetDialog().querySelector('.std-sheet-title')
      // Both rewards are on the top layer when the first closes: its
      // close must not steal focus from the second.
      const rewardA = document.createElement('dialog')
      rewardA.tabIndex = -1
      rewardA.setAttribute('open', '')
      document.body.append(rewardA)
      const rewardB = document.createElement('dialog')
      rewardB.tabIndex = -1
      rewardB.setAttribute('open', '')
      document.body.append(rewardB)
      rewardB.focus()
      expect(rewardB).toHaveFocus()

      act(() => {
        rewardA.close()
      })
      expect(rewardB).toHaveFocus()
      expect(heading).not.toHaveFocus()

      rewardA.remove()
      rewardB.remove()
    })

    it('focuses the first tool button for non-active-play closes', () => {
      const tools = (
        <>
          <button type="button">Help</button>
          <button type="button">Records</button>
        </>
      )
      const { rerender } = render(
        <SheetHarness open phase="idle" tools={tools} />
      )
      rerender(<SheetHarness open={false} phase="idle" tools={tools} />)
      expect(screen.getByRole('button', { name: 'Help' })).toHaveFocus()
    })

    it('skips a disabled first tool when returning focus', () => {
      const tools = (
        <>
          <button type="button" disabled>
            Pause
          </button>
          <button type="button">Help</button>
        </>
      )
      const { rerender } = render(
        <SheetHarness open phase="idle" tools={tools} />
      )
      rerender(<SheetHarness open={false} phase="idle" tools={tools} />)
      expect(screen.getByRole('button', { name: 'Help' })).toHaveFocus()
    })

    it('a reward closing with NO sheet open restores board focus when focus left the board (C4)', () => {
      render(<SheetHarness />)
      const reward = document.createElement('dialog')
      reward.tabIndex = -1
      reward.setAttribute('open', '')
      document.body.append(reward)
      reward.focus()

      // The reward closes; the browser restores focus nowhere useful and
      // no sheet is open — the board host takes focus again.
      act(() => {
        reward.close()
      })
      expect(document.getElementById('game-board')).toHaveFocus()

      reward.remove()
    })

    it('a reward closing with NO sheet open never steals focus from inside the board (C4)', () => {
      render(<SheetHarness />)
      const boardHost = document.getElementById('game-board')
      boardHost?.focus()
      const reward = document.createElement('dialog')
      reward.setAttribute('open', '')
      document.body.append(reward)
      reward.focus()

      act(() => {
        reward.close()
      })
      expect(boardHost).toHaveFocus()

      reward.remove()
    })

    it('a replacement reward opening in the close task prevents the board-focus restore (C4)', () => {
      render(<SheetHarness />)
      const rewardA = document.createElement('dialog')
      rewardA.tabIndex = -1
      rewardA.setAttribute('open', '')
      document.body.append(rewardA)
      rewardA.focus()

      const rewardB = document.createElement('dialog')
      rewardB.tabIndex = -1
      act(() => {
        rewardA.close()
        rewardB.setAttribute('open', '')
        document.body.append(rewardB)
        rewardB.focus()
      })

      // A reward still owns the top layer — the board never steals focus.
      expect(rewardB).toHaveFocus()
      expect(document.getElementById('game-board')).not.toHaveFocus()

      rewardA.remove()
      rewardB.remove()
    })

    it('a reward closing while a game sheet is open does NOT move focus to the board (C4: the sheet owns focus)', async () => {
      render(<SheetHarness open phase="running" />)
      const reward = document.createElement('dialog')
      reward.tabIndex = -1
      reward.setAttribute('open', '')
      document.body.append(reward)
      reward.focus()

      act(() => {
        reward.close()
      })
      // GameSheet's F5 restore owns this state: the sheet heading takes
      // focus, never the board underneath.
      await waitFor(() => {
        expect(sheetDialog().querySelector('.std-sheet-title')).toHaveFocus()
      })
      expect(document.getElementById('game-board')).not.toHaveFocus()

      reward.remove()
    })

    it('ignores a close event whose target is not a dialog (C4)', () => {
      render(<SheetHarness />)
      // No sheet open and focus outside the board: a non-dialog close
      // must not trigger the board-focus restore.
      act(() => {
        document.body.dispatchEvent(new Event('close', { bubbles: true }))
      })
      expect(document.getElementById('game-board')).not.toHaveFocus()
      expect(document.activeElement).toBe(document.body)
    })
  })

  it('re-checks for another foreign dialog before opening after one closes', () => {
    const first = document.createElement('dialog')
    first.setAttribute('open', '')
    document.body.append(first)

    const { rerender } = render(<SheetHarness />)
    const dialog = sheetDialog()
    const showModal = vi.spyOn(dialog, 'showModal')

    rerender(<SheetHarness open />)
    expect(dialog.open).toBe(false)

    // A replacement reward opened while the first was still up.
    const second = document.createElement('dialog')
    second.setAttribute('open', '')
    document.body.append(second)

    act(() => {
      first.close()
    })
    // The second reward owns the top layer — keep deferring.
    expect(showModal).not.toHaveBeenCalled()
    expect(dialog.open).toBe(false)

    act(() => {
      second.close()
    })
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(true)
  })

  it('stops listening for foreign closes when unmounted while deferred', () => {
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)

    const { rerender, unmount } = render(<SheetHarness />)
    const dialog = sheetDialog()
    const showModal = vi.spyOn(dialog, 'showModal')

    rerender(<SheetHarness open />)
    expect(dialog.open).toBe(false)

    unmount()
    act(() => {
      foreign.close()
    })
    expect(showModal).not.toHaveBeenCalled()
  })

  it('hands the content title to the dialog accessible name (Start/Results)', () => {
    // The island passes each sheet's title to GameSheet; the dialog's
    // accessible name must be exactly that node's text.
    const { rerender } = render(
      <StandardGameShell
        gameId={GameID.SNAKE}
        title="Snake"
        phase="idle"
        hud={[{ label: 'Score', value: 0 }]}
        board={<p>the board</p>}
      >
        <GameSheet open sheet="start" title="Snake">
          <StartSheet
            title="Snake"
            gameTitle="Snake"
            rules={['Steer with arrows', 'Eat to grow', 'Avoid your tail']}
            onStart={() => {}}
          />
        </GameSheet>
      </StandardGameShell>
    )
    expect(screen.getByRole('dialog', { name: 'Snake' })).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Snake', level: 2 })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument()

    rerender(
      <StandardGameShell
        gameId={GameID.SNAKE}
        title="Snake"
        phase="finished"
        hud={[{ label: 'Score', value: 190 }]}
        board={<p>the board</p>}
      >
        <GameSheet open sheet="results" title="Run complete">
          <ResultsSheet
            title="Run complete"
            outcome="Run complete"
            score={190}
            stats={[
              { label: 'Final length', value: 22 },
              { label: 'Food eaten', value: 19 },
              { label: 'Survived', value: '60 s' },
            ]}
            onPlayAgain={() => {}}
          />
        </GameSheet>
      </StandardGameShell>
    )
    expect(
      screen.getByRole('dialog', { name: 'Run complete' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Run complete', level: 2 })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Play again' })
    ).toBeInTheDocument()
    expect(document.getElementById('final-score')).not.toBeNull()
  })
})
