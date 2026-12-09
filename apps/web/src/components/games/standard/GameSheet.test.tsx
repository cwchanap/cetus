import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GameID } from '@cetus/shared/games'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { installDialogStubs } from '@/test/dialog-stubs'
import { GameSheet } from './GameSheet'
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

  it('an open foreign dialog wins over the re-entry: no re-show, close reported', () => {
    const onClosed = vi.fn()
    render(<SheetHarness open onClosed={onClosed} />)
    // The sheet is shown; then a reward dialog opens above it before the
    // browser closes the sheet dialog (the race the guard protects).
    const foreign = document.createElement('dialog')
    foreign.setAttribute('open', '')
    document.body.append(foreign)
    act(() => {
      sheetDialog().close()
    })
    // No re-show while the reward owns the top layer; the close is
    // reported so the shell's sheet state stays consistent.
    expect(sheetDialog().open).toBe(false)
    expect(onClosed).toHaveBeenCalledTimes(1)

    foreign.remove()
  })

  it('reopens when the dialog closes natively while still open (slipped Escape)', () => {
    const onClosed = vi.fn()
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
  })

  it('marks mandatory sheets closedby="none" and leaves others unset', () => {
    const { rerender } = render(<SheetHarness open mandatory />)
    expect(sheetDialog()).toHaveAttribute('closedby', 'none')
    rerender(<SheetHarness open mandatory={false} />)
    expect(sheetDialog()).not.toHaveAttribute('closedby')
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
