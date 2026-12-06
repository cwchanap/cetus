import type { GameSessionSnapshot } from '@cetus/app-core'

/** Sheet shown over the game board. */
export type GameSheetId = 'start' | 'help' | 'records' | 'pause' | 'results'

/** Where Help/Records return to. 'board' = no sheet (active play). */
export type SheetOrigin = 'start' | 'pause' | 'results' | 'board'

export interface SheetState {
    sheet: GameSheetId | null
    origin: SheetOrigin
    autoPaused: boolean
}

export type GamePhase = GameSessionSnapshot<unknown>['status']

/** Actual session phase + pausable capability for transitions that need them. */
export interface SheetContext {
    status: GamePhase
    pausable: boolean
}

/**
 * Explicit sheet events: started | pause | resume | back | openHelp |
 * openRecords | finished | playAgain | reset.
 */
export type SheetEvent =
    | { type: 'started' }
    | { type: 'pause' }
    | { type: 'resume' }
    | { type: 'back' }
    | { type: 'openHelp' }
    | { type: 'openRecords' }
    | { type: 'finished' }
    | { type: 'playAgain' }
    | { type: 'reset' }

/** Request for the adapter hook; never executed inside the reducer. */
export type SheetEffect = 'pause' | 'resume'

export const INITIAL_SHEET_STATE: SheetState = {
    sheet: 'start',
    origin: 'board',
    autoPaused: false,
}

interface SheetTransition {
    state: SheetState
    effects: SheetEffect[]
}

// Shared transition targets keep results identity-stable across equivalent
// transitions (late duplicates reconcile to the identical object).
const BOARD: SheetState = { sheet: null, origin: 'board', autoPaused: false }
const START: SheetState = { sheet: 'start', origin: 'board', autoPaused: false }
const PAUSE: SheetState = { sheet: 'pause', origin: 'board', autoPaused: false }
const RESULTS: SheetState = {
    sheet: 'results',
    origin: 'board',
    autoPaused: false,
}

/** Where `back` from Help/Records lands, by origin. */
const ORIGIN_TARGETS: Record<Exclude<SheetOrigin, 'board'>, SheetState> = {
    start: START,
    pause: PAUSE,
    results: RESULTS,
}

function unchanged(state: SheetState): SheetTransition {
    return { state, effects: [] }
}

/** Returns the SAME state object when the target matches the current one. */
function transition(
    state: SheetState,
    target: SheetState,
    effects: SheetEffect[] = []
): SheetTransition {
    if (
        state.sheet === target.sheet &&
        state.origin === target.origin &&
        state.autoPaused === target.autoPaused
    ) {
        return { state, effects }
    }
    return { state: target, effects }
}

/**
 * Pure sheet transition. Returns the SAME state object when nothing changes;
 * effects are requests for the adapter, never executed here.
 *
 * `finished` rule: a completion belongs to the CURRENT run only while the
 * Start sheet is not open. After playAgain/reset Start is open and the
 * previous completion has already been handled, and a genuine completion
 * always arrives from active play or an optional sheet — never while Start
 * is open — so a finished event while Start (or Results) is shown is a
 * stale duplicate for a handled run and is ignored.
 */
export function reduceSheet(
    state: SheetState,
    event: SheetEvent,
    ctx: SheetContext
): SheetTransition {
    switch (event.type) {
        case 'started':
            // Start closes only once the run is actually running — a
            // premature started (async start still pending/failed) leaves
            // Start up, and a started from any other sheet (e.g. Pause)
            // must not strand a paused run behind a closed sheet.
            if (state.sheet !== 'start' || ctx.status !== 'running') {
                return unchanged(state)
            }
            return transition(state, BOARD)
        case 'pause':
            // The sheet only opens; an explicit Pause tool is paired by the
            // island with its own actions.pause() call — the reducer never
            // pauses. Keyboard-P reconciliation finds the game already paused.
            // While Help/Records is open the event is that sheet's own
            // auto-pause echo (or a game-initiated pause): the optional
            // sheet stays and keeps its autoPaused flag, so back still
            // resumes only a run this sheet paused.
            if (
                !ctx.pausable ||
                (ctx.status !== 'running' && ctx.status !== 'paused') ||
                state.sheet === 'help' ||
                state.sheet === 'records'
            ) {
                return unchanged(state)
            }
            return transition(state, PAUSE)
        case 'resume':
            // Only meaningful from the pause sheet.
            if (state.sheet !== 'pause') {
                return unchanged(state)
            }
            return leavePause(state, ctx)
        case 'openHelp':
        case 'openRecords':
            return openOptional(
                state,
                event.type === 'openHelp' ? 'help' : 'records',
                ctx
            )
        case 'back':
            // From the pause sheet a back behaves exactly like resume; from
            // Help/Records it returns to the origin, resuming only a run
            // that sheet auto-paused and that is still paused; from Start,
            // Results or no sheet it is a mandatory no-op.
            if (state.sheet === 'pause') {
                return leavePause(state, ctx)
            }
            if (state.sheet === 'help' || state.sheet === 'records') {
                return transition(
                    state,
                    state.origin === 'board'
                        ? BOARD
                        : ORIGIN_TARGETS[state.origin],
                    state.autoPaused && ctx.status === 'paused'
                        ? ['resume']
                        : []
                )
            }
            return unchanged(state)
        case 'finished':
            // Current-run completions only: ignore while Start is open (the
            // previous completion was already handled by playAgain/reset) or
            // while Results is already shown (late duplicates / save-status
            // replacements for the same run are not new completions).
            // Otherwise Results overrides any open optional sheet.
            if (
                ctx.status !== 'finished' ||
                state.sheet === 'results' ||
                state.sheet === 'start'
            ) {
                return unchanged(state)
            }
            return transition(state, RESULTS)
        case 'playAgain':
            if (state.sheet !== 'results') {
                return unchanged(state)
            }
            return transition(state, START)
        case 'reset':
            if (ctx.status !== 'idle') {
                return unchanged(state)
            }
            return transition(state, START)
    }
}

/**
 * Leaving the pause sheet returns to the board and resumes only a run that
 * is actually still paused — never a finished or already-running one.
 */
function leavePause(state: SheetState, ctx: SheetContext): SheetTransition {
    return transition(state, BOARD, ctx.status === 'paused' ? ['resume'] : [])
}

/**
 * Opening Help/Records. From Start/Pause/Results it records that sheet as
 * the return origin (a manually paused run stays paused); from the board a
 * running PAUSABLE game is auto-paused (a nonpausable game never pauses
 * implicitly — time continues); switching between Help and Records keeps
 * the origin and autoPaused flag and only swaps the sheet.
 */
function openOptional(
    state: SheetState,
    target: 'help' | 'records',
    ctx: SheetContext
): SheetTransition {
    if (state.sheet === 'help' || state.sheet === 'records') {
        return transition(state, {
            sheet: target,
            origin: state.origin,
            autoPaused: state.autoPaused,
        })
    }
    if (state.sheet !== null) {
        return transition(state, {
            sheet: target,
            origin: state.sheet,
            autoPaused: false,
        })
    }
    const autoPaused = ctx.pausable && ctx.status === 'running'
    return transition(
        state,
        { sheet: target, origin: 'board', autoPaused },
        autoPaused ? ['pause'] : []
    )
}

/**
 * Pure: the event implied by an actual session phase change
 * (undefined = none). Covers keyboard P and gameplay end.
 */
export function reconcilePhase(
    prev: GamePhase,
    next: GamePhase,
    state: SheetState
): SheetEvent | undefined {
    if (prev === next) {
        return undefined
    }
    switch (next) {
        case 'paused':
            return { type: 'pause' }
        case 'running':
            if (state.sheet === 'pause') {
                return { type: 'resume' }
            }
            // A run that started by any path other than the Start button
            // (idle/finished → running) must not leave Start covering live
            // play — that would also strand the later finished event.
            return state.sheet === 'start' ? { type: 'started' } : undefined
        case 'finished':
            return { type: 'finished' }
        case 'idle':
            return { type: 'reset' }
    }
}
