import { render, screen } from '@testing-library/react'
import { GameID } from '@cetus/shared/games'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Ref, RefObject } from 'react'
import {
  gameKicker,
  StandardGameShell,
  type ShellHudItem,
  type StandardGameShellProps,
} from './StandardGameShell'

// jsdom cannot evaluate the stylesheet: read it raw to pin the sizing rules.
// (node:url string input — the jsdom global URL instance breaks fs.)
const shellCss = readFileSync(
  fileURLToPath(import.meta.url).replace(
    /StandardGameShell\.test\.tsx$/,
    'standard-shell.css'
  ),
  'utf8'
)

function props(overrides: Partial<StandardGameShellProps> = {}) {
  return {
    gameId: GameID.SNAKE,
    title: 'Snake',
    phase: 'idle' as const,
    hud: [{ label: 'Score', value: 0 }] satisfies ShellHudItem[],
    board: <p>the board</p>,
    ...overrides,
  }
}

describe('gameKicker', () => {
  it('composes the padded catalog number and depth zone', () => {
    expect(gameKicker(GameID.SNAKE)).toBe('N°·13 · Mid-water')
  })

  it('falls back to the zone only when there is no catalog number', () => {
    expect(gameKicker(GameID.SNAKE, [])).toBe('Mid-water')
  })
})

describe('StandardGameShell', () => {
  it('renders the kicker, title, board host and optional slots', () => {
    render(
      <StandardGameShell
        {...props({
          hint: <span>arrows steer · p pause</span>,
          dock: <button type="button">Dock button</button>,
          tools: (
            <>
              <button type="button">Help</button>
              <button type="button">Records</button>
            </>
          ),
        })}
      />
    )
    expect(screen.getByText('N°·13 · Mid-water')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: 'Snake' })
    ).toBeInTheDocument()
    expect(screen.getByText('the board')).toBeInTheDocument()
    expect(screen.getByText('arrows steer · p pause')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Dock button' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Help' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Records' })).toBeInTheDocument()

    const host = document.getElementById('game-board')
    expect(host).not.toBeNull()
    expect(host).toHaveAttribute('tabindex', '-1')
  })

  it('renders only the first four HUD items', () => {
    const hud: ShellHudItem[] = Array.from({ length: 6 }, (_, i) => ({
      label: `L${i + 1}`,
      value: i + 1,
    }))
    render(<StandardGameShell {...props({ hud })} />)
    expect(screen.getByText('L1')).toBeInTheDocument()
    expect(screen.getByText('L4')).toBeInTheDocument()
    expect(screen.queryByText('L5')).not.toBeInTheDocument()
    expect(screen.queryByText('L6')).not.toBeInTheDocument()
  })

  it('clamps the timer bar and hides it without a fraction', () => {
    const { rerender } = render(
      <StandardGameShell {...props({ timerFraction: -0.5 })} />
    )
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '0'
    )
    rerender(<StandardGameShell {...props({ timerFraction: 1.5 })} />)
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
    rerender(<StandardGameShell {...props({ timerFraction: null })} />)
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    rerender(<StandardGameShell {...props({})} />)
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('caps the board host with boardMaxPx, defaulting to 560', () => {
    const { rerender } = render(
      <StandardGameShell {...props({ boardMaxPx: 500 })} />
    )
    const host = document.getElementById('game-board')
    expect(host?.style.getPropertyValue('--std-board-max')).toBe('500px')

    rerender(<StandardGameShell {...props()} />)
    expect(
      document
        .getElementById('game-board')
        ?.style.getPropertyValue('--std-board-max')
    ).toBe('560px')
  })

  it('caps the board with --std-board-max in BOTH sizing paths', () => {
    // The natural-size cap must hold without container units too — not
    // only behind @supports (width: 1cqw).
    const fallback = shellCss.match(/\.std-board-host\s*\{[^}]*\}/)?.[0]
    if (!fallback) {
      throw new Error('.std-board-host fallback rule missing')
    }
    expect(fallback).toContain('var(--std-board-max')
    // No height clamp in the fallback: the board stays square by WIDTH
    // (aspect-ratio follows) — a wide, short stage must never squash it
    // non-square; the layout grows and the page scrolls vertically.
    expect(fallback).not.toContain('max-height')
    expect(fallback).not.toMatch(/[^-\w]height\s*:/)
    const containerQuery = shellCss.match(
      /@supports\s*\([^)]*\)\s*\{[\s\S]*?\n\}/
    )?.[0]
    if (!containerQuery) {
      throw new Error('@supports board rule missing')
    }
    expect(containerQuery).toContain('var(--std-board-max')
    // Size containment only behind @supports: in the non-CQ fallback the
    // stage must grow with its square board (the page scrolls vertically),
    // not clamp it into overflowing neighboring rows.
    expect(containerQuery).toContain('container-type')
    expect(
      shellCss.replace(/@supports\s*\([^)]*\)\s*\{[\s\S]*?\n\}/g, '')
    ).not.toContain('container-type')
  })

  it('supports a custom board id and hands the host to boardHostRef', () => {
    const objectRef = { current: null } as RefObject<HTMLElement | null>
    const callbackRef = vi.fn()
    const { rerender } = render(
      <StandardGameShell
        {...props({
          boardId: 'snake-board',
          boardHostRef: objectRef,
        })}
      />
    )
    const host = document.getElementById('snake-board')
    expect(host).not.toBeNull()
    expect(host).toHaveAttribute('tabindex', '-1')
    expect(objectRef.current).toBe(host)

    rerender(
      <StandardGameShell
        {...props({
          boardId: 'snake-board',
          boardHostRef: callbackRef as unknown as Ref<HTMLElement>,
        })}
      />
    )
    expect(callbackRef).toHaveBeenCalledWith(host)
  })
})
