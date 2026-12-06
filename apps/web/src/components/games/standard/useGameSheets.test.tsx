import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { INITIAL_SHEET_STATE } from './sheetState'
import { useGameSheets, type UseGameSheetsOptions } from './useGameSheets'

type Options = UseGameSheetsOptions

function options(overrides: Partial<Options> = {}): Options {
  return {
    status: 'idle',
    pausable: true,
    pause: vi.fn(),
    resume: vi.fn(),
    ...overrides,
  }
}

function renderSheets(initial: Options = options()) {
  return renderHook((next: Options) => useGameSheets(next), {
    initialProps: initial,
  })
}

const BOARD = { sheet: null, origin: 'board', autoPaused: false }
const PAUSE_SHEET = { sheet: 'pause', origin: 'board', autoPaused: false }
const RESULTS = { sheet: 'results', origin: 'board', autoPaused: false }

describe('useGameSheets', () => {
  it('starts on the Start sheet with a stable send', () => {
    const { result, rerender } = renderSheets()
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
    const send = result.current.send
    rerender(options({ status: 'running' }))
    expect(result.current.send).toBe(send)
  })

  it('started closes Start once the run is actually running', () => {
    const { result } = renderSheets(options({ status: 'running' }))
    act(() => result.current.send({ type: 'started' }))
    expect(result.current.state).toEqual(BOARD)
  })

  it('an explicit pause opens Pause and never pauses by itself', () => {
    const opts = options({ status: 'running' })
    const { result } = renderSheets(opts)
    act(() => result.current.send({ type: 'pause' }))
    expect(result.current.state).toEqual(PAUSE_SHEET)
    expect(opts.pause).not.toHaveBeenCalled()
  })

  it('ignores pause without the capability or outside running/paused', () => {
    const notPausable = renderSheets(
      options({ status: 'running', pausable: false })
    )
    act(() => notPausable.result.current.send({ type: 'pause' }))
    expect(notPausable.result.current.state).toEqual(INITIAL_SHEET_STATE)

    const idle = renderSheets(options({ status: 'idle' }))
    act(() => idle.result.current.send({ type: 'pause' }))
    expect(idle.result.current.state).toEqual(INITIAL_SHEET_STATE)

    const finished = renderSheets(options({ status: 'finished' }))
    act(() => finished.result.current.send({ type: 'pause' }))
    expect(finished.result.current.state).toEqual(INITIAL_SHEET_STATE)
  })

  it('resume from Pause on a still-paused run resumes exactly once', () => {
    const opts = options({ status: 'paused' })
    const { result } = renderSheets(opts)
    act(() => result.current.send({ type: 'pause' }))
    expect(result.current.state).toEqual(PAUSE_SHEET)
    act(() => result.current.send({ type: 'resume' }))
    expect(result.current.state).toEqual(BOARD)
    expect(opts.resume).toHaveBeenCalledTimes(1)
    expect(opts.pause).not.toHaveBeenCalled()
  })

  it('resume with the run already running closes Pause without resuming', () => {
    const opts = options({ status: 'running' })
    const { result } = renderSheets(opts)
    act(() => result.current.send({ type: 'pause' }))
    act(() => result.current.send({ type: 'resume' }))
    expect(result.current.state).toEqual(BOARD)
    expect(opts.resume).not.toHaveBeenCalled()
  })

  it('resume never fires for a finished run', () => {
    const opts = options({ status: 'running' })
    const { result, rerender } = renderSheets(opts)
    act(() => result.current.send({ type: 'pause' }))
    rerender(options({ status: 'finished' }))
    expect(result.current.state).toEqual(RESULTS)
    act(() => result.current.send({ type: 'resume' }))
    expect(result.current.state).toEqual(RESULTS)
    expect(opts.resume).not.toHaveBeenCalled()
  })

  it('executes effects through the latest callbacks without re-subscribing', () => {
    const first = options({ status: 'paused' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'pause' }))
    const second = options({ status: 'paused' })
    rerender(second)
    act(() => result.current.send({ type: 'resume' }))
    expect(second.resume).toHaveBeenCalledTimes(1)
    expect(first.resume).not.toHaveBeenCalled()
  })

  it('reconciles running→paused (keyboard P) into Pause without calling pause()', () => {
    const opts = options({ status: 'running' })
    const { result, rerender } = renderSheets(opts)
    act(() => result.current.send({ type: 'started' }))
    rerender(options({ status: 'paused' }))
    expect(result.current.state).toEqual(PAUSE_SHEET)
    expect(opts.pause).not.toHaveBeenCalled()
  })

  it('reconciles paused→running by closing Pause without resuming', () => {
    const opts = options({ status: 'paused' })
    const { result, rerender } = renderSheets(opts)
    act(() => result.current.send({ type: 'pause' }))
    rerender(options({ status: 'running' }))
    expect(result.current.state).toEqual(BOARD)
    expect(opts.resume).not.toHaveBeenCalled()
  })

  it('reconciles running→finished into Results over an open Pause', () => {
    const { result, rerender } = renderSheets(options({ status: 'running' }))
    act(() => result.current.send({ type: 'pause' }))
    rerender(options({ status: 'finished' }))
    expect(result.current.state).toEqual(RESULTS)
  })

  it('reconciles finished→idle after reset back to Start', () => {
    const { result, rerender } = renderSheets(options({ status: 'running' }))
    rerender(options({ status: 'finished' }))
    expect(result.current.state).toEqual(RESULTS)
    rerender(options({ status: 'idle' }))
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
  })

  it('playAgain from Results returns to Start before the session resets', () => {
    const { result } = renderSheets(options({ status: 'finished' }))
    act(() => result.current.send({ type: 'finished' }))
    expect(result.current.state).toEqual(RESULTS)
    act(() => result.current.send({ type: 'playAgain' }))
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
  })

  it('a late duplicate finished does not re-emit anything observable', () => {
    const opts = options({ status: 'running' })
    const { result, rerender } = renderSheets(opts)
    rerender(options({ status: 'finished' }))
    const resultsState = result.current.state
    act(() => result.current.send({ type: 'finished' }))
    expect(result.current.state).toBe(resultsState)
    expect(opts.pause).not.toHaveBeenCalled()
    expect(opts.resume).not.toHaveBeenCalled()
  })
})
