import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DirectionPad, type DirectionPadProps } from './DirectionPad'

// jsdom lacks the pointer-capture Element APIs; install stateful stubs (in
// place of the plain no-ops existing D-pad tests use) so capture state
// tracks set/release and the suite can verify releasePointerCapture.
const capturedPointers = new Map<Element, Set<number>>()

beforeAll(() => {
  if (typeof Element.prototype.setPointerCapture !== 'function') {
    Element.prototype.setPointerCapture = function (this: Element, id: number) {
      let set = capturedPointers.get(this)
      if (!set) {
        set = new Set()
        capturedPointers.set(this, set)
      }
      set.add(id)
    }
    Element.prototype.hasPointerCapture = function (this: Element, id: number) {
      return capturedPointers.get(this)?.has(id) ?? false
    }
    Element.prototype.releasePointerCapture = function (
      this: Element,
      id: number
    ) {
      capturedPointers.get(this)?.delete(id)
    }
  }
})

beforeEach(() => {
  capturedPointers.clear()
})

type Dir = 'n' | 's' | 'w' | 'e'

const LAYOUT: DirectionPadProps<Dir>['layout'] = {
  up: 'n',
  down: 's',
  left: 'w',
  right: 'e',
}

function props(overrides: Partial<DirectionPadProps<Dir>> = {}) {
  return {
    onPress: vi.fn(),
    onRelease: vi.fn(),
    layout: LAYOUT,
    ...overrides,
  } satisfies DirectionPadProps<Dir>
}

function press(target: HTMLElement, pointerId: number) {
  fireEvent.pointerDown(target, { pointerId })
}

function release(target: HTMLElement, pointerId: number) {
  fireEvent.pointerUp(target, { pointerId })
}

describe('DirectionPad', () => {
  it('renders an accessible group with default and custom labels', () => {
    render(<DirectionPad {...props({ labels: { up: 'Thrust up' } })} />)
    expect(
      screen.getByRole('group', { name: 'Direction pad' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Thrust up' })
    ).toBeInTheDocument()
    for (const name of ['Down', 'Left', 'Right']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
  })

  it('presses and releases each direction once per pointer, releasing capture', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const releaseSpy = vi.spyOn(Element.prototype, 'releasePointerCapture')
    const cases = [
      ['Up', 'n'],
      ['Left', 'w'],
      ['Right', 'e'],
      ['Down', 's'],
    ] as const
    let pointerId = 1
    for (const [name, direction] of cases) {
      const button = screen.getByRole('button', { name })
      press(button, pointerId)
      expect(button.hasPointerCapture(pointerId)).toBe(true)
      expect(pad.onPress).toHaveBeenCalledWith(direction)
      release(button, pointerId)
      expect(pad.onRelease).toHaveBeenCalledWith(direction)
      expect(releaseSpy).toHaveBeenCalledWith(pointerId)
      expect(button.hasPointerCapture(pointerId)).toBe(false)
      pointerId += 1
    }
    expect(pad.onPress).toHaveBeenCalledTimes(4)
    expect(pad.onRelease).toHaveBeenCalledTimes(4)
    releaseSpy.mockRestore()
  })

  it('releases on pointercancel and on lostpointercapture, once per press', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })

    press(up, 1)
    fireEvent.pointerCancel(up, { pointerId: 1 })
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    // Duplicate release paths after the press ended must not re-fire.
    fireEvent.lostPointerCapture(up, { pointerId: 1 })
    release(up, 1)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)

    press(up, 2)
    fireEvent.lostPointerCapture(up, { pointerId: 2 })
    expect(pad.onPress).toHaveBeenCalledTimes(2)
    expect(pad.onRelease).toHaveBeenCalledTimes(2)
  })

  it('ignores a second pointer and a mismatched pointerup on a pressed button', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const left = screen.getByRole('button', { name: 'Left' })
    press(left, 1)
    press(left, 2)
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    release(left, 2)
    expect(pad.onRelease).not.toHaveBeenCalled()
    release(left, 1)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
  })

  it('releases a held direction when disabled or unmounted, and then blocks everything', () => {
    const pad = props()
    const { rerender, unmount } = render(<DirectionPad {...pad} />)
    const down = screen.getByRole('button', { name: 'Down' })
    press(down, 1)
    rerender(<DirectionPad {...pad} disabled />)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    press(down, 2)
    fireEvent.keyDown(down, { key: 'Enter' })
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    unmount()
    expect(pad.onRelease).toHaveBeenCalledTimes(1)

    const unmounted = props()
    const second = render(<DirectionPad {...unmounted} />)
    const up = screen.getByRole('button', { name: 'Up' })
    press(up, 1)
    second.unmount()
    expect(unmounted.onRelease).toHaveBeenCalledTimes(1)
  })

  it('activates with Enter and Space once and releases on keyup', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })

    fireEvent.keyDown(up, { key: 'Enter' })
    fireEvent.keyDown(up, { key: 'Enter', repeat: true })
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    expect(pad.onPress).toHaveBeenCalledWith('n')
    fireEvent.keyUp(up, { key: 'Enter' })
    expect(pad.onRelease).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(up, { key: ' ' })
    expect(pad.onPress).toHaveBeenCalledTimes(2)
    fireEvent.keyUp(up, { key: ' ' })
    expect(pad.onRelease).toHaveBeenCalledTimes(2)

    // Other keys are inert.
    fireEvent.keyDown(up, { key: 'ArrowUp' })
    expect(pad.onPress).toHaveBeenCalledTimes(2)
  })

  it('held-Enter repeats are prevented and never press again, even after a layout remap', () => {
    const pad = props()
    const { rerender } = render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })
    fireEvent.keyDown(up, { key: 'Enter' })
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    expect(pad.onPress).toHaveBeenCalledWith('n')

    // A held repeat must be preventDefault'ed — otherwise the browser
    // synthesizes the detail-0 click that the click-only path accepts.
    const repeat = new KeyboardEvent('keydown', {
      key: 'Enter',
      repeat: true,
      bubbles: true,
      cancelable: true,
    })
    up.dispatchEvent(repeat)
    expect(repeat.defaultPrevented).toBe(true)
    expect(pad.onPress).toHaveBeenCalledTimes(1)

    // Remapping the pad while Enter is held clears the hold; further
    // repeats must not activate the remapped direction without a fresh
    // key press, and the late keyup releases nothing extra.
    rerender(<DirectionPad {...pad} layout={{ ...LAYOUT, up: 's' }} />)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    expect(pad.onRelease).toHaveBeenCalledWith('n')
    const repeatAfterRemap = new KeyboardEvent('keydown', {
      key: 'Enter',
      repeat: true,
      bubbles: true,
      cancelable: true,
    })
    up.dispatchEvent(repeatAfterRemap)
    expect(repeatAfterRemap.defaultPrevented).toBe(true)
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    fireEvent.keyUp(up, { key: 'Enter' })
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
  })

  it('releases only on events matching the input that owns the press', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })

    // A keyboard hold survives pointer events and a mismatched key-up.
    fireEvent.keyDown(up, { key: ' ' })
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    release(up, 7)
    fireEvent.keyUp(up, { key: 'Enter' })
    expect(pad.onRelease).not.toHaveBeenCalled()
    fireEvent.keyUp(up, { key: ' ' })
    expect(pad.onRelease).toHaveBeenCalledTimes(1)

    // A pointer hold survives key-up and a second pointer's cancel/capture
    // loss; only the owning pointer's release events end it.
    press(up, 1)
    expect(pad.onPress).toHaveBeenCalledTimes(2)
    fireEvent.keyUp(up, { key: ' ' })
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    fireEvent.pointerCancel(up, { pointerId: 2 })
    fireEvent.lostPointerCapture(up, { pointerId: 2 })
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    release(up, 1)
    expect(pad.onRelease).toHaveBeenCalledTimes(2)
  })

  it('releases a keyboard hold when focus leaves the button', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })
    fireEvent.keyDown(up, { key: ' ' })
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    // Tab-away: keyup goes to the new focus target, so blur must end the
    // hold and the late keyup must not re-release.
    fireEvent.blur(up)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    fireEvent.keyUp(up, { key: ' ' })
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    // A fresh press is accepted again after the blur release.
    fireEvent.keyDown(up, { key: 'Enter' })
    expect(pad.onPress).toHaveBeenCalledTimes(2)
    fireEvent.keyUp(up, { key: 'Enter' })
    expect(pad.onRelease).toHaveBeenCalledTimes(2)
  })

  it('releases the pressed direction when the layout remaps mid-hold', () => {
    const pad = props()
    const { rerender } = render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })
    press(up, 1)
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    expect(pad.onPress).toHaveBeenCalledWith('n')
    rerender(<DirectionPad {...pad} layout={{ ...LAYOUT, up: 's' }} />)
    // The mapping change releases the direction that was actually pressed
    // and fully clears the hold: pointer-up releases nothing further.
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    expect(pad.onRelease).toHaveBeenCalledWith('n')
    release(up, 1)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    // The remapped direction accepts a fresh press.
    press(up, 2)
    expect(pad.onPress).toHaveBeenCalledTimes(2)
    expect(pad.onPress).toHaveBeenCalledWith('s')
    release(up, 2)
    expect(pad.onRelease).toHaveBeenCalledTimes(2)
    expect(pad.onRelease).toHaveBeenCalledWith('s')
  })

  it('activates once through a click-only activation (assistive input)', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })
    // A screen reader or programmatic activation dispatches click alone
    // (detail 0); it must reach the game as a full press+release.
    fireEvent.click(up)
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    expect(pad.onPress).toHaveBeenCalledWith('n')
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
    expect(pad.onRelease).toHaveBeenCalledWith('n')
  })

  it('prevents the pointerdown default so presses never steal focus, and marks buttons passthrough', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })
    expect(up).toHaveAttribute('data-game-key-passthrough', '')
    // fireEvent returns false when the handler preventDefault'ed: the
    // press must still dispatch, but focus stays where it was (the board)
    // instead of landing on the button and blocking game keys.
    expect(fireEvent.pointerDown(up, { pointerId: 1 })).toBe(false)
    expect(pad.onPress).toHaveBeenCalledWith('n')
    release(up, 1)
    expect(pad.onRelease).toHaveBeenCalledWith('n')
  })

  it('ignores non-primary pointer buttons (right/middle click)', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })
    fireEvent.pointerDown(up, { pointerId: 1, button: 2 })
    fireEvent.pointerDown(up, { pointerId: 1, button: 1 })
    expect(pad.onPress).not.toHaveBeenCalled()
    expect(up.hasPointerCapture(1)).toBe(false)
    // The primary button still presses afterwards.
    press(up, 1)
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    release(up, 1)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
  })

  it('prevents the Space keyup default so no synthetic click can double-fire', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const up = screen.getByRole('button', { name: 'Up' })
    fireEvent.keyDown(up, { key: ' ' })
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    const keyup = new KeyboardEvent('keyup', {
      key: ' ',
      bubbles: true,
      cancelable: true,
    })
    up.dispatchEvent(keyup)
    expect(keyup.defaultPrevented).toBe(true)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
  })

  it('does not double-fire the browser pointer sequence (pointerdown → pointerup → click)', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const right = screen.getByRole('button', { name: 'Right' })
    press(right, 1)
    release(right, 1)
    // The browser's click after pointer-up carries detail >= 1 and must not
    // re-dispatch the already-delivered press/release.
    fireEvent.click(right, { detail: 1 })
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
  })
})
