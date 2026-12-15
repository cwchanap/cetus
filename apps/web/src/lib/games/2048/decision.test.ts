import { describe, it, expect } from 'vitest'
import { select2048Decision } from './decision'

function state(overrides: Record<string, unknown> = {}) {
    return {
        isActive: true,
        isPaused: false,
        isGameOver: false,
        gameStarted: true,
        won: false,
        stuck: false,
        ...overrides,
    }
}

describe('select2048Decision', () => {
    it('returns no decision for a live run with moves left', () => {
        expect(select2048Decision(state(), true, false)).toBeNull()
        expect(select2048Decision(state({ won: true }), true, true)).toBeNull()
    })

    it('returns an unacknowledged win first, even with moves left', () => {
        expect(select2048Decision(state({ won: true }), false, false)).toBe(
            'win'
        )
        expect(select2048Decision(state({ won: true }), true, false)).toBe(
            'win'
        )
    })

    it('returns an unacknowledged win before a recoverable stuck state', () => {
        expect(
            select2048Decision(state({ won: true, stuck: true }), true, false)
        ).toBe('win')
        expect(
            select2048Decision(state({ won: true, stuck: true }), false, false)
        ).toBe('win')
    })

    it('returns stuck only when a legal undo is available', () => {
        expect(select2048Decision(state({ stuck: true }), true, false)).toBe(
            'stuck'
        )
        expect(
            select2048Decision(state({ stuck: true }), false, false)
        ).toBeNull()
        expect(
            select2048Decision(state({ won: true, stuck: true }), true, true)
        ).toBe('stuck')
        expect(
            select2048Decision(state({ won: true, stuck: true }), false, true)
        ).toBeNull()
    })

    it('never reopens an acknowledged win, even while paused', () => {
        expect(
            select2048Decision(state({ won: true, isPaused: true }), true, true)
        ).toBeNull()
        expect(
            select2048Decision(
                state({ won: true, stuck: true, isPaused: true }),
                true,
                true
            )
        ).toBe('stuck')
    })

    it('recomputes while paused when acknowledgment changes', () => {
        expect(
            select2048Decision(
                state({ won: true, stuck: true, isPaused: true }),
                true,
                false
            )
        ).toBe('win')
        expect(
            select2048Decision(
                state({ won: true, stuck: true, isPaused: true }),
                true,
                true
            )
        ).toBe('stuck')
    })

    it('returns no decision once the run is inactive or over', () => {
        expect(
            select2048Decision(
                state({ won: true, stuck: true, isActive: false }),
                true,
                false
            )
        ).toBeNull()
        expect(
            select2048Decision(
                state({ won: true, stuck: true, isGameOver: true }),
                true,
                false
            )
        ).toBeNull()
    })
})
