import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { DirectionPad, type DirectionPadProps } from './DirectionPad'

// jsdom lacks the pointer-capture Element APIs; stub them as the existing
// D-pad tests do so the component's capture calls run.
beforeAll(() => {
  if (typeof Element.prototype.setPointerCapture !== 'function') {
    Element.prototype.setPointerCapture = () => {}
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.releasePointerCapture = () => {}
  }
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

  it('presses and releases each direction once per pointer', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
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
      expect(pad.onPress).toHaveBeenCalledWith(direction)
      release(button, pointerId)
      expect(pad.onRelease).toHaveBeenCalledWith(direction)
      pointerId += 1
    }
    expect(pad.onPress).toHaveBeenCalledTimes(4)
    expect(pad.onRelease).toHaveBeenCalledTimes(4)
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

  it('does not double-fire pointer interaction through click', () => {
    const pad = props()
    render(<DirectionPad {...pad} />)
    const right = screen.getByRole('button', { name: 'Right' })
    press(right, 1)
    fireEvent.click(right)
    expect(pad.onPress).toHaveBeenCalledTimes(1)
    release(right, 1)
    expect(pad.onRelease).toHaveBeenCalledTimes(1)
  })
})
