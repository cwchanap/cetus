// @vitest-environment node
import { describe, it, expect } from 'vitest'
import config from '../../astro.config.mjs'

// Guards the two Astro 7 output settings: compressHTML keeps inline spacing
// between elements (e.g. auth prompts, GameBar arrow, profile activity
// heading), and cssTarget preserves -webkit-backdrop-filter for Safari/iOS.
describe('astro output config', () => {
    it('enables compressHTML to preserve Astro 5 inline whitespace', () => {
        expect(config.compressHTML).toBe(true)
    })

    it('keeps Safari and iOS targets in vite.build.cssTarget', () => {
        const cssTarget = config.vite?.build?.cssTarget
        expect(cssTarget).toContain('safari16.4')
        expect(cssTarget).toContain('ios16.4')
    })
})
