// ReflexGame (BaseGame framework) unit tests
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ReflexGame, DEFAULT_REFLEX_CONFIG } from './ReflexGame'

// Injected score transport so saveFinalScore never hits a network path
const submitScore = vi.fn().mockResolvedValue({
    success: true,
    newAchievements: [],
})

describe('ReflexGame', () => {
    let game: ReflexGame

    beforeEach(() => {
        // restoreAllMocks clears module-mock implementations
        submitScore.mockClear()
        submitScore.mockResolvedValue({ success: true, newAchievements: [] })
        vi.useFakeTimers()
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ newAchievements: [] }),
            })
        )
        game = new ReflexGame({ submitScore })
    })

    afterEach(() => {
        game.destroy()
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
    })

    describe('createInitialState', () => {
        it('creates a zeroed state with a populated grid', () => {
            const state = game.getState()
            expect(state.score).toBe(0)
            expect(state.timeRemaining).toBe(60)
            expect(state.isActive).toBe(false)
            expect(state.isGameOver).toBe(false)
            expect(state.gameStarted).toBe(false)
            expect(state.objects).toEqual([])
            expect(state.totalClicks).toBe(0)
            expect(state.correctClicks).toBe(0)
            expect(state.incorrectClicks).toBe(0)
            expect(state.coinsCollected).toBe(0)
            expect(state.bombsHit).toBe(0)
            expect(state.missedCoins).toBe(0)
            expect(state.gameHistory).toEqual([])
        })

        it('builds a grid matching the configured dimensions', () => {
            const grid = game.getGrid()
            expect(grid).toHaveLength(12)
            expect(grid[0]).toHaveLength(12)
            expect(grid[0][0]).toEqual({
                id: 'cell-0-0',
                row: 0,
                col: 0,
                x: 0,
                y: 0,
            })
            expect(grid[11][11]).toEqual({
                id: 'cell-11-11',
                row: 11,
                col: 11,
                x: 440,
                y: 440,
            })
        })
    })

    describe('start', () => {
        it('marks the game as active and started', () => {
            game.start()
            const state = game.getState()
            expect(state.isActive).toBe(true)
            expect(state.gameStarted).toBe(true)
            expect(state.isGameOver).toBe(false)
        })

        it('does not restart if already active', () => {
            game.start()
            vi.advanceTimersByTime(100)
            game.start()
            // Only one spawn timer should be running; advancing 1s spawns once
            vi.advanceTimersByTime(1000)
            expect(game.getActiveObjects()).toHaveLength(1)
        })
    })

    describe('end', () => {
        it('stops the game and fires onEnd with stats', async () => {
            const onEnd = vi.fn()
            const g = new ReflexGame(
                {
                    submitScore,
                },
                { onEnd }
            )
            g.start()
            await g.end()

            const state = g.getState()
            expect(state.isActive).toBe(false)
            expect(state.isGameOver).toBe(true)
            expect(onEnd).toHaveBeenCalledTimes(1)
            const [score, stats] = onEnd.mock.calls[0]
            expect(score).toBe(0)
            expect(stats.accuracy).toBe(0)
            g.destroy()
        })
    })

    describe('timer countdown', () => {
        it('counts down via the framework GameTimer', () => {
            const onTimeUpdate = vi.fn()
            const g = new ReflexGame(
                {
                    submitScore,
                },
                { onTimeUpdate }
            )
            g.start()

            vi.advanceTimersByTime(1000)
            expect(onTimeUpdate).toHaveBeenCalledWith(59)

            vi.advanceTimersByTime(1000)
            expect(onTimeUpdate).toHaveBeenCalledWith(58)
            g.destroy()
        })

        it('ends the game when time reaches zero', async () => {
            const onEnd = vi.fn()
            const g = new ReflexGame(
                {
                    submitScore,
                    duration: 2,
                },
                { onEnd }
            )
            g.start()

            vi.advanceTimersByTime(2000)
            await vi.runAllTimersAsync()

            const state = g.getState()
            expect(state.isGameOver).toBe(true)
            expect(onEnd).toHaveBeenCalled()
            g.destroy()
        })
    })

    describe('object spawning', () => {
        it('spawns objects at the configured interval', () => {
            game.start()

            vi.advanceTimersByTime(1000)
            expect(game.getActiveObjects()).toHaveLength(1)

            vi.advanceTimersByTime(1000)
            expect(game.getActiveObjects()).toHaveLength(2)
        })

        it('assigns valid type and cell to spawned objects', () => {
            game.start()
            vi.advanceTimersByTime(1000)

            const obj = game.getActiveObjects()[0]
            expect(['coin', 'bomb']).toContain(obj.type)
            expect(obj.isActive).toBe(true)
            expect(obj.clicked).toBe(false)
            expect(obj.cell.row).toBeGreaterThanOrEqual(0)
            expect(obj.cell.row).toBeLessThan(12)
            expect(obj.cell.col).toBeGreaterThanOrEqual(0)
            expect(obj.cell.col).toBeLessThan(12)
        })

        it('does not spawn in occupied cells', () => {
            game.start()
            for (let i = 0; i < 10; i++) {
                vi.advanceTimersByTime(1000)
            }

            const active = game.getActiveObjects()
            const seen = new Set<string>()
            active.forEach(obj => {
                const key = `${obj.cell.row}-${obj.cell.col}`
                expect(seen.has(key)).toBe(false)
                seen.add(key)
            })
        })

        it('respects coin-to-bomb ratio approximately', () => {
            game.start()
            for (let i = 0; i < 100; i++) {
                vi.advanceTimersByTime(1000)
                vi.advanceTimersByTime(2000) // let objects expire
            }

            const history = game.getState().gameHistory
            const coins = history.filter(h => h.type === 'coin').length
            const bombs = history.filter(h => h.type === 'bomb').length

            if (coins > 0 && bombs > 0) {
                const ratio = coins / bombs
                expect(ratio).toBeGreaterThan(1.0)
                expect(ratio).toBeLessThan(4.0)
            }
        })

        it('handles no-available-cells gracefully with tiny grid', () => {
            const small = new ReflexGame({
                submitScore,
                gridSize: 1,
                spawnInterval: 0.01,
            })
            small.start()
            vi.advanceTimersByTime(100)
            vi.advanceTimersByTime(100)
            expect(small.getActiveObjects().length).toBeLessThanOrEqual(1)
            small.destroy()
        })
    })

    describe('object expiration', () => {
        it('expires objects after their lifetime', () => {
            game.start()
            vi.advanceTimersByTime(1000)
            expect(game.getActiveObjects()).toHaveLength(1)

            vi.advanceTimersByTime(1000)
            expect(game.getActiveObjects()).toHaveLength(2)

            vi.advanceTimersByTime(1000)
            game.cleanupExpiredObjects()
            expect(game.getActiveObjects()).toHaveLength(2)
        })

        it('applies penalty for missed coins (clamped to >= 0)', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5) // always coins
            game.start()
            vi.advanceTimersByTime(1000)
            vi.advanceTimersByTime(2100)

            const state = game.getState()
            expect(state.missedCoins).toBe(1)
            // ScoreManager clamps to >= 0
            expect(state.score).toBe(0)
        })
    })

    describe('click handling', () => {
        it('handles coin clicks and awards points', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5) // always coins
            game.start()
            vi.advanceTimersByTime(1000)

            const coin = game.getActiveObjects()[0]
            const result = game.handleCellClick(coin.cell.row, coin.cell.col)

            expect(result).toEqual({ hit: true, points: 10 })
            expect(game.getState().score).toBe(10)
            expect(game.getState().coinsCollected).toBe(1)
            expect(game.getState().correctClicks).toBe(1)
        })

        it('handles bomb clicks and tracks incorrect clicks', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.95) // always bombs
            game.start()
            vi.advanceTimersByTime(1000)

            const bomb = game.getActiveObjects()[0]
            const result = game.handleCellClick(bomb.cell.row, bomb.cell.col)

            expect(result).toEqual({ hit: true, points: -15 })
            // Score clamped to 0 by ScoreManager
            expect(game.getState().score).toBe(0)
            expect(game.getState().bombsHit).toBe(1)
            expect(game.getState().incorrectClicks).toBe(1)
        })

        it('handles empty cell clicks without scoring', () => {
            game.start()
            const result = game.handleCellClick(5, 5)

            expect(result).toEqual({ hit: false, points: 0 })
            expect(game.getState().totalClicks).toBe(1)
            expect(game.getState().score).toBe(0)
        })

        it('emits state-change on empty-cell misses so listeners see the new click count', () => {
            const onStateChange = vi.fn()
            game.on('state-change', onStateChange)
            game.start()
            const callsBefore = onStateChange.mock.calls.length

            const result = game.handleCellClick(5, 5)

            expect(result).toEqual({ hit: false, points: 0 })
            expect(game.getState().totalClicks).toBe(1)
            expect(onStateChange).toHaveBeenCalledTimes(callsBefore + 1)
            expect(
                onStateChange.mock.calls[onStateChange.mock.calls.length - 1][0]
            ).toMatchObject({
                type: 'state-change',
                data: { state: { totalClicks: 1 } },
            })
        })

        it('does not handle clicks when game is inactive', () => {
            const result = game.handleCellClick(5, 5)
            expect(result).toEqual({ hit: false, points: 0 })
            expect(game.getState().totalClicks).toBe(0)
        })
    })

    describe('statistics', () => {
        it('calculates accuracy correctly', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5) // always coins
            game.start()

            for (let i = 0; i < 3; i++) {
                vi.advanceTimersByTime(1000)
                const objects = game.getActiveObjects()
                if (objects.length > 0) {
                    game.handleCellClick(
                        objects[0].cell.row,
                        objects[0].cell.col
                    )
                }
            }

            game.handleCellClick(0, 0) // empty cell

            const state = game.getState()
            expect(state.totalClicks).toBe(4)
            expect(state.correctClicks).toBe(3)
        })

        it('tracks game history on click', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5)
            game.start()
            vi.advanceTimersByTime(1000)

            const objects = game.getActiveObjects()
            game.handleCellClick(objects[0].cell.row, objects[0].cell.col)

            const history = game.getState().gameHistory
            expect(history).toHaveLength(1)
            expect(history[0]).toMatchObject({
                type: 'coin',
                clicked: true,
                pointsAwarded: 10,
            })
            expect(history[0].timeToClick).toBeTypeOf('number')
        })

        it('getGameStats reports accuracy and reaction time', async () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5)
            game.start()
            vi.advanceTimersByTime(1000)

            const objects = game.getActiveObjects()
            expect(objects.length).toBeGreaterThan(0)

            vi.advanceTimersByTime(100)
            game.handleCellClick(objects[0].cell.row, objects[0].cell.col)

            await game.end()
            const stats = game.getGameStats()
            expect(stats.accuracy).toBeGreaterThan(0)
            expect(stats.averageReactionTime).toBeGreaterThan(0)
        })

        it('getGameData returns the reflex stat contract', () => {
            const data = (
                game as unknown as {
                    getGameData: () => Record<string, unknown>
                }
            ).getGameData()
            expect(data).toMatchObject({
                coinsCollected: 0,
                bombsHit: 0,
                missedCoins: 0,
                accuracy: 0,
                totalClicks: 0,
            })
        })
    })

    describe('reset', () => {
        it('resets state to initial values', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5)
            game.start()
            vi.advanceTimersByTime(1000)
            const obj = game.getActiveObjects()[0]
            game.handleCellClick(obj.cell.row, obj.cell.col)

            game.reset()

            const state = game.getState()
            expect(state.score).toBe(0)
            expect(state.coinsCollected).toBe(0)
            expect(state.totalClicks).toBe(0)
            expect(state.objects).toEqual([])
            expect(state.isGameOver).toBe(false)
            expect(state.gameStarted).toBe(false)
        })
    })

    describe('pause / resume', () => {
        it('stops the spawn timer while paused', () => {
            game.start()
            vi.advanceTimersByTime(1000)
            const before = game.getActiveObjects().length

            game.pause()
            // While paused the spawn interval does not fire, so no new
            // objects are added beyond what existed at pause time.
            vi.advanceTimersByTime(500)
            const spawnTimerId = (
                game as unknown as { spawnTimerId: number | null }
            ).spawnTimerId
            expect(spawnTimerId).toBeNull()
            expect(game.getActiveObjects().length).toBe(before)

            game.resume()
            const resumedTimerId = (
                game as unknown as { spawnTimerId: number | null }
            ).spawnTimerId
            expect(resumedTimerId).not.toBeNull()
        })

        it('preserves the remaining spawn delay across pause and resume', () => {
            game.start()
            vi.advanceTimersByTime(1400)
            expect(game.getActiveObjects()).toHaveLength(1)

            game.pause()
            vi.advanceTimersByTime(10_000)
            game.resume()

            // 600ms remained until the next 1s spawn when the run paused;
            // resume waits only that long instead of restarting a full interval.
            vi.advanceTimersByTime(599)
            expect(game.getActiveObjects()).toHaveLength(1)
            vi.advanceTimersByTime(1)
            expect(game.getActiveObjects()).toHaveLength(2)
        })

        it('does not count paused time when a listener pauses during spawn', () => {
            game.on('state-change', () => {
                if (
                    game.getState().objects.length > 0 &&
                    !game.getState().isPaused
                ) {
                    game.pause()
                }
            })
            game.start()

            vi.advanceTimersByTime(1000)
            expect(game.getActiveObjects()).toHaveLength(1)
            expect(game.getState().isPaused).toBe(true)

            vi.advanceTimersByTime(500)
            game.resume()

            vi.advanceTimersByTime(999)
            expect(game.getActiveObjects()).toHaveLength(1)
            vi.advanceTimersByTime(1)
            expect(game.getActiveObjects()).toHaveLength(2)
        })

        it('re-bases each object expiry by the paused duration so no unfair missed-coin penalty applies', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5) // always coins
            game.start()
            vi.advanceTimersByTime(1000)

            const coin = game.getActiveObjects()[0]
            const originalExpiration = coin.expirationTime

            game.pause()
            // Wall-clock runs well past the coin's original expiry while paused.
            vi.advanceTimersByTime(10_000)
            expect(Date.now()).toBeGreaterThan(originalExpiration)

            game.resume()

            // The coin had its full 2s lifetime remaining at pause, so after
            // resume it expires 2s + paused-duration from its spawn time.
            const resumedCoin = game.getActiveObjects()[0]
            expect(resumedCoin.id).toBe(coin.id)
            expect(resumedCoin.expirationTime).toBe(originalExpiration + 10_000)

            // It is still clickable right after resume and no penalty applied.
            game.cleanupExpiredObjects()
            const result = game.handleCellClick(coin.cell.row, coin.cell.col)
            expect(result).toEqual({ hit: true, points: 10 })
            expect(game.getState().missedCoins).toBe(0)
            expect(game.getState().score).toBe(10)
        })

        it('excludes the paused duration from reaction-time statistics', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5) // always coins
            game.start()
            vi.advanceTimersByTime(1000)
            const coin = game.getActiveObjects()[0]

            game.pause()
            vi.advanceTimersByTime(10_000)
            game.resume()

            // Only the post-resume 1500ms is active response time; the
            // ten paused seconds never enter timeToClick.
            vi.advanceTimersByTime(1500)
            game.handleCellClick(coin.cell.row, coin.cell.col)

            const entry = game.getState().gameHistory[0]
            expect(entry.timeToClick).toBe(1500)
        })

        it('expires a resumed coin only after its remaining lifetime elapses', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.5) // always coins
            game.start()
            vi.advanceTimersByTime(1000)
            const coin = game.getActiveObjects()[0]

            game.pause()
            vi.advanceTimersByTime(10_000)
            game.resume()

            // 1500ms after resume: less than the remaining 2000ms lifetime.
            vi.advanceTimersByTime(1500)
            game.cleanupExpiredObjects()
            expect(
                game.getActiveObjects().some(obj => obj.id === coin.id)
            ).toBe(true)
            expect(game.getState().missedCoins).toBe(0)

            // 2100ms after resume: the remaining lifetime has elapsed.
            vi.advanceTimersByTime(600)
            game.cleanupExpiredObjects()
            expect(
                game.getActiveObjects().some(obj => obj.id === coin.id)
            ).toBe(false)
            expect(game.getState().missedCoins).toBe(1)
            // ScoreManager clamps at >= 0: only the missed-coin penalty applied.
            expect(game.getState().score).toBe(0)
        })

        it('clears pause bookkeeping when a paused run ends or resets', async () => {
            const pausedAtWallClock = () =>
                (game as unknown as { pausedAtWallClock: number | null })
                    .pausedAtWallClock

            game.start()
            game.pause()
            expect(pausedAtWallClock()).not.toBeNull()
            await game.end()
            expect(pausedAtWallClock()).toBeNull()

            game.start()
            game.pause()
            expect(pausedAtWallClock()).not.toBeNull()
            game.reset()
            expect(pausedAtWallClock()).toBeNull()
        })
    })

    describe('config override', () => {
        it('accepts custom config values', () => {
            const g = new ReflexGame({
                submitScore,
                gridSize: 6,
                cellSize: 50,
                duration: 30,
            })
            const config = g.getConfig()
            expect(config.gridSize).toBe(6)
            expect(config.cellSize).toBe(50)
            expect(config.duration).toBe(30)
            expect(g.getState().timeRemaining).toBe(30)
            g.destroy()
        })
    })

    describe('default config export', () => {
        it('exports expected defaults', () => {
            expect(DEFAULT_REFLEX_CONFIG.duration).toBe(60)
            expect(DEFAULT_REFLEX_CONFIG.gridSize).toBe(12)
            expect(DEFAULT_REFLEX_CONFIG.cellSize).toBe(40)
            expect(DEFAULT_REFLEX_CONFIG.pointsForCoin).toBe(10)
            expect(DEFAULT_REFLEX_CONFIG.pointsForBomb).toBe(-15)
        })
    })
})
