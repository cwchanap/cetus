import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('pixi.js', () => {
    const makeGraphics = function () {
        const g: Record<string, unknown> = {}
        for (const m of [
            'clear',
            'rect',
            'fill',
            'stroke',
            'circle',
            'roundRect',
            'star',
            'destroy',
        ]) {
            g[m] = vi.fn(() => g)
        }
        return g
    }
    const makeApp = function () {
        const canvas = document.createElement('canvas')
        Object.defineProperty(canvas, 'style', {
            value: {
                border: '',
                borderRadius: '',
                boxShadow: '',
                touchAction: '',
                width: '',
                maxWidth: '',
                maxHeight: '',
                height: '',
            },
            writable: true,
        })
        return {
            init: vi.fn().mockResolvedValue(undefined),
            canvas,
            stage: { addChild: vi.fn() },
            destroy: vi.fn(),
        }
    }
    return {
        Application: vi.fn(makeApp),
        Graphics: vi.fn(makeGraphics),
    }
})

import { Application } from 'pixi.js'
import {
    setupPixiJS,
    renderGrid,
    cleanup,
    swipeToDirection,
    keyToDirection,
} from './renderer'
import type { CellType, IceSlideState } from '@cetus/games/ice-slide/types'

function makeState(
    grid: CellType[][],
    overrides: Partial<IceSlideState> = {}
): IceSlideState {
    return {
        levelIndex: 0,
        levelName: 'test',
        rows: grid.length,
        cols: grid[0].length,
        grid,
        player: { row: 1, col: 1 },
        start: { row: 1, col: 1 },
        moves: 0,
        levelMoves: 0,
        parMoves: 0,
        objectiveIds: [],
        pendingRouteChoiceAfterStage: null,
        routeChoices: [],
        undoChargesAvailable: 0,
        undoChargesUsed: 0,
        starsPossible: 0,
        levelFalls: 0,
        levelResets: 0,
        crystalsCollected: 0,
        levelCrystalsCollected: 0,
        score: 0,
        elapsedSeconds: 0,
        status: 'playing',
        perfectLevels: 0,
        levelsCleared: 0,
        lastSlidePath: [],
        mode: 'campaign',
        runKey: 'ice-slide:campaign:g1:r1',
        runSchemaVersion: 1,
        generatorVersion: 1,
        rulesetVersion: 1,
        stagesTotal: 8,
        starsEarned: 0,
        falls: 0,
        resets: 0,
        stageSignatures: [],
        ...overrides,
    }
}

describe('ice-slide renderer', () => {
    let container: HTMLElement

    beforeEach(() => {
        container = document.createElement('div')
        document.body.appendChild(container)
    })

    afterEach(() => {
        container.remove()
        vi.clearAllMocks()
        vi.unstubAllGlobals()
    })

    it('initializes a PixiJS app sized to the grid', async () => {
        const rs = await setupPixiJS(container, 5, 7, 48)
        expect(rs.app.init).toHaveBeenCalledWith(
            expect.objectContaining({ width: 336, height: 240 })
        )
        expect(rs.cellSize).toBe(48)
        expect(container.contains(rs.app.canvas)).toBe(true)
        expect(rs.app.stage.addChild).toHaveBeenCalled()
    })

    it('caps the canvas CSS size at the logical board size on high-density displays', async () => {
        vi.stubGlobal('devicePixelRatio', 2)
        const rs = await setupPixiJS(container, 5, 7, 48)
        expect(rs.app.init).toHaveBeenCalledWith(
            expect.objectContaining({ resolution: 2 })
        )
        expect(rs.app.canvas.style.maxWidth).toBe('min(100%, 336px)')
        expect(rs.app.canvas.style.maxHeight).toBe('min(100%, 240px)')
    })

    it('never renders below resolution 1 on low-density displays', async () => {
        vi.stubGlobal('devicePixelRatio', 0.5)
        const rs = await setupPixiJS(container, 5, 7, 48)
        expect(rs.app.init).toHaveBeenCalledWith(
            expect.objectContaining({ resolution: 1 })
        )
    })

    it("throws a wrapped error when PixiJS init fails and leaves the container's other children alone", async () => {
        const newer = document.createElement('div')
        newer.id = 'newer-canvas'
        container.appendChild(newer)
        vi.mocked(Application).mockImplementationOnce(function () {
            throw new Error('pixi exploded')
        })
        await expect(setupPixiJS(container, 1, 1, 48)).rejects.toThrow(
            'Failed to initialize PixiJS'
        )
        // The container is shared — only OUR canvas may ever be cleared,
        // and the failed constructor appended none (I4).
        expect(container.contains(newer)).toBe(true)
    })

    it('leaves the app and container untouched when app.init rejects (no canvas acquired)', async () => {
        const newer = document.createElement('div')
        newer.id = 'newer-canvas'
        container.appendChild(newer)
        const failingApp = {
            init: vi.fn().mockRejectedValue(new Error('init failed')),
            canvas: document.createElement('canvas'),
            stage: { addChild: vi.fn() },
            destroy: vi.fn(),
        }
        vi.mocked(Application).mockImplementationOnce(function () {
            return failingApp as unknown as Application
        })
        await expect(setupPixiJS(container, 1, 1, 48)).rejects.toThrow(
            'Failed to initialize PixiJS'
        )
        // R41: cleanup keys on the canvas ACQUIRED from a successful init —
        // a rejected init means `destroy` would dereference the missing
        // renderer, so the app and the container are left alone.
        expect(failingApp.destroy).not.toHaveBeenCalled()
        expect(container.contains(newer)).toBe(true)
        expect(container.querySelector('canvas')).toBeNull()
    })

    // R41: init can reject BEFORE the renderer exists — real Pixi leaves
    // `renderer` unassigned, so the `canvas` getter dereferences undefined.
    // Cleanup must not turn that into a secondary TypeError masking the
    // original failure: rethrow the ORIGINAL error wrapped, touch nothing.
    it('rethrows the original error when init fails before any canvas exists', async () => {
        const newer = document.createElement('div')
        newer.id = 'newer-canvas'
        container.appendChild(newer)
        const failingApp = {
            init: vi
                .fn()
                .mockRejectedValue(new Error('autoDetectRenderer failed')),
            get canvas(): HTMLCanvasElement {
                throw new TypeError(
                    "Cannot read properties of undefined (reading 'canvas')"
                )
            },
            stage: { addChild: vi.fn() },
            destroy: vi.fn(),
        }
        vi.mocked(Application).mockImplementationOnce(function () {
            return failingApp as unknown as Application
        })
        await expect(setupPixiJS(container, 1, 1, 48)).rejects.toThrow(
            /Failed to initialize PixiJS: Error: autoDetectRenderer failed/
        )
        expect(failingApp.destroy).not.toHaveBeenCalled()
        expect(container.contains(newer)).toBe(true)
        expect(container.querySelector('canvas')).toBeNull()
    })

    // I4: a failure AFTER our canvas was appended (stage construction)
    // must remove OUR canvas only — the container is shared and may hold
    // a newer setup's canvas.
    it('removes its own canvas when the stage build fails after append', async () => {
        const { Graphics } = await import('pixi.js')
        vi.mocked(Graphics).mockImplementationOnce(function () {
            throw new Error('stage boom')
        })
        const newer = document.createElement('div')
        newer.id = 'newer-canvas'
        container.appendChild(newer)
        await expect(setupPixiJS(container, 1, 1, 48)).rejects.toThrow(
            'Failed to initialize PixiJS'
        )
        expect(container.contains(newer)).toBe(true)
        expect(container.querySelector('canvas')).toBeNull()
    })

    it('renders every cell type, slide trail, and player without throwing', async () => {
        const rs = await setupPixiJS(container, 2, 10, 48)
        const grid: CellType[][] = [
            [
                'wall',
                'ice',
                'goal',
                'rock',
                'hazard',
                'crystal',
                'snow',
                'fragile',
                'collapsed',
                'start',
            ],
            [
                'wall',
                'ice',
                'ice',
                'ice',
                'ice',
                'ice',
                'ice',
                'ice',
                'ice',
                'wall',
            ],
        ]
        const state = makeState(grid, {
            player: { row: 1, col: 2 },
            lastSlidePath: [
                { row: 1, col: 1 },
                { row: 1, col: 2 },
            ],
        })
        expect(() => renderGrid(rs, state)).not.toThrow()
        expect(rs.gridGraphic.clear).toHaveBeenCalled()
        expect(rs.gridGraphic.rect).toHaveBeenCalled()
        expect(rs.gridGraphic.circle).toHaveBeenCalled()
        expect(rs.gridGraphic.star).toHaveBeenCalled()
        expect(rs.gridGraphic.roundRect).toHaveBeenCalled()
        cleanup(rs)
        expect(rs.gridGraphic.destroy).toHaveBeenCalled()
        expect(rs.app.destroy).toHaveBeenCalledWith(true)
    })

    it('renders snow with an inset field and offset bands', async () => {
        const rs = await setupPixiJS(container, 1, 1, 48)
        const grid: CellType[][] = [['snow']]

        renderGrid(rs, makeState(grid, { player: { row: 0, col: 0 } }))

        const rectCalls = vi.mocked(rs.gridGraphic.rect).mock.calls
        const roundRectCalls = vi.mocked(rs.gridGraphic.roundRect).mock.calls

        expect(rectCalls.length).toBeGreaterThanOrEqual(2)
        expect(roundRectCalls.length).toBeGreaterThanOrEqual(3)
        expect(roundRectCalls[0]).toEqual([6, 6, 36, 36, 5])
        expect(roundRectCalls.slice(1).length).toBeGreaterThanOrEqual(2)
        expect(
            roundRectCalls.slice(1).every(([x, y]) => x !== 6 || y !== 6)
        ).toBe(true)
    })

    it('renders fragile with a visible segmented crack', async () => {
        const rs = await setupPixiJS(container, 1, 2, 48)
        renderGrid(
            rs,
            makeState([['fragile', 'ice']], { player: { row: 0, col: 1 } })
        )

        const calls = vi.mocked(rs.gridGraphic.roundRect).mock.calls
        expect(calls).toContainEqual([13, 9, 3, 14, 1])
        expect(calls).toContainEqual([15, 20, 13, 3, 1])
        expect(calls).toContainEqual([25, 20, 3, 15, 1])
    })

    it('renders collapsed as a hollow broken surface', async () => {
        const rs = await setupPixiJS(container, 1, 2, 48)
        renderGrid(
            rs,
            makeState([['collapsed', 'ice']], { player: { row: 0, col: 1 } })
        )

        const calls = vi.mocked(rs.gridGraphic.roundRect).mock.calls
        expect(calls).toContainEqual([7, 7, 34, 34, 5])
        expect(calls).toContainEqual([14, 14, 20, 20, 4])
    })

    it('maps swipe deltas to cardinal directions', () => {
        expect(swipeToDirection(0, 0)).toBeNull()
        expect(swipeToDirection(10, 0)).toBeNull()
        expect(swipeToDirection(30, 5)).toBe('E')
        expect(swipeToDirection(-30, 5)).toBe('W')
        expect(swipeToDirection(5, 30)).toBe('S')
        expect(swipeToDirection(5, -30)).toBe('N')
        expect(swipeToDirection(5, 5, 100)).toBeNull()
    })

    it('maps keyboard keys to directions', () => {
        expect(keyToDirection('ArrowUp')).toBe('N')
        expect(keyToDirection('w')).toBe('N')
        expect(keyToDirection('W')).toBe('N')
        expect(keyToDirection('ArrowRight')).toBe('E')
        expect(keyToDirection('d')).toBe('E')
        expect(keyToDirection('D')).toBe('E')
        expect(keyToDirection('ArrowDown')).toBe('S')
        expect(keyToDirection('s')).toBe('S')
        expect(keyToDirection('S')).toBe('S')
        expect(keyToDirection('ArrowLeft')).toBe('W')
        expect(keyToDirection('a')).toBe('W')
        expect(keyToDirection('A')).toBe('W')
        expect(keyToDirection('Enter')).toBeNull()
        expect(keyToDirection('q')).toBeNull()
    })
})
