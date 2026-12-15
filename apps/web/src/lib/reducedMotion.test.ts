import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
    getRewardReducedMotion,
    onRewardReducedMotionChange,
    setRewardReducedMotion,
} from './reducedMotion'

describe('route-scoped reward reduced-motion bridge', () => {
    beforeEach(() => {
        setRewardReducedMotion(null)
    })

    it('stores, clears and notifies subscribers of the scoped value', () => {
        const listener = vi.fn()
        const off = onRewardReducedMotionChange(listener)
        expect(getRewardReducedMotion()).toBeNull()

        setRewardReducedMotion(true)
        expect(getRewardReducedMotion()).toBe(true)
        expect(listener).toHaveBeenLastCalledWith(true)

        setRewardReducedMotion(false)
        expect(getRewardReducedMotion()).toBe(false)
        expect(listener).toHaveBeenLastCalledWith(false)

        setRewardReducedMotion(null)
        expect(getRewardReducedMotion()).toBeNull()
        expect(listener).toHaveBeenLastCalledWith(null)

        off()
        setRewardReducedMotion(true)
        expect(listener).toHaveBeenCalledTimes(3)
    })
})
