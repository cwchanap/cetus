import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/services/scoreService', () => ({
    submitScore: vi
        .fn()
        .mockResolvedValue({ success: true, newAchievements: [] }),
    saveGameScore: vi.fn(),
}))

const swipeToDirection = vi.fn(
    (_dx: number, _dy: number) => null as 'N' | 'E' | 'S' | 'W' | null
)
const keyToDirection = vi.fn((key: string) => {
    if (key === 'ArrowDown' || key === 's') {
        return 'S' as const
    }
    if (key === 'ArrowUp' || key === 'w') {
        return 'N' as const
    }
    if (key === 'ArrowLeft' || key === 'a') {
        return 'W' as const
    }
    if (key === 'ArrowRight' || key === 'd') {
        return 'E' as const
    }
    return null
})

vi.mock('./renderer', () => ({
    setupPixiJS: vi.fn(async () => ({
        app: {
            canvas: document.createElement('canvas'),
            renderer: { resolution: 1 },
            destroy: vi.fn(),
        },
        gridGraphic: { clear: vi.fn(), destroy: vi.fn() },
        cellSize: 48,
    })),
    renderGrid: vi.fn(),
    cleanup: vi.fn(),
    swipeToDirection: (...args: unknown[]) =>
        swipeToDirection(...(args as [number, number])),
    keyToDirection: (...args: unknown[]) =>
        keyToDirection(...(args as [string])),
}))

vi.mock('@cetus/games/ice-slide/daily', async () => {
    const actual = await vi.importActual<
        typeof import('@cetus/games/ice-slide/daily')
    >('@cetus/games/ice-slide/daily')
    return {
        ...actual,
        createIceSlideDailyRunDefinition: vi.fn(
            actual.createIceSlideDailyRunDefinition
        ),
    }
})

vi.mock('@cetus/games/ice-slide/expedition', async () => {
    const actual = await vi.importActual<
        typeof import('@cetus/games/ice-slide/expedition')
    >('@cetus/games/ice-slide/expedition')
    return {
        ...actual,
        createIceSlideExpeditionRunDefinition: vi.fn(
            actual.createIceSlideExpeditionRunDefinition
        ),
        createIceSlideExpeditionSeed: vi.fn(
            actual.createIceSlideExpeditionSeed
        ),
    }
})

vi.mock('@cetus/games/ice-slide/run', async () => {
    const actual = await vi.importActual<
        typeof import('@cetus/games/ice-slide/run')
    >('@cetus/games/ice-slide/run')
    return {
        ...actual,
        cloneIceSlideRunDefinition: vi.fn(actual.cloneIceSlideRunDefinition),
    }
})

import { initializeIceSlide } from './init'
import { saveGameScore } from '@/lib/services/scoreService'
import { AchievementRarity } from '@cetus/shared/achievements'
import { GameID } from '@cetus/shared/games'
import {
    cleanup as rendererCleanup,
    renderGrid,
    setupPixiJS,
    type RendererState,
} from './renderer'
import { createIceSlideDailyRunDefinition } from '@cetus/games/ice-slide/daily'
import {
    createIceSlideExpeditionRunDefinition,
    createIceSlideExpeditionSeed,
    ICE_SLIDE_EXPEDITION_RULESET_VERSION,
} from '@cetus/games/ice-slide/expedition'
import {
    CAMPAIGN_RUN_KEY,
    cloneIceSlideRunDefinition,
} from '@cetus/games/ice-slide/run'
import { cloneGrid, slide } from '@cetus/games/ice-slide/physics'
import {
    DIRECTION_DELTA,
    type CellType,
    type Direction,
    type IceSlideGameData,
} from '@cetus/games/ice-slide/types'
import {
    createTestRun,
    createTestStage,
} from '@cetus/games/ice-slide/test-fixtures'

function mountDom(): HTMLElement {
    document.body.innerHTML = `
      <div id="game-canvas-container"></div>
      <div id="daily-meta" class="hidden">
        <span id="daily-date"></span>
        <span id="daily-reset"></span>
        <span id="daily-stage-progress"></span>
        <span id="daily-objective-clear"></span>
        <span id="daily-objective-efficient"></span>
        <span id="daily-objective-bonus"></span>
      </div>
      <div id="expedition-meta" class="hidden">
        <span id="expedition-seed"></span>
        <span id="expedition-stage-progress"></span>
        <span id="expedition-stars"></span>
        <span id="expedition-attempts"></span>
        <span id="expedition-objective-clear"></span>
        <span id="expedition-objective-efficient"></span>
        <span id="expedition-objective-bonus"></span>
        <button id="expedition-undo-btn" disabled>Undo (0)</button>
      </div>
      <div id="stage-clear-overlay" class="hidden">
        <span id="stage-clear-title"></span>
        <span id="stage-clear-score"></span>
        <span id="stage-clear-clear"></span>
        <span id="stage-clear-efficient"></span>
        <span id="stage-clear-bonus"></span>
        <button id="stage-clear-continue-btn"></button>
      </div>
      <div id="expedition-route-choice-overlay" class="hidden">
        <button id="expedition-safe-btn" type="button">Safe</button>
        <button id="expedition-risk-btn" type="button">Risk</button>
      </div>
      <div id="run-final-stage-result" class="hidden">
        <span id="run-final-heading"></span>
        <span id="run-final-clear"></span>
        <span id="run-final-efficient"></span>
        <span id="run-final-bonus"></span>
      </div>
      <div id="expedition-summary" class="hidden">
        <span id="expedition-summary-seed"></span>
        <span id="expedition-summary-progress"></span>
        <span id="expedition-summary-stars"></span>
        <span id="expedition-summary-moves"></span>
        <span id="expedition-summary-crystals"></span>
        <span id="expedition-summary-attempts"></span>
        <span id="expedition-summary-time"></span>
      </div>
    `
    return document.getElementById('game-canvas-container')!
}

/** Flush pending microtask/rejection chains (real timers). */
async function flushAsync(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve, 0))
    }
}

const baseCallbacks = () => ({
    onGameStart: vi.fn(),
    onMove: vi.fn(),
    onCrystal: vi.fn(),
    onLevelClear: vi.fn(),
    onHazard: vi.fn(),
    onScoreUpdate: vi.fn(),
    onTimeUpdate: vi.fn(),
    onWin: vi.fn(),
    onError: vi.fn(),
    onHudSync: vi.fn(),
    onRunEnded: vi.fn(),
})

function findSolution(
    grid: CellType[][],
    start: { row: number; col: number }
): Direction[] | null {
    type Node = {
        grid: CellType[][]
        position: { row: number; col: number }
        path: Direction[]
    }
    const queue: Node[] = [
        { grid: cloneGrid(grid), position: { ...start }, path: [] },
    ]
    const seen = new Set<string>()
    const directions: Direction[] = ['N', 'E', 'S', 'W']

    while (queue.length) {
        const current = queue.shift()!
        const key = `${current.position.row},${current.position.col}:${current.grid
            .map(row => row.join(''))
            .join('/')}`
        if (seen.has(key)) {
            continue
        }
        seen.add(key)

        for (const direction of directions) {
            const nextGrid = cloneGrid(current.grid)
            const outcome = slide(
                nextGrid,
                current.position,
                DIRECTION_DELTA[direction]
            )
            if (outcome.kind === 'noop' || outcome.kind === 'hazard') {
                continue
            }
            const path = [...current.path, direction]
            if (outcome.reachedGoal) {
                return path
            }
            if (path.length < 40) {
                queue.push({
                    grid: nextGrid,
                    position: outcome.end,
                    path,
                })
            }
        }
    }
    return null
}

function solveCurrentStage(
    handle: Awaited<ReturnType<typeof initializeIceSlide>>
) {
    const game = handle.getGame()
    expect(game).not.toBeNull()
    const state = game!.getState()
    const path = findSolution(state.grid, state.player)
    expect(path).not.toBeNull()
    for (const direction of path!) {
        game!.move(direction)
    }
}

describe('initializeIceSlide', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        swipeToDirection.mockReturnValue(null)
        vi.mocked(saveGameScore).mockReset()
        mountDom()
    })

    afterEach(() => {
        const debugWindow = window as Window & {
            iceSlideGame?: { cleanup: () => void }
        }
        debugWindow.iceSlideGame?.cleanup()
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
    })

    it('keeps a Daily retry on its captured UTC run across rollover', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-08-12T23:59:59Z'))
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('daily')
        const runKey = handle.getGame()!.getState().runKey
        const signatures = handle.getGame()!.getState().stageSignatures

        vi.setSystemTime(new Date('2026-08-13T00:00:01Z'))
        await handle.playAgain()
        expect(handle.getGame()!.getState().runKey).toBe(runKey)
        expect(handle.getGame()!.getState().stageSignatures).toEqual(signatures)

        await handle.start('daily')
        expect(handle.getGame()!.getState().runKey).toContain('2026-08-13')
        handle.cleanup()
    })

    it('keeps the no-argument start path on Campaign and hides Daily HUD', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start()
        expect(handle.getGame()!.getState().mode).toBe('campaign')
        expect(
            document.getElementById('daily-meta')?.classList.contains('hidden')
        ).toBe(true)
        handle.cleanup()
    })

    it('populates Daily HUD before the first move', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-08-12T23:59:59Z'))
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('daily')
        const state = handle.getGame()!.getState()
        expect(
            document.getElementById('daily-meta')?.classList.contains('hidden')
        ).toBe(false)
        expect(document.getElementById('daily-date')?.textContent).toBe(
            '2026-08-12'
        )
        expect(document.getElementById('daily-reset')?.textContent).toContain(
            '2026-08-13'
        )
        expect(
            document.getElementById('daily-stage-progress')?.textContent
        ).toBe('Stage 1 / 5')
        expect(
            document.getElementById('daily-objective-clear')?.textContent
        ).toContain('Clear')
        expect(
            document.getElementById('daily-objective-efficient')?.textContent
        ).toContain(String(state.parMoves))
        expect(
            document.getElementById('daily-objective-bonus')?.textContent
        ).not.toBe('')
        handle.cleanup()
    })

    it('gates Daily input behind Continue after a non-final clear', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('daily')
        solveCurrentStage(handle)

        expect(
            document
                .getElementById('stage-clear-overlay')
                ?.classList.contains('hidden')
        ).toBe(false)
        expect(
            document.getElementById('stage-clear-title')?.textContent
        ).toContain('Stage 1')
        expect(
            document.getElementById('stage-clear-score')?.textContent
        ).not.toBe('')

        const game = handle.getGame()!
        const movesBefore = game.getState().moves
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true })
        )
        expect(game.getState().moves).toBe(movesBefore)

        const canvas = (await vi.mocked(setupPixiJS).mock.results.at(-1)!.value)
            .app.canvas as HTMLCanvasElement
        const down = new Event('pointerdown') as Event & {
            clientX: number
            clientY: number
        }
        const up = new Event('pointerup') as Event & {
            clientX: number
            clientY: number
        }
        Object.assign(down, { clientX: 10, clientY: 10 })
        Object.assign(up, { clientX: 10, clientY: 60 })
        swipeToDirection.mockReturnValue('S')
        canvas.dispatchEvent(down)
        canvas.dispatchEvent(up)
        expect(game.getState().moves).toBe(movesBefore)

        handle.resetLevel()
        expect(game.getState().moves).toBe(movesBefore)

        document
            .getElementById('stage-clear-continue-btn')
            ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        expect(
            document
                .getElementById('stage-clear-overlay')
                ?.classList.contains('hidden')
        ).toBe(true)
        expect(
            document.getElementById('daily-stage-progress')?.textContent
        ).toBe('Stage 2 / 5')
        document
            .getElementById('stage-clear-continue-btn')
            ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        expect(
            document
                .getElementById('stage-clear-overlay')
                ?.classList.contains('hidden')
        ).toBe(true)
        handle.cleanup()
    })

    it('warns via console when expedition generation falls back', async () => {
        const actual = await vi.importActual<
            typeof import('@cetus/games/ice-slide/expedition')
        >('@cetus/games/ice-slide/expedition')
        vi.mocked(createIceSlideExpeditionRunDefinition).mockImplementationOnce(
            (seed, options) => {
                options?.onFallback?.({
                    stageNumber: 3,
                    difficulty: 'hard',
                    seedHash: '00000000',
                    attempts: 64,
                    rejectionCounts: { unsolvable: 64 },
                    fallbackId: 'fallback-hard-1',
                })
                return actual.createIceSlideExpeditionRunDefinition(
                    seed,
                    options
                )
            }
        )
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start('expedition')

        expect(warnSpy).toHaveBeenCalledWith(
            'Ice Slide Expedition generation fallback',
            expect.objectContaining({ fallbackId: 'fallback-hard-1' })
        )
        warnSpy.mockRestore()
    })

    it('stays silent on expedition fallback outside development', async () => {
        const actual = await vi.importActual<
            typeof import('@cetus/games/ice-slide/expedition')
        >('@cetus/games/ice-slide/expedition')
        vi.mocked(createIceSlideExpeditionRunDefinition).mockImplementationOnce(
            (seed, options) => {
                options?.onFallback?.({
                    stageNumber: 3,
                    difficulty: 'hard',
                    seedHash: '00000000',
                    attempts: 64,
                    rejectionCounts: { unsolvable: 64 },
                    fallbackId: 'fallback-hard-1',
                })
                return actual.createIceSlideExpeditionRunDefinition(
                    seed,
                    options
                )
            }
        )
        // Vitest rewrites import.meta.env to process.env, so stubbing DEV
        // exercises the production branch of the web boundary's gate.
        vi.stubEnv('DEV', false)
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start('expedition')

        expect(warnSpy).not.toHaveBeenCalled()
        warnSpy.mockRestore()
    })

    it('shows the Expedition route choice after stage 2 Continue and keeps input locked', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('expedition')
        solveCurrentStage(handle)
        document.getElementById('stage-clear-continue-btn')?.click()
        solveCurrentStage(handle)

        const game = handle.getGame()!
        const stageClearOverlay = document.getElementById(
            'stage-clear-overlay'
        )!
        const routeChoiceOverlay = document.getElementById(
            'expedition-route-choice-overlay'
        )!
        const continueButton = document.getElementById(
            'stage-clear-continue-btn'
        )!
        const safeButton = document.getElementById('expedition-safe-btn')!
        expect(game.getState().pendingRouteChoiceAfterStage).toBe(2)
        expect(stageClearOverlay.classList.contains('hidden')).toBe(false)

        continueButton.click()
        expect(stageClearOverlay.classList.contains('hidden')).toBe(true)
        expect(routeChoiceOverlay.classList.contains('hidden')).toBe(false)
        expect(document.activeElement).toBe(safeButton)

        const beforeBlocked = game.getState()
        window.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'ArrowDown',
                bubbles: true,
                cancelable: true,
            })
        )
        const canvas = (await vi.mocked(setupPixiJS).mock.results.at(-1)!.value)
            .app.canvas as HTMLCanvasElement
        const down = new Event('pointerdown') as Event & {
            clientX: number
            clientY: number
        }
        const up = new Event('pointerup') as Event & {
            clientX: number
            clientY: number
        }
        Object.assign(down, { clientX: 10, clientY: 10 })
        Object.assign(up, { clientX: 10, clientY: 60 })
        swipeToDirection.mockReturnValue('S')
        canvas.dispatchEvent(down)
        canvas.dispatchEvent(up)
        handle.resetLevel()

        expect(game.getState().moves).toBe(beforeBlocked.moves)
        expect(game.getState().resets).toBe(beforeBlocked.resets)
        expect(handle.chooseExpeditionRoute('safe')).toBe(true)
        expect(routeChoiceOverlay.classList.contains('hidden')).toBe(true)
        expect(game.getState().grid).toEqual(beforeBlocked.grid)
        expect(game.getState().routeChoices).toEqual(['safe'])

        const afterChoice = game.getState()
        expect(handle.chooseExpeditionRoute('risky')).toBe(false)
        expect(game.getState().routeChoices).toEqual(afterChoice.routeChoices)
        expect(game.getState().undoChargesAvailable).toBe(
            afterChoice.undoChargesAvailable
        )
        handle.cleanup()
    })

    it('wires the static route-choice and undo buttons through the handle', async () => {
        const run = createTestRun([
            createTestStage({
                id: 'expedition:clicks:1',
                rows: ['#####', '#S..#', '#..G#', '#####'],
                parMoves: 2,
                objectiveIds: ['no_falls'],
            }),
            createTestStage({
                id: 'expedition:clicks:2',
                objectiveIds: ['no_falls'],
            }),
            createTestStage({
                // Post-choice stage: a non-terminal move must exist for the
                // undo click below to have something to undo.
                id: 'expedition:clicks:3',
                rows: ['#####', '#S..#', '#..G#', '#####'],
                parMoves: 2,
                objectiveIds: ['no_falls'],
            }),
            ...Array.from({ length: 3 }, (_, index) =>
                createTestStage({
                    id: `expedition:clicks:${index + 4}`,
                    objectiveIds: ['no_falls'],
                })
            ),
        ])
        vi.mocked(createIceSlideExpeditionRunDefinition).mockReturnValueOnce(
            run
        )

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start('expedition')
        solveCurrentStage(handle)
        solveCurrentStage(handle)

        // Stage 2's clear carries a pending route choice (the expedition
        // rule): the init-wired continue button opens the route overlay,
        // then the static safe/risk buttons route the choice (island
        // renders them without React onClick).
        document.getElementById('stage-clear-continue-btn')?.click()
        expect(
            document
                .getElementById('expedition-route-choice-overlay')
                ?.classList.contains('hidden')
        ).toBe(false)
        document.getElementById('expedition-risk-btn')?.click()
        expect(handle.getGame()!.getState().routeChoices).toEqual(['risky'])

        // The init-wired undo button applies a charge once one exists.
        const game = handle.getGame()!
        game.move('S')
        ;(
            game as unknown as { state: { undoChargesAvailable: number } }
        ).state.undoChargesAvailable = 1
        const undoButton = document.getElementById(
            'expedition-undo-btn'
        ) as HTMLButtonElement
        undoButton.disabled = false
        undoButton.click()
        expect(game.getState().undoChargesAvailable).toBe(0)

        handle.cleanup()
        // Cleanup detaches the tracked listeners: post-cleanup clicks are
        // inert (no throw, no state change).
        undoButton.disabled = false
        undoButton.click()
        expect(game.getState().undoChargesAvailable).toBe(0)
    })

    it('renders dynamic Expedition stars and keeps Undo disabled exactly when unavailable', async () => {
        const stages = [
            ['no_reset', 'no_falls'],
            ['no_falls'],
            ['no_falls'],
            ['no_falls'],
            ['no_falls'],
            ['no_falls'],
        ] as const
        const run = createTestRun(
            stages.map((objectiveIds, index) =>
                createTestStage({
                    id: `expedition:ui:${index + 1}`,
                    rows: ['#####', '#S..#', '#..G#', '#####'],
                    parMoves: 2,
                    objectiveIds: [...objectiveIds],
                })
            )
        )
        vi.mocked(createIceSlideExpeditionRunDefinition).mockReturnValueOnce(
            run
        )

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start('expedition')

        const game = handle.getGame()!
        const undoButton = document.getElementById(
            'expedition-undo-btn'
        ) as HTMLButtonElement
        expect(document.getElementById('expedition-stars')?.textContent).toBe(
            'Stars 0 / 19'
        )
        expect(undoButton.textContent).toBe('Undo (0)')
        expect(undoButton.disabled).toBe(!game.canUndo())

        game.move('E')
        ;(
            game as unknown as { state: { undoChargesAvailable: number } }
        ).state.undoChargesAvailable = 1
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
        )
        await vi.waitFor(() => {
            expect(undoButton.textContent).toBe('Undo (1)')
        })
        expect(undoButton.disabled).toBe(!game.canUndo())
        expect(handle.undo()).toBe(true)
        expect(undoButton.textContent).toBe('Undo (0)')
        expect(undoButton.disabled).toBe(!game.canUndo())
        handle.cleanup()
    })

    it('ends a zero-score Daily run locally without submitting', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        await handle.start('daily')
        handle.stop()

        expect(handle.getGame()!.getState().status).toBe('idle')
        // Result overlay moved to the island (HPA-393): the initializer
        // reports the local end through onRunEnded. A Daily early stop
        // never submits, so the outcome carries no save status.
        expect(callbacks.onRunEnded).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'RUN ENDED',
                completed: false,
                score: 0,
            })
        )
        expect(callbacks.onRunEnded.mock.calls[0][0].saveStatus).toBeUndefined()
        expect(saveGameScore).not.toHaveBeenCalled()
        handle.stop()
        handle.cleanup()
    })

    it('renders a Daily clear without a bonus row when no objective is assigned', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('daily')
        const game = handle.getGame()!
        ;(
            game as unknown as { state: { objectiveIds: string[] } }
        ).state.objectiveIds = []
        solveCurrentStage(handle)

        expect(document.getElementById('stage-clear-bonus')?.textContent).toBe(
            '— Bonus'
        )
        document.getElementById('stage-clear-continue-btn')?.click()
        handle.cleanup()
    })

    it('renders every bonus from a multi-objective result row', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('daily')
        ;(
            handle.getGame() as unknown as {
                state: { objectiveIds: string[] }
            }
        ).state.objectiveIds = ['no_reset', 'no_falls']
        solveCurrentStage(handle)

        expect(document.getElementById('stage-clear-bonus')?.textContent).toBe(
            '✓ Bonus: No resets · ✓ Risk Bonus: No falls'
        )
        handle.cleanup()
    })

    it('renders a final Daily result without a bonus row when no objective is assigned', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('daily')
        for (let stage = 1; stage <= 5; stage++) {
            if (stage === 5) {
                ;(
                    handle.getGame() as unknown as {
                        state: { objectiveIds: string[] }
                    }
                ).state.objectiveIds = []
            }
            solveCurrentStage(handle)
            if (stage < 5) {
                document.getElementById('stage-clear-continue-btn')?.click()
            }
        }

        expect(document.getElementById('run-final-bonus')?.textContent).toBe(
            '— Bonus'
        )
        handle.cleanup()
    })

    it('renders every final bonus row in stable order', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('expedition')
        handle.getGame()!.start(
            createTestRun([
                createTestStage({
                    objectiveIds: ['no_reset', 'no_falls'],
                }),
            ])
        )
        solveCurrentStage(handle)

        expect(document.getElementById('run-final-bonus')?.textContent).toBe(
            '✓ Bonus: No resets · ✓ Risk Bonus: No falls'
        )
        handle.cleanup()
    })

    it('renders final Daily stars and submits immediately from onWin', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('daily')
        for (let stage = 1; stage <= 5; stage++) {
            solveCurrentStage(handle)
            if (stage < 5) {
                document.getElementById('stage-clear-continue-btn')?.click()
            }
        }

        const game = handle.getGame()!
        const gameData = game.getGameData()
        expect(game.getState().status).toBe('won')
        expect(
            document
                .getElementById('stage-clear-overlay')
                ?.classList.contains('hidden')
        ).toBe(true)
        expect(
            document
                .getElementById('run-final-stage-result')
                ?.classList.contains('hidden')
        ).toBe(false)
        expect(document.getElementById('run-final-heading')?.textContent).toBe(
            'Daily stars'
        )
        expect(
            document.getElementById('run-final-clear')?.textContent
        ).not.toBe('')
        expect(
            document.getElementById('run-final-efficient')?.textContent
        ).not.toBe('')
        expect(
            document.getElementById('run-final-bonus')?.textContent
        ).not.toBe('')
        expect(saveGameScore).toHaveBeenCalledTimes(1)

        const [, , , , submittedData, options] =
            vi.mocked(saveGameScore).mock.calls[0]
        expect(submittedData).toEqual(gameData)
        expect(options).toMatchObject({
            context: {
                mode: 'daily',
                competitionKey: gameData.runKey,
                rulesetVersion: gameData.rulesetVersion,
            },
        })
        handle.cleanup()
    })

    it('starts a run and syncs the shared HUD through onHudSync', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        await handle.start()
        expect(handle.getGame()?.getState().status).toBe('playing')
        // The shell HUD's four stats (no clock/sector any more).
        expect(callbacks.onHudSync).toHaveBeenCalledWith({
            score: 0,
            level: 1,
            moves: 0,
            crystals: 0,
        })

        handle.getGame()?.move('S')
        expect(handle.getGame()?.getState().levelIndex).toBe(1)
        expect(handle.getGame()?.getState().score).toBeGreaterThan(0)

        handle.cleanup()
    })

    it('submits score on stop and reports the run result', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        await handle.start()
        handle.getGame()?.move('S')
        handle.stop()

        expect(saveGameScore).toHaveBeenCalled()
        const [gameId, score] = vi.mocked(saveGameScore).mock.calls[0]
        expect(gameId).toBe(GameID.ICE_SLIDE)
        expect(score).toBeGreaterThan(0)
        // The mocked save never settles, so the pending outcome stands.
        expect(callbacks.onRunEnded).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'RUN ENDED',
                completed: false,
                saveStatus: 'pending',
            })
        )

        handle.cleanup()
    })

    it('does not submit a zero-point stop but still reports the run locally', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()
        handle.stop()
        expect(saveGameScore).not.toHaveBeenCalled()
        // Spec decision 5: a zero-point finish renders the LOCAL Results
        // sheet — the outcome carries no save status (no save-status line).
        expect(callbacks.onRunEnded).toHaveBeenCalledTimes(1)
        expect(callbacks.onRunEnded).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'RUN ENDED',
                completed: false,
            })
        )
        expect(callbacks.onRunEnded.mock.calls[0][0].saveStatus).toBeUndefined()
        handle.cleanup()
    })

    it('exposes the handle on window.iceSlideGame for debugging', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        const debugWindow = window as Window & {
            iceSlideGame?: typeof handle
        }
        expect(debugWindow.iceSlideGame).toBe(handle)
        expect(debugWindow.iceSlideGame?.getGame()).toBeNull()
        await handle.start()
        expect(debugWindow.iceSlideGame?.getGame()?.getState().status).toBe(
            'playing'
        )
        handle.cleanup()
        expect(debugWindow.iceSlideGame).toBeUndefined()
    })

    it('replays Campaign when Play Again is requested without a Daily retry', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start()
        await handle.playAgain()

        expect(handle.getGame()?.getState().mode).toBe('campaign')
        expect(handle.getGame()?.getState().status).toBe('playing')
        handle.cleanup()
    })

    it('forwards afterMove failures to onError and ends the run', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        vi.mocked(setupPixiJS).mockRejectedValueOnce(new Error('resize failed'))
        // Force a board-size change path: clear L1 (5x5) into L2 (6x6).
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        )
        await vi.waitFor(() => {
            expect(callbacks.onError).toHaveBeenCalledWith(
                'Ice Slide Error',
                'resize failed'
            )
        })
        expect(handle.getGame()).toBeNull()
        handle.cleanup()
    })

    it('ignores a deferred renderer resize that completes after stop', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        const initialRenderer = (await vi
            .mocked(setupPixiJS)
            .mock.results.at(-1)!.value)!
        let resolveResize!: (renderer: typeof initialRenderer) => void
        const pendingResize = new Promise<typeof initialRenderer>(resolve => {
            resolveResize = resolve
        })
        vi.mocked(setupPixiJS).mockReturnValueOnce(pendingResize)

        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        )
        handle.stop()
        handle.cleanup()
        const lateCanvas = document.createElement('canvas')
        const lateApp = {
            renderer: { resolution: 1 } as { resolution: number } | null,
            get canvas() {
                if (!lateApp.renderer) {
                    throw new TypeError('Cannot read the destroyed canvas')
                }
                return lateCanvas
            },
            destroy: vi.fn(() => {
                // PixiJS 8 removes the canvas for destroy(true), then nulls
                // Application.renderer; app.canvas is inaccessible afterward.
                lateCanvas.remove()
                lateApp.renderer = null
            }),
        }
        const lateRenderer = {
            app: lateApp,
            gridGraphic: { clear: vi.fn(), destroy: vi.fn() },
            cellSize: 48,
        } as unknown as typeof initialRenderer
        vi.mocked(rendererCleanup).mockImplementationOnce(renderer => {
            renderer.gridGraphic.destroy()
            renderer.app.destroy(true)
        })
        // The real setup appends its canvas before resolving; once cleanup
        // has run, a late resolution must destroy that renderer and remove
        // the canvas rather than installing it.
        container.appendChild(lateCanvas)
        resolveResize(lateRenderer)
        await pendingResize
        await new Promise(resolve => {
            setTimeout(resolve, 0)
        })

        expect(handle.getGame()).toBeNull()
        expect(callbacks.onError).not.toHaveBeenCalled()
        expect(vi.mocked(rendererCleanup).mock.calls.at(-1)?.[0]).toBe(
            lateRenderer
        )
        expect(container.querySelector('canvas')).toBeNull()
        handle.cleanup()
    })

    // I4: async renderer setup must not outlive cleanup — the resolved
    // setup belongs to a disposed run and must install NOTHING (no
    // canvas, no listeners) and destroy itself.
    it('discards an initial renderer setup resolved after cleanup', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        // The same shape the './renderer' mock produces (RendererState).
        const lateRenderer = {
            app: {
                canvas: document.createElement('canvas'),
                renderer: { resolution: 1 },
                destroy: vi.fn(),
            },
            gridGraphic: { clear: vi.fn(), destroy: vi.fn() },
            cellSize: 48,
        } as unknown as RendererState
        let resolveSetup!: (value: typeof lateRenderer) => void
        const pendingSetup = new Promise<typeof lateRenderer>(resolve => {
            resolveSetup = resolve
        })
        vi.mocked(setupPixiJS).mockReturnValueOnce(pendingSetup)

        const startPromise = handle.start()
        handle.cleanup()
        resolveSetup(lateRenderer)
        await pendingSetup
        await startPromise.catch(() => {})

        // The late result was destroyed (renderer cleanup) and never
        // installed.
        expect(rendererCleanup).toHaveBeenCalledWith(lateRenderer)
        expect(container.firstElementChild).toBeNull()
        expect(handle.getGame()).toBeNull()
        // No input listeners were wired for the disposed run.
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        )
        expect(handle.getGame()).toBeNull()
    })

    // I4: a superseded start's late setup result is discarded — only the
    // superseding run may own a renderer.
    it("discards a superseded start's late renderer setup", async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        // The same shape the './renderer' mock produces (RendererState).
        const lateRenderer = {
            app: {
                canvas: document.createElement('canvas'),
                renderer: { resolution: 1 },
                destroy: vi.fn(),
            },
            gridGraphic: { clear: vi.fn(), destroy: vi.fn() },
            cellSize: 48,
        } as unknown as RendererState
        let resolveFirst!: (value: typeof lateRenderer) => void
        const pendingFirst = new Promise<typeof lateRenderer>(resolve => {
            resolveFirst = resolve
        })
        vi.mocked(setupPixiJS).mockReturnValueOnce(pendingFirst)

        const first = handle.start()
        // The superseding start bumps the generation and installs its own
        // renderer with the default (resolved) mock.
        await handle.start()
        resolveFirst(lateRenderer)
        await pendingFirst
        await first.catch(() => {})

        // The superseded setup was destroyed (renderer cleanup), never
        // installed; the live run owns the renderer and plays on.
        expect(rendererCleanup).toHaveBeenCalledWith(lateRenderer)
        expect(handle.getGame()?.getState().status).toBe('playing')
        handle.cleanup()
    })

    // I4: a superseded start's setup REJECTING late must not fail the live
    // replacement — the ownership guard covers rejections too.
    it("a superseded start's rejected setup does not fail the live run", async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        let rejectSetup!: (reason: Error) => void
        const pendingSetup = new Promise<RendererState>((_, reject) => {
            rejectSetup = reject
        })
        vi.mocked(setupPixiJS).mockReturnValueOnce(pendingSetup)

        const first = handle.start()
        // The superseding start installs its own renderer with the default
        // (resolved) mock while the first setup is still pending.
        await handle.start()
        rejectSetup(new Error('stale setup failed'))
        await first.catch(() => {})
        await flushAsync()

        // The stale rejection must neither error nor tear down the live run.
        expect(callbacks.onError).not.toHaveBeenCalled()
        expect(handle.getGame()?.getState().status).toBe('playing')
        handle.cleanup()
    })

    // I4: the ownership guard only shields STALE rejections — the run's
    // own deferred setup rejection still fails the run.
    it('fails the run when its own deferred setup rejects', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        let rejectSetup!: (reason: Error) => void
        const pendingSetup = new Promise<RendererState>((_, reject) => {
            rejectSetup = reject
        })
        vi.mocked(setupPixiJS).mockReturnValueOnce(pendingSetup)

        const startPromise = handle.start()
        rejectSetup(new Error('own setup failed'))
        await expect(startPromise).rejects.toThrow('own setup failed')
        expect(callbacks.onError).toHaveBeenCalledWith(
            'Ice Slide Error',
            'own setup failed'
        )
        expect(handle.getGame()).toBeNull()
        handle.cleanup()
    })

    // I4: a superseded move's REJECTED resize must not fail the replacement.
    it("a superseded move's rejected resize does not fail the live run", async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        let rejectResize!: (reason: Error) => void
        const pendingResize = new Promise<RendererState>((_, reject) => {
            rejectResize = reject
        })
        vi.mocked(setupPixiJS).mockReturnValueOnce(pendingResize)

        // Resize-triggering move (L1 5x5 -> L2 6x6), then a replacement
        // start while the resize setup is pending.
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        )
        await handle.start()
        rejectResize(new Error('stale resize failed'))
        await flushAsync()

        expect(callbacks.onError).not.toHaveBeenCalled()
        expect(handle.getGame()?.getState().status).toBe('playing')
        handle.cleanup()
    })

    // I4: a superseded move's RESOLVED resize is discarded too — it must
    // not fall through to render/sync against the replacement run.
    it("a superseded move's resolved resize does not render against the live run", async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        const lateRenderer = {
            app: {
                canvas: document.createElement('canvas'),
                renderer: { resolution: 1 },
                destroy: vi.fn(),
            },
            gridGraphic: { clear: vi.fn(), destroy: vi.fn() },
            cellSize: 48,
        } as unknown as RendererState
        let resolveResize!: (renderer: RendererState) => void
        const pendingResize = new Promise<RendererState>(resolve => {
            resolveResize = resolve
        })
        vi.mocked(setupPixiJS).mockReturnValueOnce(pendingResize)

        // Resize-triggering move (L1 5x5 -> L2 6x6), then a replacement
        // start while the resize setup is pending.
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        )
        await handle.start()
        const renderCallsAfterRestart = vi.mocked(renderGrid).mock.calls.length

        resolveResize(lateRenderer)
        await flushAsync()

        expect(rendererCleanup).toHaveBeenCalledWith(lateRenderer)
        expect(vi.mocked(renderGrid).mock.calls.length).toBe(
            renderCallsAfterRestart
        )
        expect(handle.getGame()?.getState().status).toBe('playing')
        handle.cleanup()
    })

    it('recovers when initial renderer setup fails', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        vi.mocked(setupPixiJS).mockRejectedValueOnce(new Error('boot failed'))
        await expect(handle.start()).rejects.toThrow('boot failed')
        expect(callbacks.onError).toHaveBeenCalledWith(
            'Ice Slide Error',
            'boot failed'
        )
        expect(handle.getGame()).toBeNull()
        handle.cleanup()
    })

    it('resetLevel is exposed on the handle', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()
        expect(() => handle.resetLevel()).not.toThrow()
        handle.cleanup()
    })

    it('wires keyboard input to move the player', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()

        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        )
        await vi.waitFor(() => {
            expect(handle.getGame()?.getState().levelIndex).toBe(1)
        })

        handle.cleanup()
    })

    it('routes keyboard input through the mapper and stops on snow', async () => {
        const run = createTestRun([
            createTestStage({
                rows: ['#######', '#S.N.G#', '#######'],
            }),
        ])
        vi.mocked(createIceSlideExpeditionRunDefinition).mockReturnValueOnce(
            run
        )

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        try {
            await handle.start('expedition')

            window.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowRight',
                    cancelable: true,
                })
            )

            expect(keyToDirection).toHaveBeenCalledWith('ArrowRight')
            expect(handle.getGame()?.getState().player).toEqual({
                row: 1,
                col: 3,
            })
        } finally {
            handle.cleanup()
        }
    })

    it('routes keyboard input through the mapper and stops on fragile', async () => {
        const run = createTestRun([
            createTestStage({
                rows: ['#####', '#S.F#', '#G..#', '#####'],
            }),
        ])
        vi.mocked(createIceSlideExpeditionRunDefinition).mockReturnValueOnce(
            run
        )

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        try {
            await handle.start('expedition')

            window.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowRight',
                    cancelable: true,
                })
            )

            expect(keyToDirection).toHaveBeenCalledWith('ArrowRight')
            expect(handle.getGame()?.getState().player).toEqual({
                row: 1,
                col: 3,
            })
            expect(handle.getGame()?.getState().grid[1][3]).toBe('fragile')
        } finally {
            handle.cleanup()
        }
    })

    it('ignores direction keys while a dialog is open (modal keyboard guard)', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()
        const moves = () => handle.getGame()?.getState().moves ?? 0
        const movesBefore = moves()

        // Any open dialog (sheet, reward) owns the keyboard: arrows must
        // not steer the board beneath it.
        const dialog = document.createElement('dialog')
        dialog.setAttribute('open', '')
        document.body.appendChild(dialog)
        try {
            window.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'ArrowDown',
                    bubbles: true,
                    cancelable: true,
                })
            )
            expect(moves()).toBe(movesBefore)
        } finally {
            dialog.remove()
        }

        // Without the dialog the same key plays again.
        window.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'ArrowDown',
                bubbles: true,
                cancelable: true,
            })
        )
        await vi.waitFor(() => {
            expect(moves()).toBe(movesBefore + 1)
        })

        handle.cleanup()
    })

    it('ignores keyboard input that does not map to a direction', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()
        const movesBefore = handle.getGame()?.getState().moves

        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'q', bubbles: true })
        )

        expect(handle.getGame()?.getState().moves).toBe(movesBefore)
        handle.cleanup()
    })

    it('wires swipe input when swipeToDirection returns a direction', async () => {
        swipeToDirection.mockReturnValue('S')
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()

        const lastSetup = await vi.mocked(setupPixiJS).mock.results.at(-1)
            ?.value
        expect(lastSetup).toBeTruthy()
        const el = lastSetup!.app.canvas as HTMLCanvasElement

        const down = new Event('pointerdown') as Event & {
            clientX: number
            clientY: number
        }
        Object.assign(down, { clientX: 10, clientY: 10 })
        const up = new Event('pointerup') as Event & {
            clientX: number
            clientY: number
        }
        Object.assign(up, { clientX: 10, clientY: 50 })
        el.dispatchEvent(down)
        el.dispatchEvent(up)

        await vi.waitFor(() => {
            expect(handle.getGame()?.getState().levelIndex).toBe(1)
        })
        expect(swipeToDirection).toHaveBeenCalled()
        handle.cleanup()
    })

    it('dispatches achievementsEarned on successful score save', async () => {
        const handler = vi.fn()
        window.addEventListener('achievementsEarned', handler)

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()
        handle.getGame()?.move('S')

        vi.mocked(saveGameScore).mockImplementation(
            (_id, _score, onSuccess) => {
                onSuccess?.({
                    success: true,
                    newAchievements: [{ id: 'ice_slide_welcome' }],
                } as never)
                return Promise.resolve()
            }
        )
        handle.stop()

        expect(saveGameScore).toHaveBeenCalled()
        expect(handler).toHaveBeenCalled()
        expect(handler.mock.calls[0][0].detail).toEqual({
            achievementIds: [{ id: 'ice_slide_welcome' }],
        })
        window.removeEventListener('achievementsEarned', handler)
        handle.cleanup()
    })

    it('re-emits a settled save through onRunEnded after the run is stale', async () => {
        const callbacks = baseCallbacks()
        let staleSettled:
            | ((settled: { success: boolean; result?: unknown }) => void)
            | undefined
        const achievementHandler = vi.fn()
        window.addEventListener('achievementsEarned', achievementHandler)
        vi.mocked(saveGameScore).mockImplementation(
            (_id, _score, _success, _error, _data, options) => {
                staleSettled = options?.onStaleSettled as
                    | ((settled: {
                          success: boolean
                          result?: unknown
                      }) => void)
                    | undefined
                return Promise.resolve()
            }
        )

        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()
        handle.getGame()?.move('S')
        handle.stop()
        handle.cleanup()
        const runToken = callbacks.onRunEnded.mock.calls[0][0].runToken

        // A superseded run's save settles: rewards suppressed, but the
        // outcome still reaches the page (old runToken) so its records
        // lifecycle can refresh.
        staleSettled?.({ success: true, result: { success: true } })

        expect(achievementHandler).not.toHaveBeenCalled()
        expect(callbacks.onRunEnded).toHaveBeenCalledTimes(2)
        expect(callbacks.onRunEnded.mock.calls[1][0]).toMatchObject({
            mode: 'campaign',
            runToken,
            saveStatus: 'saved',
        })
        window.removeEventListener('achievementsEarned', achievementHandler)
    })

    it('forwards hazard and score updates from an active custom run', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        handle.getGame()!.start(
            createTestRun([
                createTestStage({
                    rows: ['#####', '#S.H#', '#G..#', '#####'],
                }),
            ])
        )
        handle.getGame()!.move('E')

        expect(callbacks.onScoreUpdate).toHaveBeenCalledWith(0)
        expect(callbacks.onHazard).toHaveBeenCalledTimes(1)
        handle.cleanup()
    })

    it('does not submit a zero score from a win callback', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()
        ;(
            handle.getGame() as unknown as {
                callbacks: { onWin?: (score: number) => void }
            }
        ).callbacks.onWin?.(0)

        expect(saveGameScore).not.toHaveBeenCalled()
        handle.cleanup()
    })

    it('re-emits a failed save as an inline unconfirmed outcome (no banner)', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()
        handle.getGame()?.move('S')

        vi.mocked(saveGameScore).mockImplementation(
            (_id, _score, _ok, onErrorCb) => {
                onErrorCb?.('nope')
                return Promise.resolve()
            }
        )
        handle.stop()
        // Save failures stay inline in Results: the settlement re-emits
        // the outcome as unconfirmed; no error-banner path fires.
        expect(callbacks.onError).not.toHaveBeenCalled()
        expect(callbacks.onRunEnded).toHaveBeenCalledTimes(2)
        expect(callbacks.onRunEnded.mock.calls[1][0]).toMatchObject({
            title: 'RUN ENDED',
            saveStatus: 'unconfirmed',
        })
        handle.cleanup()
    })

    it('reports an unauthenticated Daily save as unconfirmed with its code', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start('daily')

        vi.mocked(saveGameScore).mockImplementation(
            (_id, _score, _onSuccess, onErrorCb) => {
                onErrorCb?.('You must be logged in to save scores', {
                    success: false,
                    code: 'UNAUTHENTICATED',
                })
                return Promise.resolve()
            }
        )

        for (let stage = 1; stage <= 5; stage++) {
            solveCurrentStage(handle)
            if (stage < 5) {
                document.getElementById('stage-clear-continue-btn')?.click()
            }
        }

        expect(saveGameScore).toHaveBeenCalledTimes(1)
        // The legacy banner silence became the shell's inline sign-in
        // prompt: the code rides on the unconfirmed settlement.
        expect(callbacks.onError).not.toHaveBeenCalled()
        expect(callbacks.onRunEnded.mock.calls[1][0]).toMatchObject({
            completed: true,
            saveStatus: 'unconfirmed',
            saveCode: 'UNAUTHENTICATED',
        })
        handle.cleanup()
    })

    it('settles unconfirmed without a code when the save call itself throws', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()
        handle.getGame()?.move('S')

        // A rejection carries no transport result: the catch settles the
        // run inline as unconfirmed with no code (still no banner path).
        vi.mocked(saveGameScore).mockRejectedValueOnce(new Error('sdk threw'))
        handle.stop()
        await flushAsync()
        expect(callbacks.onError).not.toHaveBeenCalled()
        expect(callbacks.onRunEnded.mock.calls[1][0]).toMatchObject({
            title: 'RUN ENDED',
            saveStatus: 'unconfirmed',
        })
        expect(callbacks.onRunEnded.mock.calls[1][0].saveCode).toBeUndefined()
        handle.cleanup()
    })

    it('a live pointer move whose deferred resize rejects fails the run', async () => {
        swipeToDirection.mockReturnValue('S')
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        const lastSetup = await vi.mocked(setupPixiJS).mock.results.at(-1)
            ?.value
        expect(lastSetup).toBeTruthy()
        const el = lastSetup!.app.canvas as HTMLCanvasElement
        vi.mocked(setupPixiJS).mockRejectedValueOnce(
            new Error('swipe resize failed')
        )

        const down = new Event('pointerdown') as Event & {
            clientX: number
            clientY: number
        }
        Object.assign(down, { clientX: 10, clientY: 10 })
        const up = new Event('pointerup') as Event & {
            clientX: number
            clientY: number
        }
        Object.assign(up, { clientX: 10, clientY: 50 })
        el.dispatchEvent(down)
        el.dispatchEvent(up)

        // The swipe solves L1 (5x5 → 6x6): afterMove's deferred resize
        // rejects while the run is live, so the ownership token is still
        // fresh and the run fails (the keyboard path's twin is covered
        // separately — this is the pointer path).
        await vi.waitFor(() => {
            expect(callbacks.onError).toHaveBeenCalledWith(
                'Ice Slide Error',
                'swipe resize failed'
            )
        })
        expect(handle.getGame()).toBeNull()
        handle.cleanup()
    })

    it('cleanup tears down renderer and game', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()
        container.appendChild(document.createElement('canvas'))
        handle.cleanup()
        expect(handle.getGame()).toBeNull()
        expect(rendererCleanup).toHaveBeenCalled()
        expect(container).toBeEmptyDOMElement()
    })

    it('stop is a no-op before start', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        expect(() => handle.stop()).not.toThrow()
        expect(saveGameScore).not.toHaveBeenCalled()
        handle.cleanup()
    })

    it('ignores direction keys after the run ends', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()
        handle.getGame()?.move('S')
        handle.stop()

        const event = new KeyboardEvent('keydown', {
            key: 'ArrowDown',
            bubbles: true,
            cancelable: true,
        })
        const prevented = !window.dispatchEvent(event)
        // Handler must not call preventDefault once status is idle.
        expect(prevented).toBe(false)
        expect(event.defaultPrevented).toBe(false)
        handle.cleanup()
    })

    it('reuses the renderer when board size is unchanged on reset', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()
        const callsAfterStart = vi.mocked(setupPixiJS).mock.calls.length
        handle.resetLevel()
        // No-op then real same-level move both go through afterMove/ensureRenderer.
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
        )
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
        )
        await vi.waitFor(() => {
            expect(handle.getGame()?.getState().levelMoves).toBe(1)
        })
        expect(handle.getGame()?.getState().levelIndex).toBe(0)
        expect(vi.mocked(setupPixiJS).mock.calls.length).toBe(callsAfterStart)
        handle.cleanup()
    })

    it('shows mission-complete overlay and submits on full win', async () => {
        const { cloneGrid, findStart, parseGrid, slide } =
            await import('@cetus/games/ice-slide/physics')
        const { ICE_SLIDE_LEVELS } =
            await import('@cetus/games/ice-slide/levels')
        const { DIRECTION_DELTA } = await import('@cetus/games/ice-slide/types')

        function solveMoves(
            level: (typeof ICE_SLIDE_LEVELS)[number]
        ): Array<'N' | 'E' | 'S' | 'W'> | null {
            const base = parseGrid(level)
            const start = findStart(base)
            type Node = {
                r: number
                c: number
                grid: ReturnType<typeof cloneGrid>
                path: Array<'N' | 'E' | 'S' | 'W'>
            }
            const queue: Node[] = [
                {
                    r: start.row,
                    c: start.col,
                    grid: cloneGrid(base),
                    path: [],
                },
            ]
            queue[0].grid[start.row][start.col] = 'ice'
            const seen = new Set([`${start.row},${start.col}`])
            const dirs = ['N', 'E', 'S', 'W'] as const
            while (queue.length) {
                const cur = queue.shift()
                if (!cur) {
                    break
                }
                for (const d of dirs) {
                    const g = cloneGrid(cur.grid)
                    const outcome = slide(
                        g,
                        { row: cur.r, col: cur.c },
                        DIRECTION_DELTA[d]
                    )
                    if (outcome.kind === 'noop' || outcome.kind === 'hazard') {
                        continue
                    }
                    const path = [...cur.path, d]
                    if (outcome.reachedGoal) {
                        return path
                    }
                    const key = `${outcome.end.row},${outcome.end.col}`
                    if (seen.has(key)) {
                        continue
                    }
                    seen.add(key)
                    if (path.length < 25) {
                        queue.push({
                            r: outcome.end.row,
                            c: outcome.end.col,
                            grid: g,
                            path,
                        })
                    }
                }
            }
            return null
        }

        const onWin = vi.fn()
        const callbacks = { ...baseCallbacks(), onWin }
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        for (let i = 0; i < ICE_SLIDE_LEVELS.length; i++) {
            const moves = solveMoves(ICE_SLIDE_LEVELS[i])
            expect(moves, `level ${i + 1} path`).not.toBeNull()
            for (const move of moves!) {
                handle.getGame()?.move(move)
            }
        }

        expect(onWin).toHaveBeenCalled()
        expect(callbacks.onRunEnded).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'MISSION COMPLETE!',
                completed: true,
                saveStatus: 'pending',
            })
        )
        // REAL Campaign outcome: the par must come from the actual run
        // definition (all stage pars summed), never the pre-monorepo "1
        // vs 0" null-run default.
        const outcomeArg = callbacks.onRunEnded.mock.calls[0][0]
        const expectedCampaignPar = ICE_SLIDE_LEVELS.reduce(
            (sum: number, level: { parMoves: number }) => sum + level.parMoves,
            0
        )
        expect(expectedCampaignPar).toBeGreaterThan(0)
        expect(outcomeArg.resultStats.movesVsPar.par).toBe(expectedCampaignPar)
        expect(outcomeArg.resultStats.movesVsPar.moves).toBe(
            handle.getGame()?.getState().moves
        )
        expect(saveGameScore).toHaveBeenCalledTimes(1)
        handle.stop()
        expect(saveGameScore).toHaveBeenCalledTimes(1)
        // The won run's stop path must not re-report a second result.
        expect(callbacks.onRunEnded).toHaveBeenCalledTimes(1)
        handle.cleanup()
    })

    it('reports early-stop par only for completed stages when the current stage is untouched', async () => {
        const { ICE_SLIDE_LEVELS } =
            await import('@cetus/games/ice-slide/levels')
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        solveCurrentStage(handle)
        expect(handle.getGame()?.getState().levelIndex).toBe(1)
        handle.stop()

        const outcomeArg = callbacks.onRunEnded.mock.calls[0][0]
        expect(outcomeArg.resultStats.movesVsPar.par).toBe(
            ICE_SLIDE_LEVELS[0].parMoves
        )
        handle.cleanup()
    })

    it('includes the current stage par once its moves are in the run total', async () => {
        const { ICE_SLIDE_LEVELS } =
            await import('@cetus/games/ice-slide/levels')
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start()

        solveCurrentStage(handle)
        handle.getGame()?.move('S')
        expect(handle.getGame()?.getState().levelIndex).toBe(1)
        expect(handle.getGame()?.getState().status).toBe('playing')
        handle.stop()

        const outcomeArg = callbacks.onRunEnded.mock.calls[0][0]
        expect(outcomeArg.resultStats.movesVsPar.par).toBe(
            ICE_SLIDE_LEVELS[0].parMoves + ICE_SLIDE_LEVELS[1].parMoves
        )
        handle.cleanup()
    })

    it('refreshRunSummaries re-renders the finished run summaries for the Results sheet', async () => {
        const container = mountDom()
        const callbacks = baseCallbacks()
        const handle = await initializeIceSlide(container, callbacks)
        await handle.start('expedition')
        handle.stop()
        // The finish-time writes populated the summary (this fixture keeps
        // the nodes mounted); simulate the shell's real sequence — the
        // Results sheet mounts AFTER the finish — by hiding and blanking
        // the panel, then re-issuing via refreshRunSummaries.
        const summary = document.getElementById('expedition-summary')
        expect(summary?.classList.contains('hidden')).toBe(false)
        summary?.classList.add('hidden')
        const seedLabel = document.getElementById('expedition-summary-seed')
        if (seedLabel) {
            seedLabel.textContent = '—'
        }
        handle.refreshRunSummaries()
        expect(summary?.classList.contains('hidden')).toBe(false)
        expect(
            document.getElementById('expedition-summary-seed')?.textContent
        ).not.toBe('—')

        // A NEW run clears the finished-run state: refresh must not
        // resurrect the previous run's summary or stars.
        await handle.start()
        handle.refreshRunSummaries()
        expect(
            document
                .getElementById('expedition-summary')
                ?.classList.contains('hidden')
        ).toBe(true)
        expect(
            document
                .getElementById('run-final-stage-result')
                ?.classList.contains('hidden')
        ).toBe(true)
        handle.cleanup()
    })

    it('tears down the previous run when Daily materialization fails', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        // Mount a Campaign run first so a game/renderer is live.
        await handle.start()
        expect(handle.getGame()).not.toBeNull()

        // Force the next Daily generation to throw.
        vi.mocked(createIceSlideDailyRunDefinition).mockImplementationOnce(
            () => {
                throw new Error('gen failed')
            }
        )

        await expect(handle.start('daily')).rejects.toThrow('gen failed')
        expect(callbacks.onError).toHaveBeenCalledWith(
            'Ice Slide Error',
            'gen failed'
        )
        // failRun must have torn down the previous game/renderer.
        expect(handle.getGame()).toBeNull()
        expect(vi.mocked(rendererCleanup)).toHaveBeenCalled()
        expect(container.childNodes.length).toBe(0)
        handle.cleanup()
    })

    it('starts, retries, and refreshes a seeded Expedition run', async () => {
        const words = [
            new Uint32Array([0x11111111, 0x22222222, 0x33333333, 0x44444444]),
            new Uint32Array([0xaaaaaaaa, 0xbbbbbbbb, 0xcccccccc, 0xdddddddd]),
        ]
        const getRandomValues = vi.fn((array: Uint32Array) => {
            const next = words.shift()
            if (!next) {
                throw new Error('unexpected getRandomValues call')
            }
            array.set(next)
            return array
        })
        vi.stubGlobal('crypto', { getRandomValues })
        const mathRandom = vi.spyOn(Math, 'random')

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('expedition')
        const first = handle.getGame()!.getState()
        expect(first.mode).toBe('expedition')
        expect(first.stagesTotal).toBe(6)
        expect(getRandomValues).toHaveBeenCalledTimes(1)

        await handle.playAgain()
        const retry = handle.getGame()!.getState()
        expect(retry.runKey).toBe(first.runKey)
        expect(retry.stageSignatures).toEqual(first.stageSignatures)
        expect(getRandomValues).toHaveBeenCalledTimes(1)

        await handle.start('expedition')
        const fresh = handle.getGame()!.getState()
        expect(fresh.runKey).not.toBe(first.runKey)
        expect(getRandomValues).toHaveBeenCalledTimes(2)

        expect(mathRandom).not.toHaveBeenCalled()
        mathRandom.mockRestore()
        handle.cleanup()
    })

    it('populates the Expedition HUD from the captured run', async () => {
        const seed = '11111111222222223333333344444444'
        const getRandomValues = vi.fn((array: Uint32Array) => {
            array.set(
                new Uint32Array([
                    0x11111111, 0x22222222, 0x33333333, 0x44444444,
                ])
            )
            return array
        })
        vi.stubGlobal('crypto', { getRandomValues })

        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('expedition')
        const state = handle.getGame()!.getState()
        const run = createIceSlideExpeditionRunDefinition(seed)

        expect(
            document
                .getElementById('expedition-meta')
                ?.classList.contains('hidden')
        ).toBe(false)
        // Raw seed from the captured run, not the run-key hash.
        expect(document.getElementById('expedition-seed')?.textContent).toBe(
            seed
        )
        // Tier comes from the captured run's current stage definition.
        expect(
            document.getElementById('expedition-stage-progress')?.textContent
        ).toBe(
            `Stage ${state.levelIndex + 1} / ${state.stagesTotal} · ` +
                run.stages[state.levelIndex].difficulty.toUpperCase()
        )
        expect(document.getElementById('expedition-stars')?.textContent).toBe(
            `Stars ${state.starsEarned} / ${state.starsPossible}`
        )
        expect(
            document.getElementById('expedition-attempts')?.textContent
        ).toBe(`Falls ${state.falls} · Resets ${state.resets}`)
        expect(
            document.getElementById('expedition-objective-clear')?.textContent
        ).toContain('Clear')
        expect(
            document.getElementById('expedition-objective-efficient')
                ?.textContent
        ).toContain(String(state.parMoves))
        expect(
            document.getElementById('expedition-objective-bonus')?.textContent
        ).not.toBe('')
        handle.cleanup()
    })

    it('submits a completed Expedition run with expedition context', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('expedition')
        for (let stage = 1; stage <= 6; stage++) {
            solveCurrentStage(handle)
            if (
                handle.getGame()!.getState().pendingRouteChoiceAfterStage !==
                null
            ) {
                expect(handle.getGame()!.chooseExpeditionRoute('safe')).toBe(
                    true
                )
            }
        }

        const game = handle.getGame()!
        const gameData = game.getGameData()
        expect(game.getState().status).toBe('won')
        expect(saveGameScore).toHaveBeenCalledTimes(1)
        expect(
            document
                .getElementById('run-final-stage-result')
                ?.classList.contains('hidden')
        ).toBe(false)
        expect(document.getElementById('run-final-heading')?.textContent).toBe(
            'Expedition stars'
        )
        expect(
            document.getElementById('run-final-clear')?.textContent
        ).not.toBe('')
        expect(
            document.getElementById('run-final-efficient')?.textContent
        ).not.toBe('')
        expect(
            document.getElementById('run-final-bonus')?.textContent
        ).not.toBe('')
        expect(
            document
                .getElementById('expedition-summary')
                ?.classList.contains('hidden')
        ).toBe(false)
        expect(
            document.getElementById('expedition-summary-progress')?.textContent
        ).toBe(`${gameData.stagesTotal} / ${gameData.stagesTotal} stages`)
        expect(
            document.getElementById('expedition-summary-stars')?.textContent
        ).toBe(`${gameData.starsEarned} / ${gameData.starsPossible} stars`)

        const [, , , , submittedData, options] =
            vi.mocked(saveGameScore).mock.calls[0]
        expect(submittedData).toEqual(gameData)
        const expeditionData = submittedData as IceSlideGameData
        expect(expeditionData.mode).toBe('expedition')
        expect(expeditionData.solved).toBe(true)
        expect(options).toMatchObject({
            context: {
                mode: 'expedition',
                rulesetVersion: ICE_SLIDE_EXPEDITION_RULESET_VERSION,
            },
        })
        expect(
            (
                options as {
                    context?: { competitionKey?: string }
                }
            ).context?.competitionKey
        ).toBeUndefined()
        handle.cleanup()
    })

    it('submits a positive-score Expedition End with expedition context', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        await handle.start('expedition')
        solveCurrentStage(handle)
        handle.stop()

        expect(saveGameScore).toHaveBeenCalledTimes(1)
        const [, score, , , submittedData, options] =
            vi.mocked(saveGameScore).mock.calls[0]
        expect(score).toBeGreaterThan(0)
        const expeditionData = submittedData as IceSlideGameData
        expect(expeditionData.mode).toBe('expedition')
        expect(expeditionData.solved).toBe(false)
        expect(options).toMatchObject({
            context: {
                mode: 'expedition',
                rulesetVersion: ICE_SLIDE_EXPEDITION_RULESET_VERSION,
            },
        })
        expect(
            (
                options as {
                    context?: { competitionKey?: string }
                }
            ).context?.competitionKey
        ).toBeUndefined()
        expect(callbacks.onRunEnded).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'RUN ENDED', completed: false })
        )
        // The same local summary as a zero-score End, plus submission.
        expect(
            document
                .getElementById('expedition-summary')
                ?.classList.contains('hidden')
        ).toBe(false)
        expect(
            document.getElementById('expedition-summary-progress')?.textContent
        ).toBe('1 / 6 stages')
        handle.cleanup()
    })

    it('ends a zero-score Expedition run locally without submitting', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        await handle.start('expedition')
        handle.stop()

        expect(handle.getGame()!.getState().status).toBe('idle')
        expect(callbacks.onRunEnded).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'RUN ENDED', completed: false })
        )
        expect(saveGameScore).not.toHaveBeenCalled()
        // Zero-score End still renders the local Expedition summary.
        expect(
            document
                .getElementById('expedition-summary')
                ?.classList.contains('hidden')
        ).toBe(false)
        expect(
            document.getElementById('expedition-summary-seed')?.textContent
        ).toMatch(/^[0-9a-f]{32}$/)
        expect(
            document.getElementById('expedition-summary-progress')?.textContent
        ).toBe('0 / 6 stages')
        const gameData = handle.getGame()!.getGameData()
        expect(
            document.getElementById('expedition-summary-stars')?.textContent
        ).toBe(`0 / ${gameData.starsPossible} stars`)
        expect(
            document.getElementById('expedition-summary-moves')?.textContent
        ).toBe('0')
        expect(
            document.getElementById('expedition-summary-crystals')?.textContent
        ).toBe('0')
        expect(
            document.getElementById('expedition-summary-attempts')?.textContent
        ).toBe('Falls 0 · Resets 0')
        expect(
            document.getElementById('expedition-summary-time')?.textContent
        ).toBe('0:00')
        handle.cleanup()
    })

    it('hides a previous Expedition summary when another mode starts and ends', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        // A local Expedition End renders its summary in the result overlay.
        await handle.start('expedition')
        handle.stop()
        expect(
            document
                .getElementById('expedition-summary')
                ?.classList.contains('hidden')
        ).toBe(false)

        // Starting another mode must reset that stale summary so a manual End
        // in the new run cannot show the previous Expedition's statistics.
        await handle.start('campaign')
        handle.stop()
        expect(
            document
                .getElementById('expedition-summary')
                ?.classList.contains('hidden')
        ).toBe(true)
        handle.cleanup()
    })

    it('silences an unauthenticated Expedition score error', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        await handle.start('expedition')
        solveCurrentStage(handle)

        vi.mocked(saveGameScore).mockImplementation(
            (_id, _score, _onSuccess, onErrorCb) => {
                onErrorCb?.('You must be logged in to save scores', {
                    success: false,
                    code: 'UNAUTHENTICATED',
                })
                return Promise.resolve()
            }
        )
        handle.stop()

        expect(saveGameScore).toHaveBeenCalledTimes(1)
        expect(callbacks.onError).not.toHaveBeenCalled()
        handle.cleanup()
    })

    it('clears stale retry state when an Expedition start fails after Daily', async () => {
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        await handle.start('daily')
        const dailyRunKey = handle.getGame()!.getState().runKey

        // Expedition materialization blows up mid-start.
        vi.mocked(createIceSlideExpeditionRunDefinition).mockImplementationOnce(
            () => {
                throw new Error('gen failed')
            }
        )
        await expect(handle.start('expedition')).rejects.toThrow('gen failed')
        expect(callbacks.onError).toHaveBeenCalledWith(
            'Ice Slide Error',
            'gen failed'
        )
        expect(handle.getGame()).toBeNull()

        // failRun cleared the captured retry snapshot and the internal Daily
        // date/mode state: a later retry cannot silently relaunch the
        // previous Daily run.
        await handle.playAgain()
        const state = handle.getGame()!.getState()
        expect(state.mode).toBe('campaign')
        expect(state.runKey).toBe(CAMPAIGN_RUN_KEY)
        expect(state.runKey).not.toBe(dailyRunKey)
        expect(
            document.getElementById('daily-meta')?.classList.contains('hidden')
        ).toBe(true)
        handle.cleanup()
    })

    it('rejects Play Again in an objective mode when the retry snapshot is missing', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        // Activate Daily (objective mode) while the retry snapshot capture
        // yields null this once — objective mode is live with no captured run.
        vi.mocked(cloneIceSlideRunDefinition).mockImplementationOnce(
            () => null as never
        )
        await handle.start('daily')
        expect(handle.getGame()?.getState().mode).toBe('daily')

        await expect(handle.playAgain()).rejects.toThrow(
            'Ice Slide retry run is unavailable'
        )
        expect(handle.getGame()).toBeNull()
        handle.cleanup()
    })

    it('recreates the renderer when a generated Expedition stage changes size', async () => {
        // The first three stages are all 7×7, so the run reaches the
        // post-stage-2 route choice before resizing.
        vi.mocked(createIceSlideExpeditionSeed).mockReturnValueOnce(
            'renderer-resize-seed-8'
        )
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())

        await handle.start('expedition')
        const callsAfterStart = vi.mocked(setupPixiJS).mock.calls.length
        const keyByDirection: Record<'N' | 'E' | 'S' | 'W', string> = {
            N: 'ArrowUp',
            E: 'ArrowRight',
            S: 'ArrowDown',
            W: 'ArrowLeft',
        }

        // Play generated stages through the wired input so afterMove ensures
        // the renderer for each new board size. Same-size stages reuse the
        // renderer; the first size change recreates it. Expedition non-final
        // clears lock wired input behind the shared stage-clear overlay, so
        // Continue is clicked between stages; Safe is a no-op unless Continue
        // opened a route choice.
        let stage = handle.getGame()!.getState()
        let stageCounter = 0
        const maxStages = stage.stagesTotal
        for (;;) {
            expect(
                stageCounter,
                'No board-size change occurred across all generated stages'
            ).toBeLessThan(maxStages)
            stageCounter++
            const path = findSolution(stage.grid, stage.player)
            expect(path).not.toBeNull()
            for (const direction of path!) {
                window.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        key: keyByDirection[direction],
                        bubbles: true,
                    })
                )
            }
            await vi.waitFor(
                () => {
                    expect(
                        handle.getGame()?.getState().levelIndex
                    ).toBeGreaterThan(stage.levelIndex)
                },
                // Full stage-solution processing can exceed the 1s default
                // under CI load with coverage instrumentation.
                { timeout: 5000 }
            )
            // No-op for the final clear (status is won, input never locked).
            document.getElementById('stage-clear-continue-btn')?.click()
            document.getElementById('expedition-safe-btn')?.click()
            const next = handle.getGame()!.getState()
            if (next.rows === stage.rows && next.cols === stage.cols) {
                expect(vi.mocked(setupPixiJS).mock.calls.length).toBe(
                    callsAfterStart
                )
                stage = next
                continue
            }
            await vi.waitFor(
                () => {
                    expect(
                        vi.mocked(setupPixiJS).mock.calls.length
                    ).toBeGreaterThan(callsAfterStart)
                },
                { timeout: 5000 }
            )
            break
        }
        handle.cleanup()
        // Plays whole generated stages; much slower under coverage/CI load — default 5s flakes
    }, 30_000)

    it('tears down pointer and keyboard handlers on cleanup', async () => {
        const container = mountDom()
        const handle = await initializeIceSlide(container, baseCallbacks())
        await handle.start()

        const canvas = (await vi.mocked(setupPixiJS).mock.results.at(-1)!.value)
            .app.canvas as HTMLCanvasElement

        handle.cleanup()

        // The canvas is detached and its listeners removed: dispatching on it
        // or on the window must not reach the game's input handlers.
        expect(container.childNodes.length).toBe(0)
        const down = new Event('pointerdown') as Event & {
            clientX: number
            clientY: number
        }
        Object.assign(down, { clientX: 10, clientY: 10 })
        const up = new Event('pointerup') as Event & {
            clientX: number
            clientY: number
        }
        Object.assign(up, { clientX: 10, clientY: 60 })
        canvas.dispatchEvent(down)
        canvas.dispatchEvent(up)
        const keydown = new KeyboardEvent('keydown', {
            key: 'ArrowDown',
            bubbles: true,
            cancelable: true,
        })
        expect(window.dispatchEvent(keydown)).toBe(true)
        expect(keydown.defaultPrevented).toBe(false)
        expect(swipeToDirection).not.toHaveBeenCalled()
        expect(keyToDirection).not.toHaveBeenCalled()
        expect(handle.getGame()).toBeNull()
        handle.cleanup()
    })

    it('keeps the one-toast contract: toasts fire once per successful save, the result callback is not a second path', async () => {
        // The mocked saveGameScore mirrors the real scoreService contract:
        // success fires the window toasts from inside the save path, then
        // reports back. The display result (onRunEnded) must stay toast-free.
        const achievementToast = vi.fn()
        const challengeToast = vi.fn()
        window.showAchievementAward = achievementToast
        window.showChallengeComplete = challengeToast
        vi.mocked(saveGameScore).mockImplementationOnce(
            async (_gameId, _score, onSuccess) => {
                window.showAchievementAward?.([
                    {
                        id: 'ach-1',
                        name: 'Test',
                        description: 'Test achievement',
                        icon: '🏆',
                        rarity: AchievementRarity.COMMON,
                    },
                ])
                window.showChallengeComplete?.({
                    completedChallenges: [
                        {
                            id: 'c1',
                            name: 'Challenge',
                            description: 'Test challenge',
                            icon: '🎯',
                            xpReward: 10,
                        },
                    ],
                    xpEarned: 10,
                    levelUp: false,
                })
                onSuccess?.({
                    success: true,
                    newAchievements: [],
                })
            }
        )
        const callbacks = baseCallbacks()
        const container = mountDom()
        const handle = await initializeIceSlide(container, callbacks)

        await handle.start()
        handle.getGame()?.move('S')
        handle.stop()

        expect(saveGameScore).toHaveBeenCalledTimes(1)
        expect(achievementToast).toHaveBeenCalledTimes(1)
        expect(challengeToast).toHaveBeenCalledTimes(1)
        // The result callback reports the finish (pending) and the save
        // settlement (saved) — never a second toast path.
        expect(callbacks.onRunEnded).toHaveBeenCalledTimes(2)
        expect(callbacks.onRunEnded.mock.calls[1][0]).toMatchObject({
            saveStatus: 'saved',
        })
        handle.cleanup()
    })
})
