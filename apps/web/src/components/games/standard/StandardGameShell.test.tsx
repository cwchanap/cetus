import { act, render, screen } from '@testing-library/react'
import { GameID } from '@cetus/shared/games'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Ref, RefObject } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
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

/** Fake ResizeObserver collecting instances so tests can fire remeasures. */
const observerInstances: {
  fire(): void
  observed: Element[]
  disconnected: boolean
}[] = []
class FakeResizeObserver {
  callback: ResizeObserverCallback
  observed: Element[] = []
  disconnected = false
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    observerInstances.push(this)
  }
  observe(el: Element): void {
    this.observed.push(el)
  }
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true
  }
  fire(): void {
    this.callback([], this as unknown as ResizeObserver)
  }
}

/** Fake MutationObserver collecting instances so tests can fire remeasures. */
const mutationObserverInstances: {
  fire(): void
  disconnected: boolean
}[] = []
class FakeMutationObserver {
  callback: MutationCallback
  disconnected = false
  constructor(callback: MutationCallback) {
    this.callback = callback
    mutationObserverInstances.push(this)
  }
  observe(): void {}
  disconnect(): void {
    this.disconnected = true
  }
  fire(): void {
    this.callback([], this as unknown as MutationObserver)
  }
}

function clientRects(rect: DOMRect | null): DOMRectList {
  const rects = rect ? [rect] : []
  return Object.assign(rects, {
    item: (index: number) => rects[index] ?? null,
  }) as DOMRectList
}

/** jsdom has no layout; make elements visible-but-zero-height by default. */
function mockVisibleLayout() {
  const rect = new DOMRect(0, 0, 100, 0)
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue(
    clientRects(rect)
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect)
}

/** Give a jsdom row the layout signals a real rendered/hidden row has. */
function mockRowLayout(
  el: HTMLElement,
  { height, rendered }: { height: number; rendered: boolean }
) {
  const rect = new DOMRect(0, 0, 100, height)
  Object.defineProperty(el, 'offsetHeight', {
    value: height,
    configurable: true,
  })
  Object.defineProperty(el, 'getBoundingClientRect', {
    value: () => rect,
    configurable: true,
  })
  Object.defineProperty(el, 'getClientRects', {
    value: () => clientRects(rendered ? rect : null),
    configurable: true,
  })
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
  afterEach(() => {
    observerInstances.length = 0
    mutationObserverInstances.length = 0
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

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
    expect(document.querySelector('.std-shell')).toHaveAttribute(
      'data-game-phase',
      'idle'
    )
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
    expect(fallback).toContain('aspect-ratio: var(--std-board-aspect, 1)')
    // S4 fix: the --std-chrome viewport caps live ONLY in the non-CQ
    // @supports not block — the base rule must not leak them into
    // container-unit browsers (where the CQ sizing already fits the
    // board and a cap would shrink it below the usable floor).
    expect(fallback).not.toContain('--std-chrome')
    expect(fallback).not.toContain('max-height')
    expect(fallback).not.toContain('max-width')
    // …and the caps carry the usable floor: on a short viewport they
    // never drop below the ~288px usable board (100vh line + 100dvh
    // override) — the PAGE scrolls vertically around a usable board
    // instead of collapsing it; no overflow hiding.
    const nonCq = shellCss.match(
      /@supports\s*not\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/
    )?.[0]
    if (!nonCq) {
      throw new Error('@supports not (width: 1cqw) block missing')
    }
    // The height cap is unchanged; the width cap multiplies the same
    // height budget by the board aspect (width / height) so a portrait
    // board never overflows vertically.
    const normalizedNonCq = nonCq
      .replace(/\s+/g, ' ')
      .replace(/\(\s+/g, '(')
      .replace(/\s+\)/g, ')')
    for (const unit of ['vh', 'dvh']) {
      expect(normalizedNonCq).toContain(
        `max-height: max(288px, calc(100${unit} - 56px - var(--std-chrome, 0px)))`
      )
      expect(normalizedNonCq).toContain(
        `max-width: max(calc(288px * var(--std-board-aspect, 1)), calc((100${unit} - 56px - var(--std-chrome, 0px)) * var(--std-board-aspect, 1)))`
      )
    }
    // Exclusivity: strip ONLY the fallback block (same exact condition)
    // and check the REST of the stylesheet — comments are not CSS
    // references, so they are stripped too. No rule outside the block
    // may consult --std-chrome: a cap added in another rule would
    // re-bind the caps in container-unit browsers and regress the
    // required scope.
    const rest = shellCss
      .replace(/@supports\s*not\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    expect(rest).not.toContain('--std-chrome')
    expect(rest).not.toMatch(/max-(?:width|height)\s*:[^;]*--std-chrome/)
    // Match and strip ONLY the container-units block, not every @supports.
    const containerQuery = shellCss.match(
      /@supports\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/
    )?.[0]
    if (!containerQuery) {
      throw new Error('@supports (width: 1cqw) block missing')
    }
    expect(containerQuery).toContain('var(--std-board-max')
    // The CQ path is untouched by S4: it keeps its cqh-based sizing and
    // never consults the fallback's viewport clamps (--std-chrome and
    // dvh never appear there).
    expect(containerQuery).not.toContain('--std-chrome')
    expect(containerQuery).not.toContain('dvh')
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
    // The size-contained CQ stage ignores its children's intrinsic height:
    // its minimum must reserve the measured hint/dock rows too, or a short
    // touch viewport lets them consume the board's usable floor.
    expect(containerQuery).toContain(
      'min-height: calc(288px + var(--std-below, 0px))'
    )
    expect(containerQuery).toContain(
      'calc((100cqh - var(--std-below, 0px)) * var(--std-board-aspect, 1))'
    )
  })

  it('sizes the board with boardAspect, defaulting to a square', () => {
    const { rerender } = render(
      <StandardGameShell {...props({ boardAspect: 0.75 })} />
    )
    const host = document.getElementById('game-board')
    expect(host?.style.getPropertyValue('--std-board-aspect')).toBe('0.75')

    // Square pilots: no prop (default 1) and an explicit 1 both stay square.
    rerender(<StandardGameShell {...props()} />)
    expect(host?.style.getPropertyValue('--std-board-aspect')).toBe('1')
    rerender(<StandardGameShell {...props({ boardAspect: 1 })} />)
    expect(host?.style.getPropertyValue('--std-board-aspect')).toBe('1')
  })

  it('falls back to a square for non-finite or non-positive boardAspect', () => {
    const { rerender } = render(
      <StandardGameShell {...props({ boardAspect: 0 })} />
    )
    const host = document.getElementById('game-board')
    expect(host?.style.getPropertyValue('--std-board-aspect')).toBe('1')
    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      rerender(<StandardGameShell {...props({ boardAspect: invalid })} />)
      expect(host?.style.getPropertyValue('--std-board-aspect')).toBe('1')
    }
  })

  it('lets the board height follow content with boardFit="auto" (R7)', () => {
    // Default: no content-fit marker — the 7 aspect-ratio games are
    // untouched.
    const { rerender } = render(<StandardGameShell {...props()} />)
    expect(document.getElementById('game-board')).not.toHaveAttribute(
      'data-board-fit'
    )
    expect(document.querySelector('.std-stage')).not.toHaveAttribute(
      'data-board-fit'
    )

    rerender(<StandardGameShell {...props({ boardFit: 'auto' })} />)
    expect(document.getElementById('game-board')).toHaveAttribute(
      'data-board-fit',
      'auto'
    )
    expect(document.querySelector('.std-stage')).toHaveAttribute(
      'data-board-fit',
      'auto'
    )
    // Both sizing paths honor the marker: the square aspect is dropped
    // (height follows content), and the CQ width loses its cqh term (no
    // height-derived cap without an aspect).
    expect(shellCss).toContain(".std-board-host[data-board-fit='auto'] {")
    expect(shellCss).toContain('aspect-ratio: auto;')
    const containerQuery = shellCss.match(
      /@supports\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/
    )?.[0]
    expect(containerQuery).toContain("[data-board-fit='auto']")
    expect(containerQuery).toContain(
      'width: min(100cqw, var(--std-board-max, 560px));'
    )
    // The auto-fit CQ stage must keep cqw containment but drop BLOCK-size
    // containment and the zero basis — otherwise a content-taller board
    // centers upward into the HUD instead of growing the scrolling page.
    expect(containerQuery).toContain(
      ".std-stage[data-board-fit='auto'] {\n    flex: 1 0 auto;\n    container-type: inline-size;\n  }"
    )
    // The non-CQ fallback drops its 288px-floored height cap for the
    // marker too — otherwise enlarged-text content taller than the floor
    // stays clipped behind overflow:hidden there. jsdom cannot compute the
    // cascade, so this pins the rule itself (the DOM-level assertion is
    // the attribute check above). N1: the Ice Slide modifier shares the
    // same opt-out.
    const fallback = shellCss.match(
      /@supports\s+not\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/
    )
    expect(fallback).toBeTruthy()
    expect(fallback?.[0]).toContain('max-height: max(288px')
    expect(fallback?.[0]).toContain(
      ".std-board-host[data-board-fit='auto'],\n  .std-board-host[data-board-fit='ice-slide'] {\n    max-height: none;\n  }"
    )
  })

  it('scopes the remaining-height cap to Ice Slide only (N1)', () => {
    // The CQ-path auto block must be the bare content-fit contract: the
    // height follows content with NO cap — a cap there re-introduced
    // clipping on Potion Sorter Hard's wrapped tube rows. Blocks appear
    // twice (fallback + CQ @supports) — take the CQ occurrence (last).
    const cqBlock = (selector: string) => {
      const blocks = [
        ...shellCss.matchAll(
          new RegExp(
            `\\n  \\.std-board-host\\[data-board-fit='${selector}'\\] \\{[\\s\\S]*?\\n  \\}`,
            'g'
          )
        ),
      ]
      return blocks.at(-1)?.[0]
    }
    const autoBlock = cqBlock('auto')
    expect(autoBlock).toBeTruthy()
    expect(autoBlock).toContain(
      'width: min(100cqw, var(--std-board-max, 560px));'
    )
    expect(autoBlock).not.toContain('max-height')
    expect(autoBlock).not.toContain('display: flex')
    // The cap lives ONLY on the Ice Slide modifier.
    const iceSlideBlock = cqBlock('ice-slide')
    expect(iceSlideBlock).toBeTruthy()
    expect(iceSlideBlock).toContain(
      'width: min(100cqw, var(--std-board-max, 560px));'
    )
    expect(iceSlideBlock).toContain('display: flex')
    expect(iceSlideBlock).toContain('flex-direction: column')
    expect(iceSlideBlock).toContain(
      'max-height: calc(100cqh - var(--std-below, 0px));'
    )
    expect(iceSlideBlock).toContain(
      'min-height: var(--std-board-content-min, 0px);'
    )
  })

  it('lets the Ice Slide stage overflow downward when its minimum outgrows the cap', () => {
    render(<StandardGameShell {...props({ boardFit: 'ice-slide' })} />)
    expect(document.querySelector('.std-stage')).toHaveAttribute(
      'data-board-fit',
      'ice-slide'
    )
    const containerQuery = shellCss.match(
      /@supports\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/
    )?.[0]
    expect(containerQuery).toContain(
      ".std-stage[data-board-fit='ice-slide'] {\n    justify-content: safe center;"
    )
  })

  it('publishes the Ice Slide laid-out content minimum including the host border', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(
      function (this: HTMLElement) {
        return this.tagName === 'P' ? 480 : 676
      }
    )
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(298)

    render(<StandardGameShell {...props({ boardFit: 'ice-slide' })} />)

    expect(
      document
        .getElementById('game-board')
        ?.style.getPropertyValue('--std-board-content-min')
    ).toBe('482px')
  })

  it('remeasures observed Ice Slide content and removes the floor on cleanup', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    vi.stubGlobal('MutationObserver', FakeMutationObserver)
    let rootScroll = 480
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(
      function (this: HTMLElement) {
        return this.id === 'fit-root' ? rootScroll : 676
      }
    )
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(298)

    const { unmount } = render(
      <StandardGameShell
        {...props({
          boardFit: 'ice-slide',
          board: (
            <div id="fit-root">
              <span />
              <span />
            </div>
          ),
        })}
      />
    )
    const host = document.getElementById('game-board') as HTMLElement
    expect(host.style.getPropertyValue('--std-board-content-min')).toBe('482px')
    expect(observerInstances).toHaveLength(2)
    const fitObserver = observerInstances[1]
    expect(fitObserver.observed).toHaveLength(3)
    expect(mutationObserverInstances).toHaveLength(1)

    act(() => {
      mutationObserverInstances[0].fire()
    })
    expect(host.style.getPropertyValue('--std-board-content-min')).toBe('482px')

    rootScroll = 500
    act(() => {
      fitObserver.fire()
    })
    expect(host.style.getPropertyValue('--std-board-content-min')).toBe('502px')

    unmount()
    expect(fitObserver.disconnected).toBe(true)
    expect(mutationObserverInstances[0].disconnected).toBe(true)
    expect(host.style.getPropertyValue('--std-board-content-min')).toBe('')
  })

  it('applies the portrait width cap in the container-unit path', () => {
    const containerQuery = shellCss.match(
      /@supports\s*\(width:\s*1cqw\)\s*\{[\s\S]*?\n\}/
    )?.[0]
    if (!containerQuery) {
      throw new Error('@supports (width: 1cqw) block missing')
    }
    // Subtract --std-below from 100cqh BEFORE multiplying by the aspect.
    expect(containerQuery).toContain(
      'calc((100cqh - var(--std-below, 0px)) * var(--std-board-aspect, 1))'
    )
    expect(containerQuery).toContain('100cqw')
    expect(containerQuery).toContain('var(--std-board-max')
  })

  it('renders the desktop hint last when hintLast is set', () => {
    mockVisibleLayout()
    render(
      <StandardGameShell
        {...props({
          hint: <span>hint text</span>,
          dock: <button type="button">Dock button</button>,
          hintLast: true,
        })}
      />
    )
    const host = document.getElementById('game-board')
    const hint = document.querySelector('.std-hint')
    const dock = document.querySelector('.std-dock')
    expect(hint?.previousElementSibling).toBe(dock)
    expect(dock?.previousElementSibling).toBe(host)
  })

  it('keeps the pilot hint-before-dock order by default', () => {
    mockVisibleLayout()
    render(
      <StandardGameShell
        {...props({
          hint: <span>hint text</span>,
          dock: <button type="button">Dock button</button>,
        })}
      />
    )
    const hint = document.querySelector('.std-hint')
    const dock = document.querySelector('.std-dock')
    expect(dock?.previousElementSibling).toBe(hint)
  })

  it('keeps the board host from flex-shrinking out of square', () => {
    const fallback = shellCss.match(/\.std-board-host\s*\{[^}]*\}/)?.[0]
    if (!fallback) {
      throw new Error('.std-board-host fallback rule missing')
    }
    expect(fallback).toContain('flex-shrink: 0')
  })

  it('keeps the pinned Start eyebrow row from compressing in the sheet column', () => {
    const eyebrow = shellCss.match(
      /\.std-sheet > \.std-sheet-top\s*\{[^}]*\}/
    )?.[0]
    if (!eyebrow) {
      throw new Error('Start eyebrow rule missing')
    }
    expect(eyebrow).toContain('flex-shrink: 0')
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
    expect(containerQuery).toContain(
      'calc((100cqh - var(--std-below, 0px)) * var(--std-board-aspect, 1))'
    )
    // V1: the dock centers its content — the D-pad is not left-aligned.
    const dock = shellCss.match(/\.std-dock\s*\{[^}]*\}/)?.[0]
    if (!dock) {
      throw new Error('.std-dock rule missing')
    }
    expect(dock).toContain('justify-content: center')
    // The wide opt-in keeps five-button docks at board width on desktop
    // while narrow viewports still resolve to 100%.
    expect(shellCss).toMatch(
      /\.std-dock\.std-dock-wide\s*\{[^}]*width:\s*min\(100%, 560px\)/
    )
  })

  it('publishes the measured reserve in the synchronous layout commit', () => {
    mockVisibleLayout()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => {
      flushSync(() => {
        root.render(
          <StandardGameShell
            {...props({
              hint: <span>hint text</span>,
              dock: <button type="button">Dock button</button>,
            })}
          />
        )
      })
    })
    const styleAtCommit = container
      .querySelector('.std-stage')
      ?.getAttribute('style')
    root.unmount()
    container.remove()

    // Passive effects still expose the initial 0px reserve at this point;
    // the layout measurement must already reserve the two visible rows'
    // 14px gaps before the first paint.
    expect(styleAtCommit).toContain('--std-below: 28px')
  })

  it('renders hint and dock inside the stage column, board first (V2/V7)', () => {
    mockVisibleLayout()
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
    // The measured reserve rides on the stage: the mocked rows are visible
    // but zero-height, so only the two 14px gaps remain.
    expect(stage?.getAttribute('style')).toContain('--std-below: 28px')
  })

  it('renders no hint/dock wrapper for null/false conditional slots', () => {
    render(<StandardGameShell {...props({ hint: null, dock: false })} />)
    // An empty wrapper would still be a flex row in the stage column,
    // adding a phantom 14px gap to the measured board budget.
    expect(document.querySelector('.std-hint')).toBeNull()
    expect(document.querySelector('.std-dock')).toBeNull()
  })

  it('applies dockClassName to the dock wrapper (touch-only dock)', () => {
    render(
      <StandardGameShell
        {...props({
          dock: <button type="button">Dock button</button>,
          dockClassName: 'std-dock-touch-only',
        })}
      />
    )
    expect(
      document.querySelector('.std-dock.std-dock-touch-only')
    ).not.toBeNull()
    // The modifier hides the WRAPPER row on fine pointers (no flex item,
    // no phantom gap/reserve) and restores it on coarse/hover-none.
    expect(shellCss).toContain('.std-dock.std-dock-touch-only')
    expect(shellCss).toMatch(
      /@media \(pointer: coarse\), \(hover: none\) \{\s*\.std-dock\.std-dock-touch-only \{\s*display: flex/
    )
  })

  it('measures the non-board chrome into --std-chrome when container units are unsupported (S4)', () => {
    mockVisibleLayout()
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const supportsSpy = vi.spyOn(CSS, 'supports').mockReturnValue(false)
    render(
      <StandardGameShell
        {...props({
          hint: <span>hint text</span>,
          dock: <button type="button">Dock button</button>,
        })}
      />
    )
    const stage = document.querySelector('.std-stage')
    // The mount-time measure sees visible zero-height rows: only the
    // stage's own 28px padding plus one 14px gap per row below the board.
    expect(stage?.getAttribute('style')).toContain('--std-chrome: 56px')

    const trow = document.querySelector('.std-trow') as HTMLElement
    const hud = document.querySelector('.std-hud') as HTMLElement
    const hint = document.querySelector('.std-hint') as HTMLElement
    const dock = document.querySelector('.std-dock') as HTMLElement
    for (const [el, height] of [
      [trow, 100],
      [hud, 80],
      [hint, 12],
      [dock, 20],
    ] as const) {
      mockRowLayout(el, { height, rendered: true })
    }
    // 28 stage padding + 100 title row + 80 HUD + (12 hint + 14 gap) +
    // (20 dock + 14 gap) = 268 — the fallback board cap subtracts ALL of
    // it (calc(100dvh - 56px - var(--std-chrome))).
    act(() => {
      for (const observer of observerInstances) {
        observer.fire()
      }
    })
    expect(stage?.getAttribute('style')).toContain('--std-chrome: 268px')
    supportsSpy.mockRestore()
  })

  it('skips unrendered rows in both chrome measurements', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const supportsSpy = vi.spyOn(CSS, 'supports').mockReturnValue(false)
    render(
      <StandardGameShell
        {...props({
          hint: <span>hint text</span>,
          dock: <button type="button">Dock button</button>,
        })}
      />
    )
    const trow = document.querySelector('.std-trow') as HTMLElement
    const hud = document.querySelector('.std-hud') as HTMLElement
    const hint = document.querySelector('.std-hint') as HTMLElement
    const dock = document.querySelector('.std-dock') as HTMLElement
    mockRowLayout(trow, { height: 100, rendered: true })
    mockRowLayout(hud, { height: 80, rendered: true })
    // The phone media query hides the hint with display:none: no layout
    // box means its 14px column gap must disappear too.
    mockRowLayout(hint, { height: 0, rendered: false })
    mockRowLayout(dock, { height: 20, rendered: true })

    act(() => {
      for (const observer of observerInstances) {
        observer.fire()
      }
    })
    const style = document.querySelector('.std-stage')?.getAttribute('style')
    // Below the board: only the visible dock row (20 + one 14px gap).
    expect(style).toContain('--std-below: 34px')
    // Fallback chrome: 28 stage padding + 100 title + 80 HUD + the same
    // visible dock row — never the hidden hint's gap.
    expect(style).toContain('--std-chrome: 242px')
    supportsSpy.mockRestore()
  })

  it('measures fractional row heights instead of integer offsetHeight', () => {
    mockVisibleLayout()
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const supportsSpy = vi.spyOn(CSS, 'supports').mockReturnValue(false)
    render(
      <StandardGameShell
        {...props({
          hint: <span>hint text</span>,
          dock: <button type="button">Dock button</button>,
        })}
      />
    )
    const rows: Array<[string, number]> = [
      ['.std-trow', 100.5],
      ['.std-hud', 80.25],
      ['.std-hint', 12.5],
      ['.std-dock', 20.75],
    ]
    for (const [selector, height] of rows) {
      const el = document.querySelector(selector) as HTMLElement
      mockRowLayout(el, { height, rendered: true })
      // offsetHeight is integral even when layout height is fractional;
      // keep the old signal visibly different from the exact rect.
      Object.defineProperty(el, 'offsetHeight', {
        value: Math.floor(height),
        configurable: true,
      })
    }

    act(() => {
      for (const observer of observerInstances) {
        observer.fire()
      }
    })
    const style = document.querySelector('.std-stage')?.getAttribute('style')
    // (12.5 + 14) + (20.75 + 14) = 61.25.
    expect(style).toContain('--std-below: 61.25px')
    // 28 + 100.5 + 80.25 + 26.5 + 34.75 = 270 exactly.
    expect(style).toContain('--std-chrome: 270px')
    supportsSpy.mockRestore()
  })

  it('never measures --std-chrome when container units are supported (the CQ path stays as is)', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const supportsSpy = vi.spyOn(CSS, 'supports').mockReturnValue(true)
    render(<StandardGameShell {...props({ hint: <span>hint text</span> })} />)
    const stage = document.querySelector('.std-stage')
    // Only the V2/V7 below-reserve observer exists (it is CQ-agnostic);
    // firing it must never touch the chrome reserve.
    expect(observerInstances).toHaveLength(1)
    const hud = document.querySelector('.std-hud') as HTMLElement
    mockRowLayout(hud, { height: 90, rendered: true })
    act(() => {
      for (const observer of observerInstances) {
        observer.fire()
      }
    })
    // The CQ path sizes the board from the container units alone: the
    // fallback variable stays at its 0px default.
    expect(stage?.getAttribute('style')).toContain('--std-chrome: 0px')
    supportsSpy.mockRestore()
  })

  it('quiets secondary sheet actions while keeping the shared primary Button (V4/R42)', () => {
    // The shell's own class restrains every NON-primary action: primary
    // buttons are exactly the shared Button's .hover-glow-cyan carriers.
    const rule = shellCss.match(
      /dialog\[data-game-sheet\] \.std-actions button:not\(\.hover-glow-cyan\)[^}]*\}/
    )?.[0]
    if (!rule) {
      throw new Error('secondary-action quiet rule missing')
    }
    expect(rule).toContain('border-color: var(--cetus-hairline)')
    expect(rule).toContain('color: var(--cetus-ink-muted)')
    expect(rule).toContain('box-shadow: none')
    // The anchor actions (All games, sign-in prompt) are covered too.
    expect(shellCss).toContain(
      'dialog[data-game-sheet] .std-actions a:not(.hover-glow-cyan)'
    )
    // Hover styling must not reach a disabled secondary button action.
    expect(shellCss).toContain(
      'button:not(.hover-glow-cyan):not(:disabled):hover'
    )
  })

  it('restores an accent focus ring on quiet sheet actions', () => {
    // The quiet rule wins over Tailwind's layered ring utilities because
    // it is unlayered; keyboard focus needs its own more specific rule.
    const rule = shellCss.match(
      /dialog\[data-game-sheet\] \.std-actions button:not\(\.hover-glow-cyan\):focus-visible[\s\S]*?\{[^}]*\}/
    )?.[0]
    if (!rule) {
      throw new Error('quiet-action focus-visible rule missing')
    }
    expect(rule).toContain('box-shadow:')
    expect(rule).toContain('var(--cetus-accent)')
    expect(shellCss).toContain(
      'dialog[data-game-sheet] .std-actions a:not(.hover-glow-cyan):focus-visible'
    )
  })

  it('themes the board-host focus ring instead of the browser default (V5)', () => {
    const rule = shellCss.match(/\.std-board-host:focus[^{]*\{[^}]*\}/)?.[0]
    if (!rule) {
      throw new Error('board-host focus rule missing')
    }
    expect(rule).toContain('outline')
    expect(rule).toContain('var(--cetus-accent)')
    // The browser's default outline is replaced, not just re-colored.
    expect(rule).not.toContain('auto')
  })

  it('adds the phone grab handle and rounds the sheet bottom corners (V6)', () => {
    // V6 is phone-only: the rounded bottom corners and the grab marker
    // live in the max-width media block.
    const phoneBlock = shellCss.match(
      /@media \(max-width: 640px\) \{[\s\S]*\n\}\s*$/
    )?.[0]
    if (!phoneBlock) {
      throw new Error('phone media block missing')
    }
    expect(phoneBlock).toContain('border-radius: 20px 20px 28px 28px')
    expect(phoneBlock).toContain('.std-sheet::before')
    const grab = phoneBlock.match(/\.std-sheet::before\s*\{[^}]*\}/)?.[0]
    if (!grab) {
      throw new Error('grab handle rule missing')
    }
    expect(grab).toContain('content:')
    expect(grab).toContain('align-self: center')
    // P5: the marker is inset from the sheet's top border (mockup .grab
    // inside the 14px top padding), not glued to it.
    expect(grab).toContain('margin-top: 14px')
  })

  it('help summaries read Inter 15px sentence case with a +/– indicator (P2)', () => {
    // Mockup D: Inter (sans) 15px sentence case, native marker hidden, a
    // right-aligned mono + that flips to an accent en dash when open.
    const summary = shellCss.match(/\.std-help summary\s*\{[^}]*\}/)?.[0]
    if (!summary) {
      throw new Error('.std-help summary rule missing')
    }
    expect(summary).toContain('font: 500 15px/1.4 var(--font-sans)')
    expect(summary).not.toContain('text-transform')
    expect(summary).toContain('justify-content: space-between')
    expect(
      shellCss.match(
        /\.std-help summary::-webkit-details-marker\s*\{[^}]*\}/
      )?.[0]
    ).toContain('display: none')
    const plus = shellCss.match(/\.std-help summary::after\s*\{[^}]*\}/)?.[0]
    if (!plus) {
      throw new Error('.std-help summary::after rule missing')
    }
    expect(plus).toContain("content: '+'")
    const open = shellCss.match(
      /\.std-help details\[open\] summary::after\s*\{[^}]*\}/
    )?.[0]
    if (!open) {
      throw new Error('.std-help details[open] summary::after rule missing')
    }
    expect(open).toContain("content: '–'")
    expect(open).toContain('var(--cetus-accent)')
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
