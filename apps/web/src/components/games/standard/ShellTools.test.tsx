import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { ShellTools } from './ShellTools'

const TOOLS = [
  { action: 'onHelp', name: 'How to play' },
  { action: 'onRecords', name: 'Records' },
  { action: 'onPause', name: 'Pause' },
  { action: 'onEndGame', name: 'End run' },
  { action: 'onRestart', name: 'Restart' },
] as const

function renderTools() {
  const onHelp = vi.fn()
  const onRecords = vi.fn()
  const onPause = vi.fn()
  const onEndGame = vi.fn()
  const onRestart = vi.fn()
  render(
    <ShellTools
      onHelp={onHelp}
      onRecords={onRecords}
      running
      pausable
      onPause={onPause}
      onEndGame={onEndGame}
      onRestart={onRestart}
    />
  )
  return {
    onHelp: {
      spy: onHelp,
      button: screen.getByRole('button', {
        name: 'How to play',
      }) as HTMLButtonElement,
    },
    onRecords: {
      spy: onRecords,
      button: screen.getByRole('button', {
        name: 'Records',
      }) as HTMLButtonElement,
    },
    onPause: {
      spy: onPause,
      button: screen.getByRole('button', {
        name: 'Pause',
      }) as HTMLButtonElement,
    },
    onEndGame: {
      spy: onEndGame,
      button: screen.getByRole('button', {
        name: 'End run',
      }) as HTMLButtonElement,
    },
    onRestart: {
      spy: onRestart,
      button: screen.getByRole('button', {
        name: 'Restart',
      }) as HTMLButtonElement,
    },
  }
}

/** Dispatch a real cancelable key event so defaultPrevented is observable. */
const dispatchKey = (
  button: HTMLButtonElement,
  type: 'keydown' | 'keyup',
  key: string,
  init: KeyboardEventInit = {}
) => {
  const event = new KeyboardEvent(type, {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  button.dispatchEvent(event)
  return event
}

describe('ShellTools', () => {
  it('marks every icon button as game-key passthrough so a focused tool never swallows game keys', () => {
    renderTools()
    for (const { name } of TOOLS) {
      expect(screen.getByRole('button', { name })).toHaveAttribute(
        'data-game-key-passthrough',
        ''
      )
    }
  })

  // Ruling R25: every tool owns its Enter/Space activation exactly like
  // DirectionPad — the action fires ONCE from keydown (repeats ignored),
  // keyup stays prevented (Firefox synthesizes a Space click on keyup), so
  // no synthetic click can double-fire; pointer clicks keep using onClick.
  for (const { action, name } of TOOLS) {
    it(`${name}: owns Enter and Space — fires once on keydown, ignores repeats, prevents keyup, still clicks`, () => {
      const { spy, button } = renderTools()[action]
      let calls = 0
      for (const key of [' ', 'Enter'] as const) {
        // Non-repeat keydown fires the action exactly once and is prevented.
        const down = dispatchKey(button, 'keydown', key)
        expect(down.defaultPrevented).toBe(true)
        calls += 1
        expect(spy).toHaveBeenCalledTimes(calls)

        // A held repeat must be prevented and must not re-fire the action.
        const repeat = dispatchKey(button, 'keydown', key, { repeat: true })
        expect(repeat.defaultPrevented).toBe(true)
        expect(spy).toHaveBeenCalledTimes(calls)

        // The keyup default is cancelled (Firefox keyup-click) and the
        // action gained nothing across keydown+keyup.
        const up = dispatchKey(button, 'keyup', key)
        expect(up.defaultPrevented).toBe(true)
        expect(spy).toHaveBeenCalledTimes(calls)
      }

      // Non-activation keys are untouched.
      fireEvent.keyDown(button, { key: 'ArrowLeft' })
      expect(spy).toHaveBeenCalledTimes(calls)

      // Pointer clicks keep working.
      fireEvent.click(button)
      expect(spy).toHaveBeenCalledTimes(calls + 1)
    })
  }

  it('foreign keys on a focused tool are no-ops: no action, keyup stays unprevented', () => {
    const tools = renderTools()
    for (const { action } of TOOLS) {
      const { spy, button } = tools[action]
      // A key outside Enter/Space must fall through both handlers untouched
      // (no activation, and the keyup must not swallow Firefox's click).
      const down = dispatchKey(button, 'keydown', 'a')
      const up = dispatchKey(button, 'keyup', 'a')
      expect(spy).not.toHaveBeenCalled()
      expect(down.defaultPrevented).toBe(false)
      expect(up.defaultPrevented).toBe(false)
      spy.mockClear()
    }
  })

  it('renders the Restart tool only while a run is live AND a restart handler is given (I1)', () => {
    const onRestart = vi.fn()
    // Not running + handler → absent; running + no handler → absent.
    const { unmount } = render(
      <ShellTools
        onHelp={vi.fn()}
        onRecords={vi.fn()}
        running={false}
        pausable={false}
        onRestart={onRestart}
      />
    )
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()
    unmount()
    render(
      <ShellTools
        onHelp={vi.fn()}
        onRecords={vi.fn()}
        running
        pausable={false}
      />
    )
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()
    unmount()
    // Running + handler → present, and clicking restarts.
    render(
      <ShellTools
        onHelp={vi.fn()}
        onRecords={vi.fn()}
        running
        pausable={false}
        onRestart={onRestart}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    expect(onRestart).toHaveBeenCalledTimes(1)
  })

  // R25 regression proof (Gravity Flip stand-in): a document-level game
  // handler that preventDefaults Space — registered before the tools
  // render, like a game initializer's listener — must not win the
  // activation from a focused tool. The tool's keydown handler fires the
  // action exactly once; with the keydown handler removed the prevented
  // default means NO action ever happens.
  it('activates exactly once even when a document handler preventDefaults Space (Gravity Flip stand-in)', () => {
    const standIn = (event: Event) => {
      if ((event as KeyboardEvent).key === ' ') {
        event.preventDefault()
      }
    }
    document.addEventListener('keydown', standIn)
    try {
      const tools = renderTools()
      for (const { action } of TOOLS) {
        const { spy, button } = tools[action]
        const down = dispatchKey(button, 'keydown', ' ')
        expect(down.defaultPrevented).toBe(true)
        expect(spy).toHaveBeenCalledTimes(1)
        const up = dispatchKey(button, 'keyup', ' ')
        expect(up.defaultPrevented).toBe(true)
        expect(spy).toHaveBeenCalledTimes(1)
      }
    } finally {
      document.removeEventListener('keydown', standIn)
    }
  })
})
