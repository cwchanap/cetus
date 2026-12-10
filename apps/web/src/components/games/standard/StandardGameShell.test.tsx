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
    // Match and strip ONLY the container-units block, not every @supports.
    const containerQuery = shellCss.match(
      /@supports\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/
    )?.[0]
    if (!containerQuery) {
      throw new Error('@supports (width: 1cqw) block missing')
    }
    expect(containerQuery).toContain('var(--std-board-max')
    // Size containment only behind @supports: in the non-CQ fallback the
    // stage must grow with its square board (the page scrolls vertically),
    // not clamp it into overflowing neighboring rows.
    expect(containerQuery).toContain('container-type')
    expect(
      shellCss.replace(/@supports\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/g, '')
    ).not.toContain('container-type')

    // Stage flex basis: the FALLBACK stage sizes from its square board
    // (content-based basis + usable floor) — a zero basis could size it
    // from the floor and the free space instead, letting a wide, short
    // viewport push the board into the hint/dock. The container-unit stage
    // keeps the zero basis (size containment + two-axis fit need no
    // intrinsic content size).
    const fallbackStage = shellCss.match(/\.std-stage\s*\{[^}]*\}/)?.[0]
    if (!fallbackStage) {
      throw new Error('.std-stage fallback rule missing')
    }
    expect(fallbackStage).toContain('flex: 1 0 auto')
    expect(fallbackStage).not.toContain('1 1 0')
    expect(fallbackStage).toContain('min-height: 288px')
    expect(containerQuery).toContain('flex: 1 1 0')
  })

  it('composes the stage as a centered column with the measured reserve (V2/V7)', () => {
    const stage = shellCss.match(/\.std-stage\s*\{[^}]*\}/)?.[0]
    if (!stage) {
      throw new Error('.std-stage fallback rule missing')
    }
    // The group (board → hint → dock) is ONE centered column, 14px apart.
    expect(stage).toContain('flex-direction: column')
    expect(stage).toContain('align-items: center')
    expect(stage).toContain('justify-content: center')
    expect(stage).toContain('gap: 14px')
    // The container-units board budget subtracts the measured hint/dock
    // rows (--std-below) — the column can never overflow the stage.
    const containerQuery = shellCss.match(
      /@supports\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/
    )?.[0]
    if (!containerQuery) {
      throw new Error('@supports (width: 1cqw) block missing')
    }
    expect(containerQuery).toContain('calc(100cqh - var(--std-below, 0px))')
    // V1: the dock centers its content — the D-pad is not left-aligned.
    const dock = shellCss.match(/\.std-dock\s*\{[^}]*\}/)?.[0]
    if (!dock) {
      throw new Error('.std-dock rule missing')
    }
    expect(dock).toContain('justify-content: center')
  })

  it('renders hint and dock inside the stage column, board first (V2/V7)', () => {
    render(
      <StandardGameShell
        {...props({
          hint: <span>hint text</span>,
          dock: <button type="button">Dock button</button>,
        })}
      />
    )
    const stage = document.querySelector('.std-stage')
    const host = document.getElementById('game-board')
    const hint = document.querySelector('.std-hint')
    const dock = document.querySelector('.std-dock')
    expect(stage).not.toBeNull()
    expect(host).not.toBeNull()
    expect(hint).not.toBeNull()
    expect(dock).not.toBeNull()
    expect(stage?.contains(host)).toBe(true)
    expect(stage?.contains(hint)).toBe(true)
    expect(stage?.contains(dock)).toBe(true)
    expect(hint?.previousElementSibling).toBe(host)
    expect(dock?.previousElementSibling).toBe(hint)
    // The measured reserve rides on the stage: jsdom has no layout, so
    // the rows measure 0 and only the two 14px gaps remain.
    expect(stage?.getAttribute('style')).toContain('--std-below: 28px')
  })

  it('lets a long unbroken leaderboard name shrink and wrap (F8)', () => {
    // The name cell is a flex item in .std-rows > div: without min-width:0
    // it cannot shrink and pushes the score off-screen; without
    // overflow-wrap:anywhere it cannot wrap either.
    const nameCell = shellCss.match(/\.std-rows dt\s*\{[^}]*\}/)?.[0]
    if (!nameCell) {
      throw new Error('.std-rows dt rule missing')
    }
    expect(nameCell).toContain('min-width: 0')
    expect(nameCell).toContain('overflow-wrap: anywhere')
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

  it('runs a cleanup returned by a callback boardHostRef on unmount', () => {
    const cleanup = vi.fn()
    const callbackRef = vi.fn(() => cleanup)
    const { unmount } = render(
      <StandardGameShell
        {...props({
          boardHostRef: callbackRef as unknown as Ref<HTMLElement>,
        })}
      />
    )
    expect(callbackRef).toHaveBeenCalledWith(
      document.getElementById('game-board')
    )
    expect(cleanup).not.toHaveBeenCalled()
    unmount()
    expect(cleanup).toHaveBeenCalledTimes(1)
  })
})
