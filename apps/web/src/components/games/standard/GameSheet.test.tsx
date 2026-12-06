import { act, fireEvent, render, screen } from '@testing-library/react'
import { GameID } from '@cetus/shared/games'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { installDialogStubs } from '@/test/dialog-stubs'
import { GameSheet } from './GameSheet'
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
    const heading = dialog.querySelector<HTMLElement>('.std-sheet-title')!
    const content = dialog.querySelector<HTMLElement>('.std-sheet-content')!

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

  it('reports onClosed when the dialog closes', () => {
    const onClosed = vi.fn()
    const { rerender } = render(<SheetHarness open onClosed={onClosed} />)
    act(() => {
      sheetDialog().close()
    })
    expect(onClosed).toHaveBeenCalledTimes(1)
    // The dialog is already closed, so syncing open={false} is a no-op and
    // must not report a second close.
    rerender(<SheetHarness open={false} onClosed={onClosed} />)
    expect(onClosed).toHaveBeenCalledTimes(1)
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
  })
})
