import { act, render, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useLayoutEffect } from 'react'
import { INITIAL_SHEET_STATE, type SheetEvent } from './sheetState'
import {
  useGameSheets,
  type UseGameSheetsOptions,
  type UseGameSheetsResult,
} from './useGameSheets'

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

  it('pauses through the latest callback when a reward opens before React observes running', () => {
    const first = options({ status: 'idle' })
    const { rerender } = renderSheets(first)
    const second = options({ status: 'idle' })
    rerender(second)
    act(() => {
      document.dispatchEvent(new CustomEvent('cetus:reward-dialog-open'))
    })
    expect(second.pause).toHaveBeenCalledTimes(1)
    expect(first.pause).not.toHaveBeenCalled()
  })

  it('does not pause a non-pausable game when a reward opens', () => {
    const opts = options({ status: 'running', pausable: false })
    renderSheets(opts)
    act(() => {
      document.dispatchEvent(new CustomEvent('cetus:reward-dialog-open'))
    })
    expect(opts.pause).not.toHaveBeenCalled()
  })

  it('started closes Start once the run is actually running', () => {
    const { result } = renderSheets(options({ status: 'running' }))
    act(() => result.current.send({ type: 'started' }))
    expect(result.current.state).toEqual(BOARD)
  })

  it('started is ignored while the session is still idle', () => {
    const { result } = renderSheets(options({ status: 'idle' }))
    act(() => result.current.send({ type: 'started' }))
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
  })

  it('reconciles idle→running into closing Start (start by another path)', () => {
    const { result, rerender } = renderSheets(options({ status: 'idle' }))
    rerender(options({ status: 'running' }))
    expect(result.current.state).toEqual(BOARD)
  })

  it('reconciles finished→running into closing Start after playAgain', () => {
    const { result, rerender } = renderSheets(options({ status: 'running' }))
    act(() => result.current.send({ type: 'started' }))
    rerender(options({ status: 'finished' }))
    expect(result.current.state).toEqual(RESULTS)
    act(() => result.current.send({ type: 'playAgain' }))
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
    rerender(options({ status: 'running' }))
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
    const { result, rerender } = renderSheets(opts)
    act(() => result.current.send({ type: 'pause' }))
    expect(result.current.state).toEqual(PAUSE_SHEET)
    act(() => result.current.send({ type: 'resume' }))
    // Pause stays open until the session publishes running, so a resume()
    // that changes nothing remains retryable from the sheet.
    expect(result.current.state).toEqual(PAUSE_SHEET)
    expect(opts.resume).toHaveBeenCalledTimes(1)
    expect(opts.pause).not.toHaveBeenCalled()
    rerender(options({ status: 'running' }))
    expect(result.current.state).toEqual(BOARD)
    expect(opts.resume).toHaveBeenCalledTimes(1)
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
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'pause' }))
    const finished = options({ status: 'finished' })
    rerender(finished)
    expect(result.current.state).toEqual(RESULTS)
    act(() => result.current.send({ type: 'resume' }))
    expect(result.current.state).toEqual(RESULTS)
    expect(first.resume).not.toHaveBeenCalled()
    expect(finished.resume).not.toHaveBeenCalled()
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
    // Pause closes once the session publishes running, without re-resuming.
    rerender(options({ status: 'running' }))
    expect(result.current.state).toEqual(BOARD)
    expect(second.resume).toHaveBeenCalledTimes(1)
  })

  it('reconciles running→paused (keyboard P) into Pause without calling pause()', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    const paused = options({ status: 'paused' })
    rerender(paused)
    expect(result.current.state).toEqual(PAUSE_SHEET)
    expect(first.pause).not.toHaveBeenCalled()
    expect(paused.pause).not.toHaveBeenCalled()
  })

  it('reconciles paused→running by closing Pause without resuming', () => {
    const first = options({ status: 'paused' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'pause' }))
    const running = options({ status: 'running' })
    rerender(running)
    expect(result.current.state).toEqual(BOARD)
    expect(first.resume).not.toHaveBeenCalled()
    expect(running.resume).not.toHaveBeenCalled()
  })

  it('reconciles running→finished into Results over an open Pause', () => {
    const { result, rerender } = renderSheets(options({ status: 'running' }))
    act(() => result.current.send({ type: 'pause' }))
    rerender(options({ status: 'finished' }))
    expect(result.current.state).toEqual(RESULTS)
  })

  it('reconciles finished→idle after reset back to Start', () => {
    const { result, rerender } = renderSheets(options({ status: 'running' }))
    act(() => result.current.send({ type: 'started' }))
    rerender(options({ status: 'finished' }))
    expect(result.current.state).toEqual(RESULTS)
    rerender(options({ status: 'idle' }))
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
  })

  it('playAgain from Results returns to Start before the session resets', () => {
    const { result, rerender } = renderSheets(options({ status: 'running' }))
    act(() => result.current.send({ type: 'started' }))
    rerender(options({ status: 'finished' }))
    expect(result.current.state).toEqual(RESULTS)
    act(() => result.current.send({ type: 'playAgain' }))
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
  })

  it('ignores a stale finished after playAgain while status is still finished', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    const finished = options({ status: 'finished' })
    rerender(finished)
    expect(result.current.state).toEqual(RESULTS)
    act(() => result.current.send({ type: 'playAgain' }))
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
    // The previous completion was already handled (Start is open), so the
    // duplicate finished must not reopen Results nor emit any effects.
    act(() => result.current.send({ type: 'finished' }))
    expect(result.current.state).toEqual(INITIAL_SHEET_STATE)
    expect(finished.pause).not.toHaveBeenCalled()
    expect(finished.resume).not.toHaveBeenCalled()
  })

  it('openHelp from a running run auto-pauses once and survives the paused reconcile', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    act(() => result.current.send({ type: 'openHelp' }))
    expect(result.current.state).toEqual({
      sheet: 'help',
      origin: 'board',
      autoPaused: true,
    })
    expect(first.pause).toHaveBeenCalledTimes(1)
    // The actual running→paused phase change reconciles into a pause event;
    // the help sheet must stay open and never pause a second time.
    const paused = options({ status: 'paused' })
    rerender(paused)
    expect(result.current.state).toEqual({
      sheet: 'help',
      origin: 'board',
      autoPaused: true,
    })
    expect(first.pause).toHaveBeenCalledTimes(1)
    expect(paused.pause).not.toHaveBeenCalled()
    expect(paused.resume).not.toHaveBeenCalled()
  })

  it('back from Help resumes exactly once via resume() while still paused', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    act(() => result.current.send({ type: 'openHelp' }))
    const paused = options({ status: 'paused' })
    rerender(paused)
    act(() => result.current.send({ type: 'back' }))
    expect(result.current.state).toEqual(BOARD)
    expect(first.resume).not.toHaveBeenCalled()
    expect(paused.resume).toHaveBeenCalledTimes(1)
  })

  it('running → openHelp → finished shows Results without any resume', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    act(() => result.current.send({ type: 'openHelp' }))
    expect(first.pause).toHaveBeenCalledTimes(1)
    const finished = options({ status: 'finished' })
    rerender(finished)
    expect(result.current.state).toEqual(RESULTS)
    // Back from Results is a mandatory no-op; the finished run must never
    // be resumed by the auto-pause bookkeeping.
    act(() => result.current.send({ type: 'back' }))
    expect(result.current.state).toEqual(RESULTS)
    expect(first.resume).not.toHaveBeenCalled()
    expect(finished.pause).not.toHaveBeenCalled()
    expect(finished.resume).not.toHaveBeenCalled()
  })

  it('a duplicate finished keeps Records over Results / Help over Start open', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    const finished = options({ status: 'finished' })
    rerender(finished)
    expect(result.current.state).toEqual(RESULTS)
    // Records opened from Results, then another finished for that run
    // arrives: it duplicates the handled completion — Records stays open.
    act(() => result.current.send({ type: 'openRecords' }))
    expect(result.current.state).toEqual({
      sheet: 'records',
      origin: 'results',
      autoPaused: false,
    })
    act(() => result.current.send({ type: 'finished' }))
    expect(result.current.state).toEqual({
      sheet: 'records',
      origin: 'results',
      autoPaused: false,
    })
    // After a replay (Start open), Help covers Start while the session
    // still reports finished: the stale duplicate must be ignored too.
    act(() => result.current.send({ type: 'back' }))
    act(() => result.current.send({ type: 'playAgain' }))
    act(() => result.current.send({ type: 'openHelp' }))
    expect(result.current.state).toEqual({
      sheet: 'help',
      origin: 'start',
      autoPaused: false,
    })
    act(() => result.current.send({ type: 'finished' }))
    expect(result.current.state).toEqual({
      sheet: 'help',
      origin: 'start',
      autoPaused: false,
    })
    expect(finished.pause).not.toHaveBeenCalled()
    expect(finished.resume).not.toHaveBeenCalled()
  })

  it('a game-driven resume clears the auto-pause so back never resumes a newer pause', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    act(() => result.current.send({ type: 'openHelp' }))
    expect(first.pause).toHaveBeenCalledTimes(1)
    const autoPaused = options({ status: 'paused' })
    rerender(autoPaused)
    expect(result.current.state).toEqual({
      sheet: 'help',
      origin: 'board',
      autoPaused: true,
    })
    // The session resumes on its own while Help stays open: the paused→
    // running reconcile must clear the auto-pause ownership.
    const resumed = options({ status: 'running' })
    rerender(resumed)
    expect(result.current.state).toEqual({
      sheet: 'help',
      origin: 'board',
      autoPaused: false,
    })
    // A later game-driven pause is independent — Help stays open, but
    // back must NOT resume it.
    const pausedAgain = options({ status: 'paused' })
    rerender(pausedAgain)
    expect(result.current.state).toEqual({
      sheet: 'help',
      origin: 'board',
      autoPaused: false,
    })
    act(() => result.current.send({ type: 'back' }))
    expect(result.current.state).toEqual(BOARD)
    expect(first.resume).not.toHaveBeenCalled()
    expect(autoPaused.resume).not.toHaveBeenCalled()
    expect(resumed.resume).not.toHaveBeenCalled()
    expect(pausedAgain.resume).not.toHaveBeenCalled()
  })

  it('Help opened from Pause returns to Pause still paused with no resume call', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    // Keyboard P: the phase reconcile opens Pause without calling pause().
    const paused = options({ status: 'paused' })
    rerender(paused)
    expect(result.current.state).toEqual(PAUSE_SHEET)
    act(() => result.current.send({ type: 'openHelp' }))
    expect(result.current.state).toEqual({
      sheet: 'help',
      origin: 'pause',
      autoPaused: false,
    })
    act(() => result.current.send({ type: 'back' }))
    expect(result.current.state).toEqual(PAUSE_SHEET)
    expect(paused.resume).not.toHaveBeenCalled()
    expect(first.resume).not.toHaveBeenCalled()
  })

  it('a resume dispatched from a layout effect on the paused→finished commit never resumes the finished run', () => {
    const paused = options({ status: 'paused' })
    const finished = options({ status: 'finished' })
    const { result, rerender } = renderHook(
      (opts: Options) => {
        const { send, state } = useGameSheets(opts)
        // A consumer layout effect runs before the adapter's passive
        // effects on the same commit — it must still dispatch against
        // the freshly committed phase, not the previous one.
        useLayoutEffect(() => {
          if (opts.status === 'finished') {
            send({ type: 'resume' })
          }
        })
        return { send, state }
      },
      { initialProps: paused }
    )
    act(() => result.current.send({ type: 'pause' }))
    expect(result.current.state).toEqual(PAUSE_SHEET)
    rerender(finished)
    expect(paused.resume).not.toHaveBeenCalled()
    expect(finished.resume).not.toHaveBeenCalled()
    // The run's completion still reconciles into Results afterwards.
    expect(result.current.state).toEqual(RESULTS)
  })

  it('a CHILD layout effect dispatching resume on the paused→finished commit never resumes the finished run', () => {
    // React runs child layout effects BEFORE the hook host's layout
    // effects, so a layout-phase publish would let this child dispatch
    // read the previous commit's paused context and resume a finished
    // run. Only a commit-phase publish (before ANY layout effect in the
    // tree) makes this safe.
    const paused = options({ status: 'paused' })
    const finished = options({ status: 'finished' })
    const latest: { current: UseGameSheetsResult | null } = { current: null }
    function Child({
      send,
      status,
    }: {
      send: (event: SheetEvent) => void
      status: Options['status']
    }) {
      useLayoutEffect(() => {
        if (status === 'finished') {
          send({ type: 'resume' })
        }
      })
      return null
    }
    function Host(opts: Options) {
      const sheets = useGameSheets(opts)
      latest.current = sheets
      return <Child send={sheets.send} status={opts.status} />
    }
    const { rerender } = render(<Host {...paused} />)
    act(() => latest.current?.send({ type: 'pause' }))
    expect(latest.current?.state).toEqual(PAUSE_SHEET)
    rerender(<Host {...finished} />)
    expect(paused.resume).not.toHaveBeenCalled()
    expect(finished.resume).not.toHaveBeenCalled()
    // The completion still reconciles into Results.
    expect(latest.current?.state).toEqual(RESULTS)
  })

  it('a late duplicate finished does not re-emit anything observable', () => {
    const first = options({ status: 'running' })
    const { result, rerender } = renderSheets(first)
    act(() => result.current.send({ type: 'started' }))
    const finished = options({ status: 'finished' })
    rerender(finished)
    const resultsState = result.current.state
    act(() => result.current.send({ type: 'finished' }))
    expect(result.current.state).toBe(resultsState)
    expect(first.pause).not.toHaveBeenCalled()
    expect(first.resume).not.toHaveBeenCalled()
    expect(finished.pause).not.toHaveBeenCalled()
    expect(finished.resume).not.toHaveBeenCalled()
  })
})
