import { describe, expect, it, vi } from 'vitest'
import type { ScoreData, ScoreSubmissionResult } from '@cetus/shared/scores'
import { GameID } from '@cetus/shared/games'
import {
    SCORE_SETTLED_EVENT,
    notifyScoreSettled,
    type ScoreSettledDetail,
} from './scoreSettled'

const DATA: ScoreData = { gameId: GameID.SNAKE, score: 42 }

describe('notifyScoreSettled', () => {
    it('dispatches cetus:score-settled on resolve and passes the result through', async () => {
        const listener = vi.fn()
        window.addEventListener(SCORE_SETTLED_EVENT, listener)
        try {
            const inner = vi.fn(async (): Promise<ScoreSubmissionResult> => ({
                success: true,
            }))
            const result = await notifyScoreSettled(inner)(DATA)
            expect(result).toEqual({ success: true })
            expect(inner).toHaveBeenCalledWith(DATA)
            expect(listener).toHaveBeenCalledTimes(1)
            const detail = (
                listener.mock.calls[0][0] as CustomEvent<ScoreSettledDetail>
            ).detail
            expect(detail).toEqual({ gameId: GameID.SNAKE, score: 42 })
        } finally {
            window.removeEventListener(SCORE_SETTLED_EVENT, listener)
        }
    })

    it('dispatches on rejection too and preserves the rejection', async () => {
        const listener = vi.fn()
        window.addEventListener(SCORE_SETTLED_EVENT, listener)
        try {
            const inner = vi.fn(async (): Promise<ScoreSubmissionResult> => {
                throw new Error('offline')
            })
            await expect(notifyScoreSettled(inner)(DATA)).rejects.toThrow(
                'offline'
            )
            expect(listener).toHaveBeenCalledTimes(1)
            const detail = (
                listener.mock.calls[0][0] as CustomEvent<ScoreSettledDetail>
            ).detail
            expect(detail).toEqual({ gameId: GameID.SNAKE, score: 42 })
        } finally {
            window.removeEventListener(SCORE_SETTLED_EVENT, listener)
        }
    })

    it('reports the submitted data (gameId + score), not the caller’s frame', async () => {
        const listener = vi.fn()
        window.addEventListener(SCORE_SETTLED_EVENT, listener)
        try {
            const inner = vi.fn(async (): Promise<ScoreSubmissionResult> => ({
                success: false,
                code: 'UNAUTHENTICATED',
            }))
            await notifyScoreSettled(inner)({
                gameId: GameID.MINE_GRID,
                score: 7,
            })
            const detail = (
                listener.mock.calls[0][0] as CustomEvent<ScoreSettledDetail>
            ).detail
            expect(detail).toEqual({ gameId: GameID.MINE_GRID, score: 7 })
        } finally {
            window.removeEventListener(SCORE_SETTLED_EVENT, listener)
        }
    })

    it('never leaves an unhandled rejection from the reporting tap', async () => {
        const inner = vi.fn(async (): Promise<ScoreSubmissionResult> => {
            throw new Error('offline')
        })
        const errors: unknown[] = []
        const onUnhandled = (reason: unknown) => {
            errors.push(reason)
        }
        process.on('unhandledRejection', onUnhandled)
        try {
            await expect(notifyScoreSettled(inner)(DATA)).rejects.toThrow()
            await new Promise(resolve => setTimeout(resolve, 0))
            expect(errors).toEqual([])
        } finally {
            process.off('unhandledRejection', onUnhandled)
        }
    })
})
