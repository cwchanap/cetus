// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
    INITIAL_SHEET_STATE,
    type SheetContext,
    type SheetState,
    reduceSheet,
    reconcilePhase,
} from './sheetState'

const start = INITIAL_SHEET_STATE
const board: SheetState = { sheet: null, origin: 'board', autoPaused: false }
const pauseSheet: SheetState = {
    sheet: 'pause',
    origin: 'board',
    autoPaused: false,
}
const results: SheetState = {
    sheet: 'results',
    origin: 'board',
    autoPaused: false,
}
const helpBoard: SheetState = {
    sheet: 'help',
    origin: 'board',
    autoPaused: false,
}
const helpAutoPaused: SheetState = {
    sheet: 'help',
    origin: 'board',
    autoPaused: true,
}
const recordsAutoPaused: SheetState = {
    sheet: 'records',
    origin: 'board',
    autoPaused: true,
}

function ctx(overrides: Partial<SheetContext> = {}): SheetContext {
    return { status: 'idle', pausable: true, ...overrides }
}

/** Reduces and asserts the identity/no-effects expectations in one call. */
function reduce(
    state: SheetState,
    event: Parameters<typeof reduceSheet>[1],
    context: SheetContext = ctx()
) {
    return reduceSheet(state, event, context)
}

describe('INITIAL_SHEET_STATE', () => {
    it('opens the Start sheet over the board without auto-pause', () => {
        expect(INITIAL_SHEET_STATE).toEqual({
            sheet: 'start',
            origin: 'board',
            autoPaused: false,
        })
    })
})

describe('reduceSheet: started', () => {
    it('closes Start into the board once the run is actually running', () => {
        expect(
            reduce(start, { type: 'started' }, ctx({ status: 'running' }))
        ).toEqual({
            state: { sheet: null, origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('is ignored while the session is not running (start pending/failed)', () => {
        for (const status of ['idle', 'paused', 'finished'] as const) {
            expect(
                reduce(start, { type: 'started' }, ctx({ status })).state
            ).toBe(start)
        }
    })

    it('returns the same object when already on the board', () => {
        expect(
            reduce(board, { type: 'started' }, ctx({ status: 'running' })).state
        ).toBe(board)
    })

    it('does not close an open pause sheet (would strand the paused run)', () => {
        expect(
            reduce(pauseSheet, { type: 'started' }, ctx({ status: 'running' }))
                .state
        ).toBe(pauseSheet)
    })
})

describe('reduceSheet: pause', () => {
    it('opens Pause on a running pausable game without effects', () => {
        expect(
            reduce(board, { type: 'pause' }, ctx({ status: 'running' }))
        ).toEqual({
            state: { sheet: 'pause', origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('opens Pause for keyboard-P reconciliation on an already paused game', () => {
        expect(
            reduce(board, { type: 'pause' }, ctx({ status: 'paused' }))
        ).toEqual({
            state: { sheet: 'pause', origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('is ignored without the pausable capability', () => {
        expect(
            reduce(
                board,
                { type: 'pause' },
                ctx({ status: 'running', pausable: false })
            ).state
        ).toBe(board)
    })

    it('is ignored outside running/paused', () => {
        for (const status of ['idle', 'finished'] as const) {
            expect(
                reduce(board, { type: 'pause' }, ctx({ status })).state
            ).toBe(board)
        }
    })

    it('is a no-op when the pause sheet is already open', () => {
        expect(
            reduce(pauseSheet, { type: 'pause' }, ctx({ status: 'running' }))
                .state
        ).toBe(pauseSheet)
    })
})

describe('reduceSheet: resume', () => {
    it('leaves Pause and requests resume only while the run is still paused', () => {
        expect(
            reduce(pauseSheet, { type: 'resume' }, ctx({ status: 'paused' }))
        ).toEqual({
            state: { sheet: null, origin: 'board', autoPaused: false },
            effects: ['resume'],
        })
    })

    it('never emits resume for a finished run', () => {
        expect(
            reduce(pauseSheet, { type: 'resume' }, ctx({ status: 'finished' }))
        ).toEqual({
            state: { sheet: null, origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('closes Pause without resuming when the run already resumed', () => {
        expect(
            reduce(pauseSheet, { type: 'resume' }, ctx({ status: 'running' }))
        ).toEqual({
            state: { sheet: null, origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('is a no-op from any other sheet', () => {
        for (const state of [start, board, results]) {
            expect(
                reduce(state, { type: 'resume' }, ctx({ status: 'paused' }))
                    .state
            ).toBe(state)
        }
    })
})

describe('reduceSheet: openHelp/openRecords', () => {
    it('opens Help from a running pausable board with auto-pause and a pause effect', () => {
        expect(
            reduce(board, { type: 'openHelp' }, ctx({ status: 'running' }))
        ).toEqual({
            state: helpAutoPaused,
            effects: ['pause'],
        })
        expect(
            reduce(board, { type: 'openRecords' }, ctx({ status: 'running' }))
        ).toEqual({
            state: recordsAutoPaused,
            effects: ['pause'],
        })
    })

    it('opens Help from an idle board without auto-pause', () => {
        expect(reduce(board, { type: 'openHelp' })).toEqual({
            state: helpBoard,
            effects: [],
        })
    })

    it('never pauses implicitly for a nonpausable game (origin board)', () => {
        expect(
            reduce(
                board,
                { type: 'openHelp' },
                ctx({ status: 'running', pausable: false })
            )
        ).toEqual({ state: helpBoard, effects: [] })
        expect(
            reduce(
                board,
                { type: 'openRecords' },
                ctx({ status: 'running', pausable: false })
            )
        ).toEqual({
            state: { sheet: 'records', origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('remembers a Start origin without effects', () => {
        expect(reduce(start, { type: 'openHelp' })).toEqual({
            state: { sheet: 'help', origin: 'start', autoPaused: false },
            effects: [],
        })
    })

    it('remembers a Pause origin — a manually paused run stays paused', () => {
        expect(
            reduce(pauseSheet, { type: 'openHelp' }, ctx({ status: 'paused' }))
        ).toEqual({
            state: { sheet: 'help', origin: 'pause', autoPaused: false },
            effects: [],
        })
    })

    it('remembers a Results origin without effects', () => {
        expect(reduce(results, { type: 'openRecords' })).toEqual({
            state: { sheet: 'records', origin: 'results', autoPaused: false },
            effects: [],
        })
    })

    it('switching Help↔Records keeps origin and autoPaused with no effects', () => {
        expect(reduce(helpAutoPaused, { type: 'openRecords' })).toEqual({
            state: recordsAutoPaused,
            effects: [],
        })
        expect(reduce(recordsAutoPaused, { type: 'openHelp' })).toEqual({
            state: helpAutoPaused,
            effects: [],
        })
        const fromPause: SheetState = {
            sheet: 'help',
            origin: 'pause',
            autoPaused: false,
        }
        expect(reduce(fromPause, { type: 'openRecords' })).toEqual({
            state: { sheet: 'records', origin: 'pause', autoPaused: false },
            effects: [],
        })
    })

    it('is identity-stable and effect-free when the same sheet is already open', () => {
        expect(reduce(helpAutoPaused, { type: 'openHelp' }).state).toBe(
            helpAutoPaused
        )
        expect(
            reduce(helpBoard, { type: 'openHelp' }, ctx({ status: 'running' }))
                .effects
        ).toEqual([])
    })
})

describe('reduceSheet: back', () => {
    it('behaves exactly like resume from the pause sheet', () => {
        expect(
            reduce(pauseSheet, { type: 'back' }, ctx({ status: 'paused' }))
        ).toEqual({
            state: { sheet: null, origin: 'board', autoPaused: false },
            effects: ['resume'],
        })
        expect(
            reduce(pauseSheet, { type: 'back' }, ctx({ status: 'finished' }))
        ).toEqual({
            state: { sheet: null, origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('returns to the board and resumes only an auto-paused run still paused', () => {
        expect(
            reduce(helpAutoPaused, { type: 'back' }, ctx({ status: 'paused' }))
        ).toEqual({ state: board, effects: ['resume'] })
        expect(
            reduce(
                recordsAutoPaused,
                { type: 'back' },
                ctx({ status: 'paused' })
            )
        ).toEqual({ state: board, effects: ['resume'] })
    })

    it('returns to the board without resuming when the run already resumed', () => {
        expect(
            reduce(helpAutoPaused, { type: 'back' }, ctx({ status: 'running' }))
        ).toEqual({ state: board, effects: [] })
    })

    it('returns to the origin sheet — Pause stays paused without a resume', () => {
        const fromPause: SheetState = {
            sheet: 'help',
            origin: 'pause',
            autoPaused: false,
        }
        expect(
            reduce(fromPause, { type: 'back' }, ctx({ status: 'paused' }))
        ).toEqual({ state: pauseSheet, effects: [] })
    })

    it('returns to the origin sheet — Start and Results', () => {
        expect(
            reduce({ ...helpBoard, origin: 'start' }, { type: 'back' })
        ).toEqual({ state: start, effects: [] })
        expect(
            reduce(
                { sheet: 'records', origin: 'results', autoPaused: false },
                { type: 'back' }
            )
        ).toEqual({ state: results, effects: [] })
    })

    it('is a mandatory dismiss from Start, Results or no sheet', () => {
        for (const state of [start, results, board]) {
            expect(reduce(state, { type: 'back' })).toEqual({
                state,
                effects: [],
            })
            expect(reduce(state, { type: 'back' }).state).toBe(state)
        }
    })
})

describe('reduceSheet: finished', () => {
    it('opens Results when the run actually finished', () => {
        expect(
            reduce(board, { type: 'finished' }, ctx({ status: 'finished' }))
        ).toEqual({
            state: { sheet: 'results', origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('overrides an open pause sheet', () => {
        expect(
            reduce(
                pauseSheet,
                { type: 'finished' },
                ctx({ status: 'finished' })
            ).state
        ).toEqual(results)
    })

    it('overrides an open Help or Records sheet, clearing origin and auto-pause', () => {
        expect(
            reduce(
                helpAutoPaused,
                { type: 'finished' },
                ctx({ status: 'finished' })
            )
        ).toEqual({ state: results, effects: [] })
        expect(
            reduce(
                { sheet: 'records', origin: 'pause', autoPaused: false },
                { type: 'finished' },
                ctx({ status: 'finished' })
            )
        ).toEqual({ state: results, effects: [] })
    })

    it('table: board/pause origins override, start/results origins ignore', () => {
        for (const sheet of ['help', 'records'] as const) {
            for (const origin of [
                'board',
                'pause',
                'start',
                'results',
            ] as const) {
                const covered: SheetState = {
                    sheet,
                    origin,
                    autoPaused: origin === 'board',
                }
                const outcome = reduce(
                    covered,
                    { type: 'finished' },
                    ctx({ status: 'finished' })
                )
                if (origin === 'start' || origin === 'results') {
                    // The sheet state proves the completion was already
                    // handled: a duplicate must be ignored in place.
                    expect(outcome.state).toBe(covered)
                    expect(outcome.effects).toEqual([])
                } else {
                    // The sheet opened during live play: a genuine
                    // completion overrides it.
                    expect(outcome).toEqual({ state: results, effects: [] })
                }
            }
        }
    })

    it('ignores the stale run in finished → playAgain → Help over Start', () => {
        const first = reduceSheet(
            board,
            { type: 'finished' },
            ctx({ status: 'finished' })
        )
        expect(first.state).toEqual(results)
        const replayed = reduceSheet(first.state, { type: 'playAgain' }, ctx())
        expect(replayed.state).toEqual(start)
        const help = reduceSheet(replayed.state, { type: 'openHelp' }, ctx())
        expect(help.state).toEqual({
            sheet: 'help',
            origin: 'start',
            autoPaused: false,
        })
        const stale = reduceSheet(
            help.state,
            { type: 'finished' },
            ctx({ status: 'finished' })
        )
        expect(stale.state).toBe(help.state)
        expect(stale.effects).toEqual([])
    })

    it('ignores a duplicate finished while Records covers Results', () => {
        const first = reduceSheet(
            board,
            { type: 'finished' },
            ctx({ status: 'finished' })
        )
        const records = reduceSheet(
            first.state,
            { type: 'openRecords' },
            ctx({ status: 'finished' })
        )
        expect(records.state).toEqual({
            sheet: 'records',
            origin: 'results',
            autoPaused: false,
        })
        const duplicate = reduceSheet(
            records.state,
            { type: 'finished' },
            ctx({ status: 'finished' })
        )
        expect(duplicate.state).toBe(records.state)
        expect(duplicate.effects).toEqual([])
    })

    it('ignores a late duplicate finished for the same run', () => {
        expect(
            reduce(results, { type: 'finished' }, ctx({ status: 'finished' }))
                .state
        ).toBe(results)
    })

    it('ignores a completion while Start is open (run already handled by playAgain)', () => {
        expect(
            reduce(start, { type: 'finished' }, ctx({ status: 'finished' }))
                .state
        ).toBe(start)
    })

    it('ignores the stale run in finished → playAgain → finished (status still finished)', () => {
        const first = reduceSheet(
            board,
            { type: 'finished' },
            ctx({ status: 'finished' })
        )
        expect(first.state).toEqual(results)
        const replayed = reduceSheet(first.state, { type: 'playAgain' }, ctx())
        expect(replayed.state).toEqual(start)
        const stale = reduceSheet(
            replayed.state,
            { type: 'finished' },
            ctx({ status: 'finished' })
        )
        expect(stale.state).toBe(replayed.state)
        expect(stale.effects).toEqual([])
    })

    it('ignores finished when the session is not finished (e.g. reset already ran)', () => {
        // From board (not Start): the Start sheet alone would also reject
        // finished, so only the board case pins the ctx.status guard.
        const result = reduce(
            board,
            { type: 'finished' },
            ctx({ status: 'idle' })
        )
        expect(result.state).toBe(board)
        expect(result.effects).toEqual([])
    })
})

describe('reduceSheet: playAgain', () => {
    it('returns from Results to Start without effects', () => {
        expect(reduce(results, { type: 'playAgain' })).toEqual({
            state: { sheet: 'start', origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('is a no-op from any other sheet', () => {
        for (const state of [start, board, pauseSheet]) {
            expect(reduce(state, { type: 'playAgain' }).state).toBe(state)
        }
    })
})

describe('reduceSheet: reset', () => {
    it('returns to Start when the session is idle', () => {
        expect(
            reduce(results, { type: 'reset' }, ctx({ status: 'idle' }))
        ).toEqual({
            state: { sheet: 'start', origin: 'board', autoPaused: false },
            effects: [],
        })
        expect(
            reduce(pauseSheet, { type: 'reset' }, ctx({ status: 'idle' }))
        ).toEqual({
            state: { sheet: 'start', origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('returns the same object when already on Start', () => {
        expect(
            reduce(start, { type: 'reset' }, ctx({ status: 'idle' })).state
        ).toBe(start)
    })

    it('is ignored while the session is not idle', () => {
        for (const status of ['running', 'paused', 'finished'] as const) {
            expect(
                reduce(results, { type: 'reset' }, ctx({ status })).state
            ).toBe(results)
        }
    })

    it('returns to Start from an open Help sheet when the session is idle', () => {
        expect(
            reduce(helpAutoPaused, { type: 'reset' }, ctx({ status: 'idle' }))
        ).toEqual({ state: start, effects: [] })
    })
})

describe('reduceSheet: pause echo', () => {
    it('keeps Help/Records open when the auto-pause lands (running→paused reconcile)', () => {
        expect(
            reduce(helpAutoPaused, { type: 'pause' }, ctx({ status: 'paused' }))
                .state
        ).toBe(helpAutoPaused)
        expect(
            reduce(
                recordsAutoPaused,
                { type: 'pause' },
                ctx({ status: 'paused' })
            ).state
        ).toBe(recordsAutoPaused)
    })
})

describe('reduceSheet: pauseEnded', () => {
    it('clears the auto-pause ownership without closing the sheet', () => {
        expect(reduce(helpAutoPaused, { type: 'pauseEnded' })).toEqual({
            state: { sheet: 'help', origin: 'board', autoPaused: false },
            effects: [],
        })
        expect(reduce(recordsAutoPaused, { type: 'pauseEnded' })).toEqual({
            state: { sheet: 'records', origin: 'board', autoPaused: false },
            effects: [],
        })
    })

    it('is identity-stable when no auto-pause is owned', () => {
        const manual: SheetState = {
            sheet: 'help',
            origin: 'pause',
            autoPaused: false,
        }
        expect(reduce(manual, { type: 'pauseEnded' }).state).toBe(manual)
        expect(reduce(board, { type: 'pauseEnded' }).state).toBe(board)
    })

    it('full sequence: auto-pause → own resume → game pause → back does NOT resume', () => {
        // Help auto-pauses the running board.
        const opened = reduce(
            board,
            { type: 'openHelp' },
            ctx({ status: 'running' })
        )
        expect(opened.state).toEqual(helpAutoPaused)
        expect(opened.effects).toEqual(['pause'])
        // The auto-pause echo lands (running→paused reconcile).
        const paused = reduce(
            opened.state,
            { type: 'pause' },
            ctx({ status: 'paused' })
        )
        expect(paused.state).toBe(opened.state)
        // The session resumes on its own: the sheet loses pause ownership.
        const resumed = reduceSheet(
            paused.state,
            { type: 'pauseEnded' },
            ctx({ status: 'running' })
        )
        expect(resumed.state).toEqual({
            sheet: 'help',
            origin: 'board',
            autoPaused: false,
        })
        // A later game-driven pause is independent of the sheet.
        const pausedAgain = reduceSheet(
            resumed.state,
            { type: 'pause' },
            ctx({ status: 'paused' })
        )
        expect(pausedAgain.state).toBe(resumed.state)
        // Back must NOT resume it.
        expect(
            reduceSheet(
                pausedAgain.state,
                { type: 'back' },
                ctx({ status: 'paused' })
            )
        ).toEqual({ state: board, effects: [] })
    })
})

describe('reduceSheet purity', () => {
    it('never mutates the incoming state', () => {
        const frozen = Object.freeze({ ...pauseSheet })
        reduceSheet(frozen, { type: 'finished' }, ctx({ status: 'finished' }))
        expect(frozen).toEqual(pauseSheet)
    })
})

describe('reconcilePhase', () => {
    it('maps into paused → pause event', () => {
        expect(reconcilePhase('running', 'paused', board)).toEqual({
            type: 'pause',
        })
    })

    it('maps paused→running into resume only while the pause sheet is open', () => {
        expect(reconcilePhase('paused', 'running', pauseSheet)).toEqual({
            type: 'resume',
        })
        expect(reconcilePhase('paused', 'running', board)).toBeUndefined()
    })

    it('maps into running → started only while the Start sheet is open', () => {
        for (const prev of ['idle', 'finished', 'paused'] as const) {
            expect(reconcilePhase(prev, 'running', start)).toEqual({
                type: 'started',
            })
        }
        expect(reconcilePhase('idle', 'running', board)).toBeUndefined()
        expect(reconcilePhase('finished', 'running', board)).toBeUndefined()
    })

    it('maps paused→running into pauseEnded while an auto-pausing sheet is open', () => {
        expect(reconcilePhase('paused', 'running', helpAutoPaused)).toEqual({
            type: 'pauseEnded',
        })
        expect(reconcilePhase('paused', 'running', recordsAutoPaused)).toEqual({
            type: 'pauseEnded',
        })
    })

    it('maps paused→running into nothing when no auto-pause is owned', () => {
        expect(
            reconcilePhase('paused', 'running', {
                sheet: 'help',
                origin: 'board',
                autoPaused: false,
            })
        ).toBeUndefined()
    })

    it('maps into finished → finished event from any sheet', () => {
        for (const state of [start, pauseSheet, board, results]) {
            expect(reconcilePhase('running', 'finished', state)).toEqual({
                type: 'finished',
            })
        }
    })

    it('maps into idle → reset event', () => {
        expect(reconcilePhase('finished', 'idle', results)).toEqual({
            type: 'reset',
        })
        expect(reconcilePhase('paused', 'idle', pauseSheet)).toEqual({
            type: 'reset',
        })
    })

    it('is undefined for phase changes with no sheet consequence', () => {
        expect(reconcilePhase('idle', 'running', board)).toBeUndefined()
        expect(reconcilePhase('finished', 'running', board)).toBeUndefined()
    })

    it('is undefined when the phase did not change', () => {
        expect(reconcilePhase('running', 'running', pauseSheet)).toBeUndefined()
        expect(reconcilePhase('finished', 'finished', results)).toBeUndefined()
    })
})
