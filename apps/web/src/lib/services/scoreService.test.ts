import { describe, it, expect, vi, beforeEach } from 'vitest'
import { GameID } from '@cetus/shared/games'
import {
    submitScore,
    saveGameScore,
    getUserBestScore,
    formatGameName,
    formatScore,
    formatDate,
} from './scoreService'

// Mock fetch globally
global.fetch = vi.fn()

// Mock window object for tests
const mockWindow = {
    showAchievementAward: vi.fn(),
    showChallengeComplete: vi.fn(),
}

describe('Score Service', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        // Reset the mock functions
        mockWindow.showAchievementAward = vi.fn()
        mockWindow.showChallengeComplete = vi.fn()
        // Setup window mock
        global.window = mockWindow as any
    })

    describe('submitScore', () => {
        it('should submit score successfully and return achievements and challenge updates', async () => {
            const mockResponse = {
                success: true,
                newAchievements: [
                    {
                        id: 'first_score',
                        name: 'First Score',
                        description: 'Earned your first score',
                        icon: 'trophy',
                    },
                ],
                challengeUpdates: {
                    completedChallenges: [
                        {
                            id: 'play_2_games',
                            name: 'Warm Up',
                            description: 'Play 2 games today',
                            icon: '🎮',
                            xpReward: 30,
                        },
                    ],
                    xpEarned: 30,
                    levelUp: false,
                },
            }

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve(mockResponse),
            })

            const result = await submitScore({
                gameId: GameID.TETRIS,
                score: 1000,
            })

            expect(result.success).toBe(true)
            expect(result.newAchievements).toHaveLength(1)
            expect(result.challengeUpdates).toBeDefined()
            expect(result.challengeUpdates?.completedChallenges).toHaveLength(1)
            expect(result.challengeUpdates?.xpEarned).toBe(30)
        })

        it('should handle 401 unauthorized error', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 401,
                text: () => Promise.resolve('Unauthorized'),
            })

            const result = await submitScore({
                gameId: GameID.TETRIS,
                score: 1000,
            })

            expect(result.success).toBe(false)
            expect(result.error).toBe('You must be logged in to save scores')
        })

        it('returns a structured unauthenticated code for every 401 response', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 401,
                json: () =>
                    Promise.resolve({ code: 'SCORE_CONTEXT_UNAVAILABLE' }),
            })

            await expect(
                submitScore({ gameId: GameID.TETRIS, score: 1000 })
            ).resolves.toMatchObject({
                success: false,
                code: 'UNAUTHENTICATED',
                error: 'You must be logged in to save scores',
            })
        })

        it('should handle 400 bad request error', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 400,
                text: () => Promise.resolve('Bad Request'),
            })

            const result = await submitScore({
                gameId: GameID.TETRIS,
                score: 1000,
            })

            expect(result.success).toBe(false)
            expect(result.error).toBe('Invalid score data')
        })

        it('should handle network errors', async () => {
            global.fetch = vi.fn().mockRejectedValue(new Error('Network error'))

            const result = await submitScore({
                gameId: GameID.TETRIS,
                score: 1000,
            })

            expect(result.success).toBe(false)
            expect(result.error).toBe('Network error occurred')
        })

        it('should return empty array when newAchievements is absent from response', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ success: true }),
            })

            const result = await submitScore({
                gameId: GameID.TETRIS,
                score: 500,
            })

            expect(result.success).toBe(true)
            expect(result.newAchievements).toEqual([])
        })

        it('propagates recognized server error codes', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 500,
                json: () =>
                    Promise.resolve({
                        error: 'Score context is unavailable',
                        code: 'SCORE_CONTEXT_UNAVAILABLE',
                    }),
            })

            const result = await submitScore({
                gameId: GameID.TETRIS,
                score: 100,
                context: { mode: 'daily', rulesetVersion: 1 },
            })

            expect(result).toMatchObject({
                success: false,
                code: 'SCORE_CONTEXT_UNAVAILABLE',
            })
        })

        it('assigns a network error code for network failures', async () => {
            global.fetch = vi.fn().mockRejectedValue(new Error('offline'))

            const result = await submitScore({
                gameId: GameID.TETRIS,
                score: 100,
            })

            expect(result.success).toBe(false)
            expect(result.code).toBe('NETWORK_ERROR')
        })
    })

    describe('saveGameScore', () => {
        it('should not save score if score is 0 or negative', async () => {
            const onSuccess = vi.fn()
            const onError = vi.fn()

            await saveGameScore(GameID.TETRIS, 0, onSuccess, onError)

            expect(onSuccess).not.toHaveBeenCalled()
            expect(onError).not.toHaveBeenCalled()
            expect(global.fetch).not.toHaveBeenCalled()
        })

        it('should call onSuccess when score is saved successfully', async () => {
            const mockResponse = {
                success: true,
                newAchievements: [],
            }

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve(mockResponse),
            })

            const onSuccess = vi.fn()
            const onError = vi.fn()

            await saveGameScore(GameID.TETRIS, 1000, onSuccess, onError)

            expect(onSuccess).toHaveBeenCalledWith({
                success: true,
                newAchievements: [],
            })
            expect(onError).not.toHaveBeenCalled()
        })

        it('should call onError when score saving fails', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 500,
                text: () => Promise.resolve('Server Error'),
            })

            const onSuccess = vi.fn()
            const onError = vi.fn()

            await saveGameScore(GameID.TETRIS, 1000, onSuccess, onError)

            expect(onSuccess).not.toHaveBeenCalled()
            expect(onError).toHaveBeenCalledWith(
                'Failed to save score',
                expect.objectContaining({ success: false })
            )
        })

        it('forwards a structured failed submission as the second onError argument', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 401,
                json: () => Promise.resolve({}),
            })

            const onError = vi.fn()
            await saveGameScore(GameID.TETRIS, 1000, undefined, onError)

            expect(onError).toHaveBeenCalledWith(
                'You must be logged in to save scores',
                expect.objectContaining({
                    success: false,
                    code: 'UNAUTHENTICATED',
                })
            )
        })

        it('should call onError when network request throws', async () => {
            global.fetch = vi
                .fn()
                .mockRejectedValue(new Error('Network failure'))

            const onSuccess = vi.fn()
            const onError = vi.fn()

            await saveGameScore(GameID.TETRIS, 1000, onSuccess, onError)

            expect(onSuccess).not.toHaveBeenCalled()
            expect(onError).toHaveBeenCalledWith(
                'Network error occurred',
                expect.objectContaining({
                    success: false,
                    code: 'NETWORK_ERROR',
                })
            )
        })

        it('should call onError when onSuccess callback throws', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({ success: true, newAchievements: [] }),
            })

            const onSuccess = vi.fn().mockImplementation(() => {
                throw new Error('callback error')
            })
            const onError = vi.fn()

            await saveGameScore(GameID.TETRIS, 1000, onSuccess, onError)

            // onError should be called when onSuccess throws an exception
            expect(onError).toHaveBeenCalled()
            // Verify the error message indicates a callback/execution error
            const errorArg = onError.mock.calls[0][0]
            expect(typeof errorArg).toBe('string')
        })
    })

    describe('getUserBestScore', () => {
        it('should fetch user best score successfully', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ bestScore: 1500 }),
            })

            const result = await getUserBestScore(GameID.TETRIS)

            expect(result).toBe(1500)
            expect(global.fetch).toHaveBeenCalledWith(
                `/api/scores/best?gameId=${GameID.TETRIS}`,
                expect.anything()
            )
        })

        it('should return null on error', async () => {
            global.fetch = vi.fn().mockRejectedValue(new Error('Network error'))

            const result = await getUserBestScore(GameID.TETRIS)

            expect(result).toBeNull()
        })
    })

    describe('formatGameName', () => {
        it('should format game names correctly', () => {
            expect(formatGameName(GameID.TETRIS)).toBe('Tetris Challenge')
            expect(formatGameName(GameID.QUICK_MATH)).toBe('Quick Math')
            expect(formatGameName(GameID.BUBBLE_SHOOTER)).toBe('Bubble Shooter')
            expect(formatGameName(GameID.MEMORY_MATRIX)).toBe('Memory Matrix')
            expect(formatGameName('unknown_game' as any)).toBe('Unknown_game')
        })
    })

    describe('formatScore', () => {
        it('should format scores with locale string', () => {
            expect(formatScore(1000)).toBe('1,000')
            expect(formatScore(1234567)).toBe('1,234,567')
            expect(formatScore(42)).toBe('42')
        })
    })

    describe('formatDate', () => {
        it('should format dates correctly', () => {
            const result = formatDate('2023-01-15T10:30:00Z')
            expect(result).toMatch(/Jan 15, 2023/)
        })
    })

    describe('AchievementAward Integration', () => {
        it('should call showAchievementAward when achievements are earned', async () => {
            const mockResponse = {
                success: true,
                newAchievements: [
                    {
                        id: 'tetris_novice',
                        name: 'Tetris Novice',
                        description: 'Score 100 points in Tetris',
                        icon: '🔰',
                        rarity: 'common',
                    },
                ],
            }

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve(mockResponse),
            })

            const onSuccess = vi.fn()

            await saveGameScore(GameID.TETRIS, 150, onSuccess)

            expect(mockWindow.showAchievementAward).toHaveBeenCalledWith(
                mockResponse.newAchievements
            )
            expect(onSuccess).toHaveBeenCalledWith(mockResponse)
        })

        it('should not call showAchievementAward when no achievements are earned', async () => {
            const mockResponse = {
                success: true,
                newAchievements: [],
            }

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve(mockResponse),
            })

            const onSuccess = vi.fn()
            await saveGameScore(GameID.TETRIS, 50, onSuccess)

            expect(mockWindow.showAchievementAward).not.toHaveBeenCalled()
            expect(onSuccess).toHaveBeenCalledWith(mockResponse)
        })

        it('should handle multiple achievements correctly', async () => {
            const mockResponse = {
                success: true,
                newAchievements: [
                    {
                        id: 'tetris_novice',
                        name: 'Tetris Novice',
                        description: 'Score 100 points in Tetris',
                        icon: '🔰',
                        rarity: 'common',
                    },
                    {
                        id: 'tetris_apprentice',
                        name: 'Tetris Apprentice',
                        description: 'Score 250 points in Tetris',
                        icon: '⭐',
                        rarity: 'common',
                    },
                ],
            }

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve(mockResponse),
            })

            const onSuccess = vi.fn()
            await saveGameScore(GameID.TETRIS, 300, onSuccess)

            expect(mockWindow.showAchievementAward).toHaveBeenCalledWith(
                mockResponse.newAchievements
            )
            expect(mockResponse.newAchievements).toHaveLength(2)
        })

        it('should work without window.showAchievementAward available', async () => {
            // Remove showAchievementAward from window
            delete (global.window as any).showAchievementAward

            const mockResponse = {
                success: true,
                newAchievements: [
                    {
                        id: 'tetris_novice',
                        name: 'Tetris Novice',
                        description: 'Score 100 points in Tetris',
                        icon: '🔰',
                        rarity: 'common',
                    },
                ],
            }

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve(mockResponse),
            })

            const onSuccess = vi.fn()

            // Should not throw error even without showAchievementAward
            await expect(
                saveGameScore(GameID.TETRIS, 150, onSuccess)
            ).resolves.toBeUndefined()
            expect(onSuccess).toHaveBeenCalledWith(mockResponse)
        })

        it('should work in non-browser environment', async () => {
            // Remove window object
            delete (global as any).window

            const mockResponse = {
                success: true,
                newAchievements: [
                    {
                        id: 'tetris_novice',
                        name: 'Tetris Novice',
                        description: 'Score 100 points in Tetris',
                        icon: '🔰',
                        rarity: 'common',
                    },
                ],
            }

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve(mockResponse),
            })

            const onSuccess = vi.fn()

            // Should not throw error even without window
            await expect(
                saveGameScore(GameID.TETRIS, 150, onSuccess)
            ).resolves.toBeUndefined()
            expect(onSuccess).toHaveBeenCalledWith(mockResponse)
        })

        it('should call showChallengeComplete when challenges are completed', async () => {
            const mockResponse = {
                success: true,
                newAchievements: [],
                challengeUpdates: {
                    completedChallenges: [
                        {
                            id: 'play_2_games',
                            name: 'Warm Up',
                            description: 'Play 2 games today',
                            icon: '🎮',
                            xpReward: 30,
                        },
                    ],
                    xpEarned: 30,
                    levelUp: false,
                },
            }

            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve(mockResponse),
            })

            const onSuccess = vi.fn()

            await saveGameScore(GameID.TETRIS, 150, onSuccess)

            expect(mockWindow.showChallengeComplete).toHaveBeenCalledWith(
                mockResponse.challengeUpdates
            )
            expect(onSuccess).toHaveBeenCalledWith(mockResponse)
        })
    })

    describe('saveGameScore context forwarding', () => {
        it('forwards context through SaveScoreOptions without a new positional argument', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ success: true }),
            })

            await saveGameScore(
                GameID.TETRIS,
                100,
                undefined,
                undefined,
                { elapsedSeconds: 12, totalMoves: 34 },
                {
                    context: {
                        mode: 'daily',
                        competitionKey: 'ice-slide:daily:2026-08-01:g1:r1',
                        rulesetVersion: 1,
                    },
                }
            )

            const request = vi.mocked(global.fetch).mock
                .calls[0][1] as RequestInit
            expect(JSON.parse(String(request.body))).toEqual({
                gameId: GameID.TETRIS,
                score: 100,
                gameData: { elapsedSeconds: 12, totalMoves: 34 },
                context: {
                    mode: 'daily',
                    competitionKey: 'ice-slide:daily:2026-08-01:g1:r1',
                    rulesetVersion: 1,
                },
            })
        })

        it('forwards platform through SaveScoreOptions', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ success: true }),
            })

            await saveGameScore(
                GameID.TETRIS,
                100,
                undefined,
                undefined,
                undefined,
                { platform: 'web' }
            )

            const request = vi.mocked(global.fetch).mock
                .calls[0][1] as RequestInit
            expect(JSON.parse(String(request.body))).toEqual({
                gameId: GameID.TETRIS,
                score: 100,
                platform: 'web',
            })
        })

        it('keeps the legacy request body free of a context property', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () => Promise.resolve({ success: true }),
            })

            await saveGameScore(GameID.TETRIS, 100)

            const request = vi.mocked(global.fetch).mock
                .calls[0][1] as RequestInit
            expect(JSON.parse(String(request.body))).toEqual({
                gameId: GameID.TETRIS,
                score: 100,
            })
        })
    })

    describe('saveGameScore stale-run guard', () => {
        it('suppresses all callbacks when isStale returns true on success', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({
                        success: true,
                        newAchievements: [{ id: 'x', name: 'X' }],
                        challengeUpdates: {
                            completedChallenges: [{ id: 'c' }],
                            xpEarned: 10,
                            levelUp: false,
                        },
                    }),
            })

            const onSuccess = vi.fn()
            const onError = vi.fn()
            mockWindow.showAchievementAward = vi.fn()
            mockWindow.showChallengeComplete = vi.fn()

            await saveGameScore(
                GameID.TETRIS,
                100,
                onSuccess,
                onError,
                undefined,
                { isStale: () => true }
            )

            expect(onSuccess).not.toHaveBeenCalled()
            expect(onError).not.toHaveBeenCalled()
            expect(mockWindow.showAchievementAward).not.toHaveBeenCalled()
            expect(mockWindow.showChallengeComplete).not.toHaveBeenCalled()
            expect(global.fetch).toHaveBeenCalledTimes(1)
        })

        it('suppresses onError when isStale returns true on a failed submit', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 500,
                text: () => Promise.resolve('Server Error'),
            })

            const onError = vi.fn()
            await saveGameScore(
                GameID.TETRIS,
                100,
                undefined,
                onError,
                undefined,
                { isStale: () => true }
            )

            expect(onError).not.toHaveBeenCalled()
            expect(global.fetch).toHaveBeenCalledTimes(1)
        })

        it('delivers a stale success to onStaleSettled without rewards or callbacks', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({
                        success: true,
                        newAchievements: [{ id: 'x', name: 'X' }],
                        challengeUpdates: {
                            completedChallenges: [{ id: 'c' }],
                            xpEarned: 10,
                            levelUp: false,
                        },
                    }),
            })

            const onSuccess = vi.fn()
            const onError = vi.fn()
            const onStaleSettled = vi.fn()
            mockWindow.showAchievementAward = vi.fn()
            mockWindow.showChallengeComplete = vi.fn()

            await saveGameScore(
                GameID.TETRIS,
                100,
                onSuccess,
                onError,
                undefined,
                {
                    isStale: () => true,
                    onStaleSettled,
                }
            )

            expect(onStaleSettled).toHaveBeenCalledTimes(1)
            expect(onStaleSettled).toHaveBeenCalledWith({
                success: true,
                result: expect.objectContaining({ success: true }),
            })
            expect(onSuccess).not.toHaveBeenCalled()
            expect(onError).not.toHaveBeenCalled()
            expect(mockWindow.showAchievementAward).not.toHaveBeenCalled()
            expect(mockWindow.showChallengeComplete).not.toHaveBeenCalled()
        })

        it('delivers a stale failure to onStaleSettled with the transport result', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 500,
                text: () => Promise.resolve('Server Error'),
            })

            const onError = vi.fn()
            const onStaleSettled = vi.fn()
            await saveGameScore(
                GameID.TETRIS,
                100,
                undefined,
                onError,
                undefined,
                {
                    isStale: () => true,
                    onStaleSettled,
                }
            )

            expect(onStaleSettled).toHaveBeenCalledTimes(1)
            expect(onStaleSettled).toHaveBeenCalledWith({
                success: false,
                result: expect.objectContaining({ success: false }),
            })
            expect(onError).not.toHaveBeenCalled()
        })

        it('does not call onStaleSettled when the run is not stale', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({ success: true, newAchievements: [] }),
            })

            const onSuccess = vi.fn()
            const onStaleSettled = vi.fn()
            await saveGameScore(
                GameID.TETRIS,
                100,
                onSuccess,
                undefined,
                undefined,
                {
                    isStale: () => false,
                    onStaleSettled,
                }
            )

            expect(onSuccess).toHaveBeenCalled()
            expect(onStaleSettled).not.toHaveBeenCalled()
        })

        it('behaves normally when isStale returns false', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({ success: true, newAchievements: [] }),
            })

            const onSuccess = vi.fn()
            await saveGameScore(
                GameID.TETRIS,
                100,
                onSuccess,
                undefined,
                undefined,
                { isStale: () => false }
            )

            expect(onSuccess).toHaveBeenCalled()
        })

        it('behaves normally when options is omitted', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({ success: true, newAchievements: [] }),
            })

            const onSuccess = vi.fn()
            await saveGameScore(GameID.TETRIS, 100, onSuccess)

            expect(onSuccess).toHaveBeenCalled()
        })

        it('suppresses onError in the catch path when isStale returns true', async () => {
            // submitScore catches its own errors, so the outer catch in
            // saveGameScore is only reachable if a callback throws. We make
            // showAchievementAward throw to exercise the catch path. The
            // isStale guard is stateful: returns false in the try block (so
            // showAchievementAward is reached), then true in the catch block
            // (modeling a run that goes stale during callback execution).
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({
                        success: true,
                        newAchievements: [{ id: 'x', name: 'X' }],
                    }),
            })

            mockWindow.showAchievementAward = vi.fn(() => {
                throw new Error('achievement handler blew up')
            })

            let isStaleCallCount = 0
            const isStale = () => {
                isStaleCallCount++
                // First call (try block): not stale, so we reach the throw.
                // Second call (catch block): stale, so onError is suppressed.
                return isStaleCallCount > 1
            }

            const onError = vi.fn()
            await saveGameScore(
                GameID.TETRIS,
                100,
                undefined,
                onError,
                undefined,
                { isStale }
            )

            expect(mockWindow.showAchievementAward).toHaveBeenCalled()
            expect(isStaleCallCount).toBe(2)
            expect(onError).not.toHaveBeenCalled()
        })

        it('delivers the catch-path stale settlement to onStaleSettled', async () => {
            // Same stateful guard as above: not stale in the try block (the
            // throwing toast is reached), stale in the catch block.
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({
                        success: true,
                        newAchievements: [{ id: 'x', name: 'X' }],
                    }),
            })

            mockWindow.showAchievementAward = vi.fn(() => {
                throw new Error('achievement handler blew up')
            })

            let isStaleCallCount = 0
            const isStale = () => {
                isStaleCallCount++
                return isStaleCallCount > 1
            }

            const onError = vi.fn()
            const onStaleSettled = vi.fn()
            await saveGameScore(
                GameID.TETRIS,
                100,
                undefined,
                onError,
                undefined,
                {
                    isStale,
                    onStaleSettled,
                }
            )

            expect(onStaleSettled).toHaveBeenCalledTimes(1)
            expect(onStaleSettled).toHaveBeenCalledWith({ success: false })
            expect(onError).not.toHaveBeenCalled()
        })

        it('calls onError in the catch path when isStale returns false', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({
                        success: true,
                        newAchievements: [{ id: 'x', name: 'X' }],
                    }),
            })

            mockWindow.showAchievementAward = vi.fn(() => {
                throw new Error('achievement handler blew up')
            })

            const onError = vi.fn()
            await saveGameScore(
                GameID.TETRIS,
                100,
                undefined,
                onError,
                undefined,
                { isStale: () => false }
            )

            expect(onError).toHaveBeenCalledWith('Network error occurred')
        })
    })

    describe('saveGameScore injected transport', () => {
        it('routes the exact score data through an injected submitter and returns its result to onSuccess', async () => {
            const submitter = vi.fn().mockResolvedValue({
                success: true,
                newAchievements: [],
            })
            const onSuccess = vi.fn()
            const onError = vi.fn()
            global.fetch = vi.fn()

            await saveGameScore(
                GameID.TETRIS,
                100,
                onSuccess,
                onError,
                { elapsedSeconds: 12, totalMoves: 34 },
                {
                    submitScore: submitter,
                    context: {
                        mode: 'daily',
                        competitionKey: 'ice-slide:daily:2026-08-01:g1:r1',
                        rulesetVersion: 1,
                    },
                }
            )

            expect(submitter).toHaveBeenCalledTimes(1)
            expect(submitter).toHaveBeenCalledWith({
                gameId: GameID.TETRIS,
                score: 100,
                gameData: { elapsedSeconds: 12, totalMoves: 34 },
                context: {
                    mode: 'daily',
                    competitionKey: 'ice-slide:daily:2026-08-01:g1:r1',
                    rulesetVersion: 1,
                },
            })
            expect(global.fetch).not.toHaveBeenCalled()
            expect(onSuccess).toHaveBeenCalledWith({
                success: true,
                newAchievements: [],
            })
            expect(onError).not.toHaveBeenCalled()
        })

        it('short-circuits before the injected submitter for zero and negative scores', async () => {
            const submitter = vi.fn()
            global.fetch = vi.fn()

            await saveGameScore(
                GameID.TETRIS,
                0,
                undefined,
                undefined,
                undefined,
                { submitScore: submitter }
            )
            await saveGameScore(
                GameID.TETRIS,
                -5,
                undefined,
                undefined,
                undefined,
                { submitScore: submitter }
            )

            expect(submitter).not.toHaveBeenCalled()
            expect(global.fetch).not.toHaveBeenCalled()
        })

        it('suppresses callbacks and reward notifications for a stale run after the injected transport resolves', async () => {
            const submitter = vi.fn().mockResolvedValue({
                success: true,
                newAchievements: [{ id: 'x', name: 'X' }],
                challengeUpdates: {
                    completedChallenges: [
                        {
                            id: 'c',
                            name: 'C',
                            description: 'C',
                            icon: 'i',
                            xpReward: 10,
                        },
                    ],
                    xpEarned: 10,
                    levelUp: false,
                },
            })
            const onSuccess = vi.fn()
            const onError = vi.fn()
            mockWindow.showAchievementAward = vi.fn()
            mockWindow.showChallengeComplete = vi.fn()

            await saveGameScore(
                GameID.TETRIS,
                100,
                onSuccess,
                onError,
                undefined,
                { submitScore: submitter, isStale: () => true }
            )

            // The transport still runs; only save-derived rewards are suppressed.
            expect(submitter).toHaveBeenCalledTimes(1)
            expect(onSuccess).not.toHaveBeenCalled()
            expect(onError).not.toHaveBeenCalled()
            expect(mockWindow.showAchievementAward).not.toHaveBeenCalled()
            expect(mockWindow.showChallengeComplete).not.toHaveBeenCalled()
        })

        it('suppresses onError for a stale run when the injected transport reports failure', async () => {
            const submitter = vi.fn().mockResolvedValue({
                success: false,
                error: 'Failed to save score',
            })
            const onError = vi.fn()

            await saveGameScore(
                GameID.TETRIS,
                100,
                undefined,
                onError,
                undefined,
                { submitScore: submitter, isStale: () => true }
            )

            expect(submitter).toHaveBeenCalledTimes(1)
            expect(onError).not.toHaveBeenCalled()
        })

        it('reports injected transport failures through onError with the structured result', async () => {
            const failure = {
                success: false,
                error: 'You must be logged in to save scores',
                code: 'UNAUTHENTICATED',
            } as const
            const submitter = vi.fn().mockResolvedValue(failure)
            const onSuccess = vi.fn()
            const onError = vi.fn()

            await saveGameScore(
                GameID.TETRIS,
                100,
                onSuccess,
                onError,
                undefined,
                { submitScore: submitter }
            )

            expect(onSuccess).not.toHaveBeenCalled()
            expect(onError).toHaveBeenCalledWith(
                'You must be logged in to save scores',
                failure
            )
        })

        it('keeps the default fetch transport when no submitter is injected', async () => {
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: () =>
                    Promise.resolve({ success: true, newAchievements: [] }),
            })
            const onSuccess = vi.fn()

            await saveGameScore(GameID.TETRIS, 100, onSuccess)

            expect(global.fetch).toHaveBeenCalledTimes(1)
            expect(onSuccess).toHaveBeenCalled()
        })
    })
})

describe('getUserBestScore - non-ok response', () => {
    it('should return null when response is not ok', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
        })
        const result = await getUserBestScore(GameID.TETRIS)
        expect(result).toBeNull()
    })
})
