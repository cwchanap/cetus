import {
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type RefObject,
} from 'react'
import {
    createBaseGameSession,
    useGameSession,
    type GameSession,
    type GameSessionActions,
    type GameSessionCapabilities,
    type GameSessionResult,
    type GameSessionSnapshot,
} from '@cetus/app-core'
import type { BaseGame, BaseGameState } from '@cetus/games'
import type { GameID } from '@cetus/shared/games'
import { useGameSheets } from './useGameSheets'
import type { SheetEvent, SheetState } from './sheetState'
import { useRunRecords, type UseRunRecordsResult } from './useRunRecords'

/**
 * The initializer-result members the shared screen lifecycle drives
 * directly. Every game's initFramework returns a richer handle (game
 * renderer access, game-specific controls); TInit carries the concrete
 * shape and the screen reaches its extra members through the returned
 * `init` ref.
 */
export interface BaseGameScreenInit {
    game: BaseGame
    cleanup: () => void
    /** Optional: only screens with a pre-shell End Game action provide it. */
    endGame?: () => Promise<void>
    /**
     * Wired by the hook from the session it creates (never by
     * initFramework, which cannot know the session): read-only finished
     * result for the E2E debug handle — a detached clone per call.
     */
    getResult?: () => GameSessionResult | null
}

export interface UseBaseGameScreenOptions<
    TInit extends BaseGameScreenInit,
    TProjected,
> {
    gameId: GameID
    signedIn: boolean
    /** Stable idle snapshot so SSR markup matches the legacy route. */
    idleSnapshot: GameSessionSnapshot<TProjected>
    /** Fresh projector per mount attempt (projectors cache state). */
    createProjector: () => (state: BaseGameState) => TProjected
    /**
     * Loads the browser initializer — the dynamic import stays in the
     * screen for code splitting — and returns its mount function.
     */
    importInit: () => Promise<
        (container: HTMLElement) => Promise<TInit | undefined>
    >
    /** `window.<game>Game` debug-handle key (E2E contract). */
    windowKey: string
}

export interface UseBaseGameScreenResult<
    TInit extends BaseGameScreenInit,
    TProjected,
> {
    /** The shell's board host — pass as StandardGameShell boardHostRef. */
    boardRef: RefObject<HTMLDivElement | null>
    /** The mounted game (null before init resolves): start gating, docks. */
    game: TInit['game'] | null
    /** Full init handle for game-specific members (difficulty, mode). */
    init: RefObject<TInit | null>
    snapshot: GameSessionSnapshot<TProjected>
    actions: GameSessionActions
    capabilities: GameSessionCapabilities
    /** Sheet reducer state (useGameSheets composition). */
    sheetState: SheetState
    /** Sheet event dispatcher. */
    send: (event: SheetEvent) => void
    /** Shared run-records lifecycle (useRunRecords composition). */
    records: UseRunRecordsResult
    /** Fatal init failure — surfaced through the Start sheet. */
    initError: boolean
    /** Start-sheet error for a thrown actions.start() (retryable in place). */
    startError: boolean
    /** Re-runs the mount effect (Retry). */
    retryInit: () => void
    handleStart: () => void
    handleRestart: () => void
    handleEndGame: () => void
}

// SSR-rendered then hydrated: useLayoutEffect warns during SSR, so fall
// back to useEffect on the server (as in StandardGameShell).
const useIsomorphicLayoutEffect =
    typeof window !== 'undefined' ? useLayoutEffect : useEffect

/**
 * The game-agnostic BaseGame screen lifecycle shared by the standard
 * game shell islands (HPA-1292), extracted from SnakeScreen and
 * MineGridScreen: dynamic-import mount effect with a retry counter, the
 * `window.<game>Game` debug handle plus its `getResult` clone-per-call
 * accessor, the `useGameSheets` + `useRunRecords` composition, the S2
 * accepted-start guard and the `handleStart` / `handleRestart` /
 * `handleEndGame` handlers. The screen stays the owner of everything
 * game-specific (projector state shape, HUD, dock, sheets, help copy,
 * difficulty).
 */
export function useBaseGameScreen<TInit extends BaseGameScreenInit, TProjected>(
    options: UseBaseGameScreenOptions<TInit, TProjected>
): UseBaseGameScreenResult<TInit, TProjected> {
    const { gameId, signedIn, idleSnapshot, createProjector } = options
    const boardRef = useRef<HTMLDivElement>(null)
    const initRef = useRef<TInit | null>(null)
    const [session, setSession] = useState<GameSession<TProjected> | null>(null)
    const [initError, setInitError] = useState(false)
    // Start-sheet error for a thrown actions.start() (retryable in place).
    const [startError, setStartError] = useState(false)
    // S2: true between an accepted start and the next Start-sheet render.
    const startAcceptedRef = useRef(false)
    // Re-running the mount effect re-runs initialization (Retry).
    const [initAttempt, setInitAttempt] = useState(0)
    const { snapshot, actions, capabilities } = useGameSession(
        session,
        idleSnapshot
    )

    // The mount options are constant per screen mount (a dynamic import
    // dispatch and a module-level projector factory), so the effect — like
    // the screens it was extracted from — re-runs on the retry counter
    // only, reading `importInit`/`windowKey`/`createProjector` from the
    // closure of the render that scheduled it (always the latest at
    // effect-run time).
    useEffect(() => {
        let disposed = false
        let createdSession: GameSession<TProjected> | null = null
        let init: TInit | null = null

        const mount = async () => {
            const container = boardRef.current
            if (!container) {
                /* c8 ignore start -- defensive: the shell always renders
                   the board host, so the ref is set before this effect runs */
                return
                /* c8 ignore stop */
            }
            try {
                const initGame = await options.importInit()
                if (disposed) {
                    return
                }
                const result = await initGame(container)
                if (disposed) {
                    result?.cleanup()
                    return
                }
                if (!result) {
                    // Fatal renderer failure — surfaced through the Start sheet.
                    setInitError(true)
                    return
                }
                init = result
                createdSession = createBaseGameSession(
                    result.game,
                    createProjector()
                )
                // Publish the usable game only after the session exists: a
                // projector or session failure must leave `game` null so the
                // Start gate stays closed (a non-null game with no session
                // could only dismiss the Start sheet as a no-op). The local
                // `init` above still tears the mounted renderer down.
                initRef.current = result
                // E2E accessor (documented on the game's InitResult): the session
                // adapter owns the finished result, so the read-only getter is
                // attached here, from the session this hook created. Detached
                // clone per call (nested stats included): a debug caller must
                // not mutate what the app reads.
                result.getResult = () => {
                    const finished =
                        createdSession?.getCachedSnapshot().result ?? null
                    return finished ? structuredClone(finished) : null
                }
                ;(window as unknown as Record<string, unknown>)[
                    options.windowKey
                ] = result
                setSession(createdSession)
            } catch {
                createdSession?.dispose()
                createdSession = null
                init?.cleanup()
                init = null
                if (!disposed) {
                    setInitError(true)
                }
            }
        }
        void mount()

        return () => {
            disposed = true
            createdSession?.dispose()
            init?.cleanup()
            initRef.current = null
            const debugHandle = (window as unknown as Record<string, unknown>)[
                options.windowKey
            ]
            if (debugHandle === init) {
                delete (window as unknown as Record<string, unknown>)[
                    options.windowKey
                ]
            }
        }
    }, [initAttempt])

    const { state: sheetState, send } = useGameSheets({
        status: snapshot.status,
        pausable: capabilities.pausable,
        pause: () => actions.pause(),
        resume: () => actions.resume(),
    })

    // Shared run-records lifecycle (HPA-1293): private best + public
    // leaderboard fetches, the pre-run baseline, save-settlement tracking,
    // the pending-save stale mark and the Start "best or —" freshness
    // verdict all live in the hook — the screen only maps its game identity
    // and sheet state onto it.
    const records = useRunRecords({
        gameId,
        signedIn,
        recordsOpen: sheetState.sheet === 'records',
        result: snapshot.result,
        game: initRef.current?.game ?? null,
    })

    // Start and Retry share one sequence — captureBaseline → reset → start
    // → `started` (C2). The reset is UNCONDITIONAL before EVERY start
    // attempt, not only after a failed one: a thrown start can leave a
    // half-started run (BaseGame marks it active before the step that
    // throws — e.g. the timer start — and the failure may emit no event, so
    // the session's cached snapshot still reports idle and cannot be
    // probed); reset() on an already-idle game is a harmless no-op (it
    // recreates the initial state and re-emits idle). Retry and the initial
    // start share one catch, so a throwing reset cannot escape before the
    // error is set — the sheet keeps its actionable Retry. `started` is
    // sent only once the run is actually running.
    const handleStart = () => {
        // S2: one accepted start per attempt. Two Start activations can land
        // on the still-mounted Start button inside one batch (before the
        // sheet-close commit), and without this guard the second would reset
        // and start the just-started run AGAIN. A THROWN start never sets the
        // guard (Retry must keep working); it re-arms whenever the Start sheet
        // renders again (play again / restart), see the effect below.
        if (!initRef.current || startAcceptedRef.current) {
            return
        }
        // The records hook snapshots the pre-run best from its freshness
        // verdict; the value is computed here, BEFORE the run begins.
        records.captureBaseline()
        try {
            actions.reset()
            actions.start()
        } catch {
            // A start that threw after partially activating the game (timer
            // already running, game marked active) must not leave a broken run
            // playing behind the Start sheet. Reset best-effort; the next
            // attempt's leading reset remains the recovery path.
            try {
                actions.reset()
            } catch {
                // Best-effort only — the next attempt leads with reset.
            }
            setStartError(true)
            return
        }
        startAcceptedRef.current = true
        setStartError(false)
        send({ type: 'started' })
    }
    // Restart (Pause) and Play again (Results): reset to the Start sheet —
    // never a silent auto-start. Resetting while the save is still pending
    // tracks it inside the records hook first (the superseded run's late
    // result is dropped, so its settle event never reaches the session
    // snapshot).
    const handleRestart = () => {
        setStartError(false)
        records.trackPendingSave()
        actions.reset()
        send({ type: 'playAgain' })
    }
    // The pre-shell End Game action, preserved: it ends the run through the
    // game so Results arrives via the real finished transition. Initializers
    // with a pre-shell end provide `endGame`; the others (e.g. Quick Math
    // exposes only `game` + `cleanup`) fall back to the BaseGame's own end.
    const handleEndGame = () => {
        const init = initRef.current
        if (!init) {
            /* c8 ignore start -- defensive: End Game is only reachable from
               the Pause/Results sheets, which exist only for a mounted run */
            return
            /* c8 ignore stop */
        }
        if (init.endGame) {
            void init.endGame()
        } else {
            void init.game.end()
        }
    }
    const retryInit = () => {
        setInitError(false)
        setInitAttempt(attempt => attempt + 1)
    }

    const sheet = sheetState.sheet
    // S2: the accepted-start guard re-arms whenever the Start sheet renders
    // again (initial mount, play again / restart). The pre-commit double
    // click never passes through a render, so the guard still holds there.
    useIsomorphicLayoutEffect(() => {
        if (sheet === 'start') {
            startAcceptedRef.current = false
        }
    }, [sheet])

    return {
        boardRef,
        game: initRef.current?.game ?? null,
        init: initRef,
        snapshot,
        actions,
        capabilities,
        sheetState,
        send,
        records,
        initError,
        startError,
        retryInit,
        handleStart,
        handleRestart,
        handleEndGame,
    }
}
