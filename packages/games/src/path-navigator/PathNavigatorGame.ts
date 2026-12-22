// Path Navigator game implementation using BaseGame framework
import { BaseGame } from '../core/BaseGame'
import { definedValues } from '../core/definedValues'
import type {
    BaseGameConfig,
    BaseGameCallbacks,
    ScoringConfig,
} from '../core/types'
import { GameID } from '@cetus/shared/games'
import type {
    PathNavigatorState,
    PathNavigatorConfig,
    PathNavigatorStats,
    Point,
    CollisionResult,
    GameLevel,
    GamePath,
    PathSegment,
} from './types'
import {
    pointInCircle,
    quadraticBezierPoint,
    distance,
} from '../shared/geometry'

// Default configuration for Path Navigator game
export const DEFAULT_PATH_NAVIGATOR_CONFIG: Omit<
    PathNavigatorConfig,
    'submitScore'
> = {
    // BaseGameConfig
    duration: 60, // 60 seconds
    pausable: true,
    resettable: true,
    // PathNavigatorConfig
    gameWidth: 800,
    gameHeight: 600,
    cursorRadius: 8,
    pathColor: 0x00ffff, // Cyan
    cursorColor: 0xff00ff, // Magenta
    goalColor: 0x00ff00, // Green
    backgroundColor: 0x000000, // Black
    outOfBoundsColor: 0xff0000, // Red
}

export const GAME_LEVELS: GameLevel[] = [
    // Level 1: Easy - Wide straight path
    {
        id: 1,
        name: 'Easy Path',
        difficulty: 'easy',
        basePoints: 100,
        timeBonus: 2,
        path: {
            startPoint: { x: 50, y: 300 },
            endPoint: { x: 750, y: 300 },
            totalWidth: 80,
            segments: [
                {
                    start: { x: 50, y: 300 },
                    end: { x: 750, y: 300 },
                    width: 80,
                    type: 'straight',
                },
            ],
        },
    },
    // Level 2: Medium - Path with gentle curves
    {
        id: 2,
        name: 'Curved Path',
        difficulty: 'medium',
        basePoints: 200,
        timeBonus: 3,
        path: {
            startPoint: { x: 50, y: 150 },
            endPoint: { x: 750, y: 450 },
            totalWidth: 60,
            segments: [
                {
                    start: { x: 50, y: 150 },
                    end: { x: 300, y: 300 },
                    width: 60,
                    type: 'curve',
                    controlPoint: { x: 150, y: 100 },
                },
                {
                    start: { x: 300, y: 300 },
                    end: { x: 500, y: 200 },
                    width: 60,
                    type: 'curve',
                    controlPoint: { x: 400, y: 150 },
                },
                {
                    start: { x: 500, y: 200 },
                    end: { x: 750, y: 450 },
                    width: 60,
                    type: 'curve',
                    controlPoint: { x: 650, y: 350 },
                },
            ],
        },
    },
    // Level 3: Hard - Narrow zigzag path
    {
        id: 3,
        name: 'Zigzag Path',
        difficulty: 'hard',
        basePoints: 300,
        timeBonus: 4,
        path: {
            startPoint: { x: 50, y: 100 },
            endPoint: { x: 750, y: 500 },
            totalWidth: 40,
            segments: [
                {
                    start: { x: 50, y: 100 },
                    end: { x: 200, y: 200 },
                    width: 40,
                    type: 'straight',
                },
                {
                    start: { x: 200, y: 200 },
                    end: { x: 350, y: 100 },
                    width: 40,
                    type: 'straight',
                },
                {
                    start: { x: 350, y: 100 },
                    end: { x: 500, y: 300 },
                    width: 40,
                    type: 'straight',
                },
                {
                    start: { x: 500, y: 300 },
                    end: { x: 650, y: 150 },
                    width: 40,
                    type: 'straight',
                },
                {
                    start: { x: 650, y: 150 },
                    end: { x: 750, y: 500 },
                    width: 40,
                    type: 'straight',
                },
            ],
        },
    },
    // Level 4: Expert - Very narrow spiral path
    {
        id: 4,
        name: 'Spiral Path',
        difficulty: 'expert',
        basePoints: 500,
        timeBonus: 5,
        path: {
            startPoint: { x: 400, y: 50 },
            endPoint: { x: 400, y: 300 },
            totalWidth: 25,
            segments: [
                {
                    start: { x: 400, y: 50 },
                    end: { x: 600, y: 150 },
                    width: 25,
                    type: 'curve',
                    controlPoint: { x: 550, y: 75 },
                },
                {
                    start: { x: 600, y: 150 },
                    end: { x: 500, y: 350 },
                    width: 25,
                    type: 'curve',
                    controlPoint: { x: 650, y: 250 },
                },
                {
                    start: { x: 500, y: 350 },
                    end: { x: 200, y: 300 },
                    width: 25,
                    type: 'curve',
                    controlPoint: { x: 350, y: 400 },
                },
                {
                    start: { x: 200, y: 300 },
                    end: { x: 300, y: 150 },
                    width: 25,
                    type: 'curve',
                    controlPoint: { x: 150, y: 225 },
                },
                {
                    start: { x: 300, y: 150 },
                    end: { x: 400, y: 300 },
                    width: 25,
                    type: 'curve',
                    controlPoint: { x: 350, y: 200 },
                },
            ],
        },
    },
]

export class PathNavigatorGame extends BaseGame<
    PathNavigatorState,
    PathNavigatorConfig,
    PathNavigatorStats
> {
    /** Display-only accumulated time bonus (HPA-1292); never feeds scoring. */
    private timeBonusTotal = 0

    /** Wall-clock instant of the last pause (I2: pause-aware play clocks). */
    private pausedAtWallClock: number | null = null

    constructor(
        config: Partial<PathNavigatorConfig> &
            Pick<BaseGameConfig, 'submitScore'>,
        callbacks: BaseGameCallbacks = {},
        scoringConfig?: ScoringConfig
    ) {
        const fullConfig: PathNavigatorConfig = {
            ...DEFAULT_PATH_NAVIGATOR_CONFIG,
            ...definedValues(config),
        }
        super(
            GameID.PATH_NAVIGATOR,
            fullConfig,
            callbacks,
            scoringConfig ?? {
                basePoints: 0,
                timeBonus: false, // Path Navigator computes its own per-level bonuses
            }
        )
    }

    createInitialState(): PathNavigatorState {
        return {
            // BaseGameState fields
            score: 0,
            timeRemaining: this.config.duration,
            isActive: false,
            isPaused: false,
            isGameOver: false,
            gameStarted: false,
            // PathNavigatorState fields
            currentLevel: 1,
            isGameWon: false,
            gameStartTime: null,
            cursor: {
                x: GAME_LEVELS[0].path.startPoint.x,
                y: GAME_LEVELS[0].path.startPoint.y,
                radius: this.config.cursorRadius,
                isVisible: true,
            },
            isOnPath: true,
            hasReachedGoal: false,
            totalLevels: GAME_LEVELS.length,
            levelStartTime: null,
            isBoundaryDetectionEnabled: false, // Start disabled until user reaches start position
        }
    }

    protected onGameStart(): void {
        this.state.gameStartTime = Date.now()
        this.state.levelStartTime = Date.now()
        this.state.isBoundaryDetectionEnabled = false

        // Position cursor at start of first level
        const startPoint = GAME_LEVELS[0].path.startPoint
        this.state.cursor.x = startPoint.x
        this.state.cursor.y = startPoint.y
    }

    protected onGamePause(): void {
        this.pausedAtWallClock = Date.now()
    }

    protected onGameResume(): void {
        // Pause-aware play clocks (I2, as R10 did for Reflex lifetimes):
        // rebase the run and level starts by the paused duration so Help/
        // Records pauses never consume the level time bonus or inflate the
        // elapsed-time stats.
        if (this.pausedAtWallClock !== null) {
            const pausedFor = Date.now() - this.pausedAtWallClock
            this.pausedAtWallClock = null
            if (this.state.gameStartTime !== null) {
                this.state.gameStartTime += pausedFor
            }
            if (this.state.levelStartTime !== null) {
                this.state.levelStartTime += pausedFor
            }
        }
    }

    protected onGameReset(): void {
        this.state.gameStartTime = null
        this.state.levelStartTime = null
        this.timeBonusTotal = 0
        this.pausedAtWallClock = null
    }

    update(_deltaTime: number): void {
        // Game logic is driven by player input (updatePlayerPosition)
    }

    render(): void {
        // Rendering is handled by the renderer
    }

    cleanup(): void {
        // No internal resources to clean up (timer managed by BaseGame)
    }

    getGameStats(): PathNavigatorStats {
        // Pause-aware play clock (I2): a run ended while paused must not
        // count the ongoing pause into the final elapsed statistics.
        const now =
            this.pausedAtWallClock !== null
                ? this.pausedAtWallClock
                : Date.now()
        const totalTime = this.state.gameStartTime
            ? (now - this.state.gameStartTime) / 1000
            : 0

        return {
            finalScore: this.state.score,
            timeElapsed: Math.floor(totalTime),
            gameCompleted: this.state.isGameOver,
            levelsCompleted: this.getLevelsCompleted(),
            totalTime,
            averageTimePerLevel:
                this.state.currentLevel > 1
                    ? totalTime / (this.state.currentLevel - 1)
                    : 0,
            pathViolations:
                this.state.isGameOver && !this.state.isGameWon ? 1 : 0,
            perfectLevels: this.getPerfectLevels(),
            timeBonusTotal: this.timeBonusTotal,
        }
    }

    protected getGameData(): Record<string, unknown> {
        return {
            pathsCompleted: this.getLevelsCompleted(),
            perfectPaths: this.getPerfectLevels(),
        }
    }

    // --- Path Navigator-specific public API (input handlers) ---

    /**
     * Update the player's cursor position and run collision/progress checks.
     */
    updatePlayerPosition(x: number, y: number): CollisionResult {
        if (
            !this.state.isActive ||
            this.state.isPaused ||
            this.state.isGameOver
        ) {
            return { isOnPath: true, hasReachedGoal: false }
        }

        const previous = {
            x: this.state.cursor.x,
            y: this.state.cursor.y,
        }
        this.state.cursor.x = x
        this.state.cursor.y = y

        const currentLevel = GAME_LEVELS[this.state.currentLevel - 1]

        // Enable boundary detection immediately for keyboard controls
        this.state.isBoundaryDetectionEnabled = true

        const collisionResult = this.checkMovement(
            previous,
            { x, y },
            currentLevel.path,
            this.state.cursor.radius
        )

        this.state.isOnPath = collisionResult.isOnPath
        this.state.hasReachedGoal = collisionResult.hasReachedGoal

        // Check if player went out of bounds
        if (!collisionResult.isOnPath) {
            this.end().catch((err: unknown) =>
                console.error('PathNavigator end failed', err)
            )
        }

        // Check if goal reached
        if (collisionResult.hasReachedGoal) {
            this.completeLevel()
        }

        return collisionResult
    }

    /**
     * Set the cursor position without running collision checks.
     */
    setCursorPosition(x: number, y: number): void {
        this.state.cursor.x = x
        this.state.cursor.y = y
    }

    /**
     * Get the current level definition.
     */
    getCurrentLevel(): GameLevel {
        return GAME_LEVELS[this.state.currentLevel - 1]
    }

    /**
     * Get the active configuration.
     */
    getConfig(): PathNavigatorConfig {
        return { ...this.config }
    }

    // --- Internal helpers ---

    private getLevelsCompleted(): number {
        return this.state.isGameWon
            ? GAME_LEVELS.length
            : Math.max(0, this.state.currentLevel - 1)
    }

    private getPerfectLevels(): number {
        return this.state.isGameWon ? GAME_LEVELS.length : 0
    }

    private completeLevel(): void {
        const currentLevel = GAME_LEVELS[this.state.currentLevel - 1]
        const levelTime = this.state.levelStartTime
            ? (Date.now() - this.state.levelStartTime) / 1000
            : 0
        const timeBonus = Math.max(
            0,
            Math.floor((15 - levelTime) * currentLevel.timeBonus)
        )

        // Add score through the score manager so it integrates with the UI
        // and achievement system.
        this.timeBonusTotal += timeBonus
        this.addScore(currentLevel.basePoints + timeBonus, 'level_complete')

        // Check if all levels completed
        if (this.state.currentLevel >= GAME_LEVELS.length) {
            this.state.isGameWon = true
            this.end().catch((err: unknown) =>
                console.error('PathNavigator end failed', err)
            )
            return
        }

        // Move to next level
        this.state.currentLevel++
        this.state.levelStartTime = Date.now()
        this.state.isBoundaryDetectionEnabled = false // Disable for new level

        // Position cursor at start of next level
        const nextLevel = GAME_LEVELS[this.state.currentLevel - 1]
        const startPoint = nextLevel.path.startPoint
        this.state.cursor.x = startPoint.x
        this.state.cursor.y = startPoint.y
        this.state.hasReachedGoal = false

        // The addScore above emitted score-update before the transition;
        // notify now so session projections see the new level immediately.
        this.emitStateChange()
    }

    /**
     * Validate the straight-line movement between the previous cursor
     * position and a new sample so a fast drag cannot skip over off-path
     * space. Reaching the goal buffer at any point along the way counts.
     */
    private checkMovement(
        from: Point,
        to: Point,
        path: GamePath,
        tolerance: number
    ): CollisionResult {
        const samples = Math.ceil(distance(from, to) / Math.max(1, tolerance))
        for (let i = 1; i <= samples; i++) {
            const t = i / samples
            const result = this.checkCollision(
                {
                    x: from.x + (to.x - from.x) * t,
                    y: from.y + (to.y - from.y) * t,
                },
                path,
                tolerance
            )
            if (!result.isOnPath || result.hasReachedGoal) {
                return result
            }
        }
        return { isOnPath: true, hasReachedGoal: false }
    }

    private checkCollision(
        cursorPos: Point,
        path: GamePath,
        tolerance: number
    ): CollisionResult {
        // Add buffer zones for start and end points
        const START_BUFFER = 30 // Larger buffer for start position
        const END_BUFFER = 25 // Buffer for end position

        // Check if cursor is near start position (always safe)
        if (pointInCircle(cursorPos, path.startPoint, START_BUFFER)) {
            return { isOnPath: true, hasReachedGoal: false }
        }

        // Check if cursor is near end position (goal reached)
        if (pointInCircle(cursorPos, path.endPoint, END_BUFFER)) {
            return { isOnPath: true, hasReachedGoal: true }
        }

        // Check if cursor is on any path segment
        for (const segment of path.segments) {
            if (this.isPointOnSegment(cursorPos, segment, tolerance)) {
                return { isOnPath: true, hasReachedGoal: false }
            }
        }

        return { isOnPath: false, hasReachedGoal: false }
    }

    private isPointOnSegment(
        point: Point,
        segment: PathSegment,
        tolerance: number
    ): boolean {
        if (segment.type === 'straight') {
            return this.isPointOnLine(
                point,
                segment.start,
                segment.end,
                segment.width / 2 + tolerance
            )
        } else if (segment.type === 'curve' && segment.controlPoint) {
            return this.isPointOnBezier(
                point,
                segment.start,
                segment.controlPoint,
                segment.end,
                segment.width / 2 + tolerance
            )
        }
        return false
    }

    private isPointOnLine(
        point: Point,
        lineStart: Point,
        lineEnd: Point,
        tolerance: number
    ): boolean {
        const A = point.x - lineStart.x
        const B = point.y - lineStart.y
        const C = lineEnd.x - lineStart.x
        const D = lineEnd.y - lineStart.y

        const dot = A * C + B * D
        const lenSq = C * C + D * D

        if (lenSq === 0) {
            return false
        }

        const param = dot / lenSq

        if (param < 0 || param > 1) {
            return false
        }

        const xx = lineStart.x + param * C
        const yy = lineStart.y + param * D

        const dx = point.x - xx
        const dy = point.y - yy
        return dx * dx + dy * dy <= tolerance * tolerance
    }

    private isPointOnBezier(
        point: Point,
        start: Point,
        control: Point,
        end: Point,
        tolerance: number
    ): boolean {
        // Simplified bezier curve collision - sample points along curve
        const samples = 50
        for (let i = 0; i <= samples; i++) {
            const t = i / samples
            const bezierPoint = quadraticBezierPoint(t, start, control, end)
            if (distance(point, bezierPoint) <= tolerance) {
                return true
            }
        }
        return false
    }

    private emitStateChange(): void {
        if (this.callbacks.onStateChange) {
            this.callbacks.onStateChange(this.getState())
        }
        this.emit('state-change', { state: this.getState() })
    }
}

export default PathNavigatorGame
