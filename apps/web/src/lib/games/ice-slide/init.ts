import { IceSlideGame } from '@cetus/games/ice-slide/game'
import {
    setupPixiJS,
    renderGrid,
    cleanup as rendererCleanup,
    swipeToDirection,
    keyToDirection,
    type RendererState,
} from './renderer'
import { saveGameScore } from '@/lib/services/scoreService'
import { isGameKeyBlocked } from '@/lib/keyboard'
import { GameID } from '@cetus/shared/games'
import type { ScoreSubmissionResult } from '@cetus/shared/scores'
import { createRunGuard } from '@cetus/games'
import {
    createIceSlideDailyRunDefinition,
    toIceSlideUtcDateKey,
} from '@cetus/games/ice-slide/daily'
import {
    createIceSlideExpeditionRunDefinition,
    createIceSlideExpeditionSeed,
    type IceSlideExpeditionRouteChoice,
} from '@cetus/games/ice-slide/expedition'
import {
    iceSlideScoreSubmission,
    type IceSlideScoreSubmission,
} from '@cetus/games/ice-slide/scoreSubmission'
import {
    cloneIceSlideRunDefinition,
    createCampaignRunDefinition,
    parseIceSlideDailyRunKey,
} from '@cetus/games/ice-slide/run'
import { isIceSlideObjectiveMode } from '@cetus/games/ice-slide/scoring'
import { ICE_SLIDE_OBJECTIVE_LABELS } from '@cetus/games/ice-slide/objectives'
import type {
    IceSlideCallbacks,
    IceSlidePlayableMode,
    IceSlideRunDefinition,
    IceSlideStageClearResult,
    IceSlideState,
} from '@cetus/games/ice-slide/types'

const runGuard = createRunGuard()

export const CELL_SIZE = 48

/**
 * Shared-HUD values the island renders from React state: the shell HUD's
 * four stats (HPA-1292 — Score/Level/Moves/Crystals; the elapsed clock and
 * sector name left the HUD with the legacy sidebar). Bespoke mode panels
 * stay imperative.
 */
export interface IceSlideHudSnapshot {
    score: number
    level: number
    moves: number
    crystals: number
}

/** The Results-sheet stats a finished run reports (HPA-1292). */
export interface IceSlideResultStats {
    levelsCleared: number
    stagesTotal: number
    movesVsPar: { moves: number; par: number }
    crystals: number
}

/**
 * How a run finished, for the page's React-owned Results sheet (the
 * Circuit Hacker outcome shape). Emitted once at the end — `saveStatus`
 * pending when the run's score was submitted, ABSENT on non-posting
 * completions (Daily early stop, zero-point finish) so the sheet renders
 * no save-status line — and re-emitted once per save settlement with the
 * SAME runToken, so the page can gate superseded runs by token (a late
 * settlement after replay refreshes Records without replacing the new
 * run). The outcome carries no side effects — persistence and reward
 * toasts stay owned by the saveGameScore path.
 */
export interface IceSlideRunOutcome {
    mode: IceSlidePlayableMode
    title: string
    completed: boolean
    score: number
    runToken: number
    saveStatus?: 'pending' | 'saved' | 'unconfirmed'
    saveCode?: ScoreSubmissionResult['code']
    resultStats: IceSlideResultStats
}

export interface IceSlideUICallbacks extends IceSlideCallbacks {
    onError?: (title: string, message: string) => void
    /** Replaces the deleted syncHud shared-span setText writers. */
    onHudSync?: (hud: IceSlideHudSnapshot) => void
    /**
     * The run finished (first emission, then once per save settlement).
     * Display-only; persistence stays inside saveGameScore.
     */
    onRunEnded?: (outcome: IceSlideRunOutcome) => void
}

export interface IceSlideHandle {
    start: (mode?: IceSlidePlayableMode) => Promise<void>
    playAgain: () => Promise<void>
    stop: () => void
    resetLevel: () => void
    chooseExpeditionRoute: (choice: IceSlideExpeditionRouteChoice) => boolean
    undo: () => boolean
    cleanup: () => void
    getGame: () => IceSlideGame | null
    /** Re-issues the finished run's summaries (R21: they are Results-sheet
     * content and mount after the finish-time writes land). */
    refreshRunSummaries: () => void
}

function setText(id: string, value: string): void {
    const el = document.getElementById(id)
    if (el) {
        el.textContent = value
    }
}

function setVisible(id: string, visible: boolean): void {
    const el = document.getElementById(id)
    if (el) {
        el.classList.toggle('hidden', !visible)
    }
}

function formatTime(seconds: number): string {
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${m}:${s.toString().padStart(2, '0')}`
}

function nextUtcDateKey(dateKey: string): string {
    const [year, month, day] = dateKey.split('-').map(Number)
    return toIceSlideUtcDateKey(new Date(Date.UTC(year, month - 1, day + 1)))
}

function starCopy(label: string, earned: boolean): string {
    return `${earned ? '✓' : '—'} ${label}`
}

function formatBonusRows(
    bonuses: IceSlideStageClearResult['stars']['bonuses']
): string {
    return bonuses.length === 0
        ? '— Bonus'
        : bonuses
              .map((bonus, index) =>
                  starCopy(
                      `${index === 0 ? 'Bonus' : 'Risk Bonus'}: ${ICE_SLIDE_OBJECTIVE_LABELS[bonus.id]}`,
                      bonus.earned
                  )
              )
              .join(' · ')
}

export async function initializeIceSlide(
    container: HTMLElement,
    callbacks: IceSlideUICallbacks
): Promise<IceSlideHandle> {
    let game: IceSlideGame | null = null
    let renderer: RendererState | null = null
    let renderedRows = 0
    let renderedCols = 0
    let pointerStart: { x: number; y: number } | null = null
    let inputLocked = false
    let currentMode: IceSlidePlayableMode = 'campaign'
    let dailyDateKey: string | null = null
    let retryRun: IceSlideRunDefinition | null = null
    let activeRun: IceSlideRunDefinition | null = null
    let movesAtCurrentStageStart = 0
    // The winning stage-clear result of the finished run (run-final stars
    // source); re-populated by refreshRunSummaries for the Results sheet.
    let finalStageResult: IceSlideStageClearResult | null = null
    runGuard.next()

    const pointerHandlers: {
        down: ((e: PointerEvent) => void) | null
        up: ((e: PointerEvent) => void) | null
    } = { down: null, up: null }

    const keyboardHandler = {
        keydown: null as ((e: KeyboardEvent) => void) | null,
    }

    const continueHandler = (): void => {
        if (!inputLocked) {
            return
        }
        const pending = game?.getState().pendingRouteChoiceAfterStage
        setVisible('stage-clear-overlay', false)
        if (pending !== null) {
            setVisible('expedition-route-choice-overlay', true)
            document.getElementById('expedition-safe-btn')?.focus()
            return
        }

        inputLocked = false
        render()
        syncHud()
    }

    // Bespoke control wiring (Signal Switch gate precedent, HPA-393): the
    // stage-clear continue button and the expedition route/undo buttons
    // render as static island markup WITHOUT React onClick, so the
    // initializer owns their listeners (React suppresses onClick for
    // elements whose props say disabled — the undo button is imperatively
    // enabled by syncExpeditionMeta). Tracked so cleanup detaches them.
    const trackedListeners: Array<{
        target: EventTarget
        type: string
        handler: EventListener
    }> = []

    const listen = (
        target: EventTarget | null,
        type: string,
        handler: EventListener
    ): void => {
        if (!target) {
            return
        }
        target.addEventListener(type, handler)
        trackedListeners.push({ target, type, handler })
    }

    const hideStageClear = (): void => {
        inputLocked = false
        setVisible('stage-clear-overlay', false)
    }

    const hideRouteChoice = (): void => {
        setVisible('expedition-route-choice-overlay', false)
    }

    const hideRunFinalStageResult = (): void => {
        setVisible('run-final-stage-result', false)
    }

    const teardownRenderer = (): void => {
        if (renderer) {
            if (pointerHandlers.down) {
                renderer.app.canvas.removeEventListener(
                    'pointerdown',
                    pointerHandlers.down
                )
            }
            if (pointerHandlers.up) {
                renderer.app.canvas.removeEventListener(
                    'pointerup',
                    pointerHandlers.up
                )
            }
            rendererCleanup(renderer)
            renderer = null
        }
        if (keyboardHandler.keydown) {
            window.removeEventListener('keydown', keyboardHandler.keydown)
        }
        pointerHandlers.down = null
        pointerHandlers.up = null
        keyboardHandler.keydown = null
        pointerStart = null
        renderedRows = 0
        renderedCols = 0
        while (container.firstChild) {
            container.removeChild(container.firstChild)
        }
    }

    const failRun = (error: unknown): void => {
        runGuard.next()
        game?.destroy()
        game = null
        teardownRenderer()
        retryRun = null
        activeRun = null
        finalStageResult = null
        currentMode = 'campaign'
        dailyDateKey = null
        hideStageClear()
        hideRouteChoice()
        hideRunFinalStageResult()
        setVisible('daily-meta', false)
        setVisible('expedition-meta', false)
        setVisible('expedition-summary', false)
        callbacks.onError?.(
            'Ice Slide Error',
            error instanceof Error ? error.message : String(error)
        )
    }

    const render = (): void => {
        if (renderer && game) {
            renderGrid(renderer, game.getState())
        }
    }

    const populateObjectiveHud = (
        state: IceSlideState,
        prefix: string
    ): void => {
        setText(`${prefix}-objective-clear`, 'Clear the stage')
        setText(
            `${prefix}-objective-efficient`,
            `Efficient: ${state.parMoves} moves or fewer`
        )
        const objectiveCopy = state.objectiveIds
            .map(id => ICE_SLIDE_OBJECTIVE_LABELS[id])
            .join(' · ')
        setText(
            `${prefix}-objective-bonus`,
            objectiveCopy ? `Bonus: ${objectiveCopy}` : 'Bonus: —'
        )
    }

    const syncHud = (): void => {
        if (!game) {
            setVisible('daily-meta', false)
            setVisible('expedition-meta', false)
            setText('expedition-undo-btn', 'Undo (0)')
            const undoButton = document.getElementById(
                'expedition-undo-btn'
            ) as HTMLButtonElement | null
            if (undoButton) {
                undoButton.disabled = true
            }
            return
        }
        const state = game.getState()
        const undoButton = document.getElementById(
            'expedition-undo-btn'
        ) as HTMLButtonElement | null
        if (undoButton) {
            undoButton.textContent = `Undo (${state.undoChargesAvailable})`
            undoButton.disabled = !game.canUndo()
        }
        callbacks.onHudSync?.({
            score: state.score,
            level: state.levelIndex + 1,
            moves: state.moves,
            crystals: state.crystalsCollected,
        })

        const isDaily = state.mode === 'daily'
        const isExpedition = state.mode === 'expedition'
        setVisible('daily-meta', isDaily)
        setVisible('expedition-meta', isExpedition)
        if (isDaily) {
            const capturedDateKey =
                dailyDateKey ??
                parseIceSlideDailyRunKey(state.runKey)?.dateKey ??
                ''
            setText('daily-date', capturedDateKey)
            if (capturedDateKey) {
                setText(
                    'daily-reset',
                    `Resets at 00:00 UTC ${nextUtcDateKey(capturedDateKey)}`
                )
            }
            setText(
                'daily-stage-progress',
                `Stage ${state.levelIndex + 1} / ${state.stagesTotal}`
            )
            populateObjectiveHud(state, 'daily')
            return
        }
        if (!isExpedition) {
            return
        }

        const seed = retryRun?.seed ?? '—'
        const tier = activeRun?.stages[state.levelIndex]?.difficulty

        setText('expedition-seed', seed)
        setText(
            'expedition-stage-progress',
            `Stage ${state.levelIndex + 1} / ${state.stagesTotal}` +
                (tier ? ` · ${tier.toUpperCase()}` : '')
        )
        setText(
            'expedition-stars',
            `Stars ${state.starsEarned} / ${state.starsPossible}`
        )
        setText(
            'expedition-attempts',
            `Falls ${state.falls} · Resets ${state.resets}`
        )
        populateObjectiveHud(state, 'expedition')
    }

    const populateStageClear = (result: IceSlideStageClearResult): void => {
        setText('stage-clear-title', `Stage ${result.stageNumber} clear`)
        setText('stage-clear-score', `+${result.scoreGained}`)
        setText('stage-clear-clear', starCopy('Clear', result.stars.clear))
        setText(
            'stage-clear-efficient',
            starCopy('Efficient', result.stars.efficient)
        )
        setText('stage-clear-bonus', formatBonusRows(result.stars.bonuses))
        setVisible('stage-clear-overlay', true)
        document.getElementById('stage-clear-continue-btn')?.focus()
    }

    const populateFinalStageResult = (
        result: IceSlideStageClearResult
    ): void => {
        finalStageResult = result
        setText(
            'run-final-heading',
            game?.getState().mode === 'expedition'
                ? 'Expedition stars'
                : 'Daily stars'
        )
        setText('run-final-clear', starCopy('Clear', result.stars.clear))
        setText(
            'run-final-efficient',
            starCopy('Efficient', result.stars.efficient)
        )
        setText('run-final-bonus', formatBonusRows(result.stars.bonuses))
        setVisible('run-final-stage-result', true)
    }

    const populateExpeditionSummary = (): void => {
        if (!game || game.getState().mode !== 'expedition') {
            setVisible('expedition-summary', false)
            return
        }

        const data = game.getGameData()
        setText('expedition-summary-seed', retryRun?.seed ?? '—')
        setText(
            'expedition-summary-progress',
            `${data.levelsCleared} / ${data.stagesTotal} stages`
        )
        setText(
            'expedition-summary-stars',
            `${data.starsEarned} / ${data.starsPossible} stars`
        )
        setText('expedition-summary-moves', String(data.totalMoves))
        setText('expedition-summary-crystals', String(data.crystalsCollected))
        setText(
            'expedition-summary-attempts',
            `Falls ${data.falls} · Resets ${data.resets}`
        )
        setText('expedition-summary-time', formatTime(data.elapsedSeconds))
        setVisible('expedition-summary', true)
    }

    /**
     * One shared finish path: emit the run outcome (pending when the
     * score will be submitted, absent otherwise) and fire the save. The
     * settlement re-emits the SAME outcome with the SAME runToken plus
     * the final save status — the page gates it (status replacement for
     * the displayed run, records-only refresh for a superseded one).
     */
    const finishRun = (
        title: string,
        completed: boolean,
        submission: IceSlideScoreSubmission | null
    ): void => {
        if (!game) {
            /* c8 ignore start -- defensive: finishRun only fires from the
               live game's onWin or the handle's stop(), which returns early
               when the game is gone (no await between them and here) */
            return
            /* c8 ignore stop */
        }
        const data = game.getGameData()
        const completedPar =
            activeRun?.stages
                .slice(0, data.levelsCleared)
                .reduce((sum, stage) => sum + stage.parMoves, 0) ?? 0
        const currentStagePar =
            data.totalMoves > movesAtCurrentStageStart
                ? (activeRun?.stages[data.levelsCleared]?.parMoves ?? 0)
                : 0
        const outcome: IceSlideRunOutcome = {
            mode: data.mode,
            title,
            completed,
            score: game.getState().score,
            runToken: runGuard.current(),
            resultStats: {
                levelsCleared: data.levelsCleared,
                stagesTotal: data.stagesTotal,
                movesVsPar: {
                    moves: data.totalMoves,
                    par: completedPar + currentStagePar,
                },
                crystals: data.crystalsCollected,
            },
            ...(submission ? { saveStatus: 'pending' as const } : {}),
        }
        callbacks.onRunEnded?.(outcome)
        if (submission) {
            // Awaited like Satellite Sync (O3): a `void`ed call cannot
            // catch an async rejection — the try/catch below only works
            // because the promise is awaited.
            void saveSubmission(submission, outcome)
        }
    }

    const saveSubmission = async (
        submission: IceSlideScoreSubmission,
        base: IceSlideRunOutcome
    ): Promise<void> => {
        const runId = runGuard.current()
        const isStale = () => runGuard.isStale(runId)
        const gameData = submission.gameData
        const settled = (
            saveStatus: 'saved' | 'unconfirmed',
            saveCode?: ScoreSubmissionResult['code']
        ): void => {
            callbacks.onRunEnded?.({
                ...base,
                saveStatus,
                ...(saveCode ? { saveCode } : {}),
            })
        }
        try {
            await saveGameScore(
                GameID.ICE_SLIDE,
                submission.score,
                result => {
                    if (result.newAchievements?.length) {
                        window.dispatchEvent(
                            new CustomEvent('achievementsEarned', {
                                detail: {
                                    achievementIds: result.newAchievements,
                                },
                            })
                        )
                    }
                    settled('saved')
                },
                (_error, result) => {
                    // Save failures stay inline in Results (HPA-1292):
                    // the public failure code — UNAUTHENTICATED included,
                    // the shell renders its sign-in prompt — rides along;
                    // there is no second banner path.
                    settled('unconfirmed', result?.code)
                },
                gameData,
                {
                    isStale,
                    ...(submission.context
                        ? { context: submission.context }
                        : {}),
                    // Superseded settlement: the stale guard keeps the
                    // rewards above suppressed, but the outcome still
                    // reaches the page (old runToken) so its records
                    // lifecycle can retire/refresh — the page gates it
                    // away from Results.
                    onStaleSettled: ({ success, result }) => {
                        settled(success ? 'saved' : 'unconfirmed', result?.code)
                    },
                }
            )
        } catch {
            // saveGameScore threw or rejected: unconfirmed without a code
            // (a throw carries no transport result).
            settled('unconfirmed')
        }
    }

    /** The ONE shared score decision (see `iceSlideScoreSubmission`). */
    const policyFor = (
        score: number,
        reason: 'win' | 'stop',
        wasPlaying: boolean
    ): IceSlideScoreSubmission | null =>
        game
            ? iceSlideScoreSubmission({
                  score,
                  gameData: game.getGameData(),
                  reason,
                  wasPlaying,
              })
            : null

    const canAcceptMove = (): boolean =>
        !!game && game.getState().status === 'playing' && !inputLocked

    const wireInput = (): void => {
        if (!renderer || !game) {
            return
        }

        pointerHandlers.down = (event: PointerEvent) => {
            if (!canAcceptMove()) {
                pointerStart = null
                return
            }
            pointerStart = { x: event.clientX, y: event.clientY }
        }
        pointerHandlers.up = (event: PointerEvent) => {
            if (!pointerStart || !game || !canAcceptMove()) {
                pointerStart = null
                return
            }
            const dx = event.clientX - pointerStart.x
            const dy = event.clientY - pointerStart.y
            pointerStart = null
            const direction = swipeToDirection(dx, dy)
            if (direction) {
                // Ownership token: a superseded move's late rejection must
                // not fail a newer run (I4).
                const runToken = runGuard.current()
                game.move(direction)
                void afterMove(runToken).catch(error => {
                    if (!runGuard.isStale(runToken)) {
                        failRun(error)
                    }
                })
            }
        }

        renderer.app.canvas.addEventListener(
            'pointerdown',
            pointerHandlers.down
        )
        renderer.app.canvas.addEventListener('pointerup', pointerHandlers.up)

        keyboardHandler.keydown = (event: KeyboardEvent) => {
            // Modal keyboard guard: an open sheet/reward dialog owns the
            // keyboard — arrows must not steer the board beneath it.
            if (isGameKeyBlocked(event)) {
                return
            }
            if (!game || !canAcceptMove()) {
                return
            }
            const direction = keyToDirection(event.key)
            if (!direction) {
                return
            }
            event.preventDefault()
            // Ownership token: a superseded move's late rejection must
            // not fail a newer run (I4).
            const runToken = runGuard.current()
            game.move(direction)
            void afterMove(runToken).catch(error => {
                if (!runGuard.isStale(runToken)) {
                    failRun(error)
                }
            })
        }
        window.addEventListener('keydown', keyboardHandler.keydown)
    }

    const ensureRenderer = async (
        rows: number,
        cols: number
    ): Promise<void> => {
        if (renderer && renderedRows === rows && renderedCols === cols) {
            return
        }
        const runToken = runGuard.current()
        teardownRenderer()
        const nextRenderer = await setupPixiJS(container, rows, cols, CELL_SIZE)
        if (runGuard.isStale(runToken)) {
            rendererCleanup(nextRenderer)
            return
        }
        renderer = nextRenderer
        renderedRows = rows
        renderedCols = cols
        wireInput()
    }

    const afterMove = async (runToken: number): Promise<void> => {
        if (!game) {
            return
        }
        const state = game.getState()
        if (state.status === 'playing') {
            await ensureRenderer(state.rows, state.cols)
            if (runGuard.isStale(runToken)) {
                return
            }
        }
        render()
        syncHud()
    }

    const startRun = async (run?: IceSlideRunDefinition): Promise<void> => {
        runGuard.next()
        teardownRenderer()
        game?.destroy()
        hideStageClear()
        hideRouteChoice()
        hideRunFinalStageResult()
        setVisible('expedition-summary', false)
        // The Results par math needs the ACTUAL run: Campaign materializes
        // its run definition here (leaving it to the game's internal clone
        // would leave activeRun null and the Results par at 0).
        const resolvedRun = run ?? createCampaignRunDefinition()
        activeRun = resolvedRun
        currentMode = resolvedRun.mode
        dailyDateKey =
            resolvedRun.mode === 'daily'
                ? (parseIceSlideDailyRunKey(resolvedRun.runKey)?.dateKey ??
                  null)
                : null
        finalStageResult = null
        movesAtCurrentStageStart = 0

        game = new IceSlideGame({
            onGameStart: () => {
                callbacks.onGameStart()
                syncHud()
            },
            onMove: info => {
                callbacks.onMove(info)
            },
            onCrystal: total => {
                callbacks.onCrystal(total)
            },
            onLevelClear: result => {
                if (game) {
                    movesAtCurrentStageStart = game.getState().moves
                }
                callbacks.onLevelClear(result)
                if (!game || !isIceSlideObjectiveMode(game.getState().mode)) {
                    return
                }
                if (game.getState().status === 'playing') {
                    inputLocked = true
                    populateStageClear(result)
                } else if (game.getState().status === 'won') {
                    populateFinalStageResult(result)
                }
            },
            onHazard: () => {
                callbacks.onHazard()
            },
            onScoreUpdate: (score: number) => {
                callbacks.onScoreUpdate(score)
            },
            onTimeUpdate: (seconds: number) => {
                callbacks.onTimeUpdate(seconds)
            },
            onWin: finalScore => {
                callbacks.onWin(finalScore)
                hideStageClear()
                hideRouteChoice()
                finishRun(
                    'MISSION COMPLETE!',
                    true,
                    policyFor(finalScore, 'win', false)
                )
                syncHud()
                populateExpeditionSummary()
            },
        })

        game.start(resolvedRun)
        const state = game.getState()
        const token = runGuard.current()
        try {
            await ensureRenderer(state.rows, state.cols)
            // A cleanup or superseding start while the setup was pending
            // disposed this run — do not touch the board further (I4).
            if (runGuard.isStale(token)) {
                return
            }
            render()
            syncHud()
        } catch (error) {
            // A stale setup's REJECTION belongs to a disposed run too —
            // the newer start owns the board and must not be failed by it
            // (I4). The stale error still surfaces to this call's caller.
            if (!runGuard.isStale(token)) {
                failRun(error)
            }
            throw error
        }
    }

    const handle: IceSlideHandle = {
        start: async (mode = 'campaign') => {
            if (mode === 'daily') {
                let run: IceSlideRunDefinition
                try {
                    const dateKey = toIceSlideUtcDateKey(new Date())
                    run = createIceSlideDailyRunDefinition(dateKey)
                    retryRun = cloneIceSlideRunDefinition(run)
                    dailyDateKey = dateKey
                    currentMode = 'daily'
                } catch (error) {
                    failRun(error)
                    throw error
                }
                await startRun(run)
                return
            }
            if (mode === 'expedition') {
                let run: IceSlideRunDefinition
                try {
                    const seed = createIceSlideExpeditionSeed()
                    run = createIceSlideExpeditionRunDefinition(seed, {
                        onFallback: info => {
                            if (import.meta.env.DEV) {
                                // eslint-disable-next-line no-console
                                console.warn(
                                    'Ice Slide Expedition generation fallback',
                                    info
                                )
                            }
                        },
                    })
                    retryRun = cloneIceSlideRunDefinition(run)
                } catch (error) {
                    failRun(error)
                    throw error
                }
                await startRun(run)
                return
            }
            currentMode = 'campaign'
            retryRun = null
            await startRun()
        },

        playAgain: async () => {
            if (isIceSlideObjectiveMode(currentMode)) {
                if (!retryRun) {
                    const error = new Error(
                        'Ice Slide retry run is unavailable'
                    )
                    failRun(error)
                    throw error
                }
                const run = cloneIceSlideRunDefinition(retryRun)
                dailyDateKey =
                    run.mode === 'daily'
                        ? (parseIceSlideDailyRunKey(run.runKey)?.dateKey ??
                          null)
                        : null
                await startRun(run)
                return
            }

            await startRun()
        },

        stop: () => {
            hideRouteChoice()
            if (!game) {
                return
            }
            const { status, score, mode } = game.getState()
            const wasPlaying = status === 'playing'
            const submission = policyFor(score, 'stop', wasPlaying)
            if (mode === 'expedition') {
                if (!wasPlaying) {
                    return
                }
                hideStageClear()
                game.stop()
                finishRun('RUN ENDED', false, submission)
                syncHud()
                populateExpeditionSummary()
                return
            }

            if (mode === 'daily') {
                if (!wasPlaying) {
                    return
                }
                hideStageClear()
                game.stop()
                // A Daily early stop never submits (see
                // iceSlideScoreSubmission): the outcome carries no save
                // status and the sheet renders no save-status line.
                finishRun('RUN ENDED', false, null)
                syncHud()
                return
            }

            game.stop()
            // Spec decision 5: a previously PLAYING Campaign run always
            // reports its finish locally — a zero-point stop has no
            // submission but still renders Results (no save-status line).
            if (wasPlaying) {
                finishRun('RUN ENDED', false, submission)
            }
        },

        resetLevel: () => {
            if (!game || !canAcceptMove()) {
                return
            }
            game.resetLevel()
            render()
            syncHud()
        },

        chooseExpeditionRoute: choice => {
            if (!game || !inputLocked || !game.chooseExpeditionRoute(choice)) {
                return false
            }
            hideRouteChoice()
            inputLocked = false
            render()
            syncHud()
            return true
        },

        undo: () => {
            if (!game || !game.undo()) {
                return false
            }
            render()
            syncHud()
            return true
        },

        cleanup: () => {
            runGuard.next()
            game?.destroy()
            game = null
            hideStageClear()
            hideRouteChoice()
            hideRunFinalStageResult()
            finalStageResult = null
            setVisible('daily-meta', false)
            setVisible('expedition-meta', false)
            setVisible('expedition-summary', false)
            teardownRenderer()
            for (const { target, type, handler } of trackedListeners) {
                target.removeEventListener(type, handler)
            }
            trackedListeners.length = 0
            const debugWindow = window as Window & {
                iceSlideGame?: IceSlideHandle
            }
            if (debugWindow.iceSlideGame === handle) {
                delete debugWindow.iceSlideGame
            }
        },

        getGame: () => game,

        refreshRunSummaries: () => {
            // R21: the Results sheet mounts after the finish-time summary
            // writes (which land while the nodes do not exist yet), so the
            // page re-issues them once the sheet content exists.
            if (finalStageResult) {
                populateFinalStageResult(finalStageResult)
            }
            populateExpeditionSummary()
        },
    }

    ;(window as Window & { iceSlideGame?: IceSlideHandle }).iceSlideGame =
        handle
    listen(
        document.getElementById('stage-clear-continue-btn'),
        'click',
        continueHandler
    )
    listen(document.getElementById('expedition-safe-btn'), 'click', () => {
        handle.chooseExpeditionRoute('safe')
    })
    listen(document.getElementById('expedition-risk-btn'), 'click', () => {
        handle.chooseExpeditionRoute('risky')
    })
    listen(document.getElementById('expedition-undo-btn'), 'click', () => {
        handle.undo()
    })
    return handle
}
