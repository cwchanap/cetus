// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest'
import { createContainer } from '@/test/createContainer'
import AppLayout from './AppLayout.astro'

describe('AppLayout theme prop (behavioral)', () => {
    let container: Awaited<ReturnType<typeof createContainer>>

    beforeAll(async () => {
        container = await createContainer()
    })

    it('applies theme-abyssal to the body when theme="abyssal"', async () => {
        const html = await container.renderToString(AppLayout, {
            props: { theme: 'abyssal', title: 'Test' },
            locals: { user: null, session: null },
            slots: { default: '<p>content</p>' },
        })
        expect(html).toContain('theme-abyssal')
    })

    it('does NOT apply theme-abyssal when theme is default', async () => {
        const html = await container.renderToString(AppLayout, {
            props: { theme: 'default', title: 'Test' },
            locals: { user: null, session: null },
            slots: { default: '<p>content</p>' },
        })
        expect(html).not.toContain('theme-abyssal')
    })

    it('applies theme-web to the body for both themes', async () => {
        for (const theme of ['abyssal', 'default'] as const) {
            const html = await container.renderToString(AppLayout, {
                props: { theme, title: 'Test' },
                locals: { user: null, session: null },
                slots: { default: '<p>content</p>' },
            })
            expect(html, `theme=${theme}`).toContain('theme-web')
        }
    })

    it('does not carry the undefined font-inter class on the body', async () => {
        const html = await container.renderToString(AppLayout, {
            props: { theme: 'default', title: 'Test' },
            locals: { user: null, session: null },
            slots: { default: '<p>content</p>' },
        })
        expect(html).not.toContain('font-inter')
    })

    it('loads Fraunces and JetBrains Mono fonts under abyssal theme', async () => {
        const html = await container.renderToString(AppLayout, {
            props: { theme: 'abyssal', title: 'Test' },
            locals: { user: null, session: null },
            slots: { default: '<p>content</p>' },
        })
        expect(html).toContain('Fraunces')
        expect(html).toContain('JetBrains+Mono')
    })

    it('loads Fraunces, Inter and JetBrains Mono for both themes (Orbitron URL removed)', async () => {
        for (const theme of ['abyssal', 'default'] as const) {
            const html = await container.renderToString(AppLayout, {
                props: { theme, title: 'Test' },
                locals: { user: null, session: null },
                slots: { default: '<p>content</p>' },
            })
            expect(html, `theme=${theme}`).toContain('Fraunces')
            expect(html, `theme=${theme}`).toContain('Inter')
            expect(html, `theme=${theme}`).toContain('JetBrains+Mono')
            expect(html, `theme=${theme}`).not.toContain('Orbitron')
        }
    })

    it('hides the sci-fi animated background on abyssal theme', async () => {
        const html = await container.renderToString(AppLayout, {
            props: { theme: 'abyssal', title: 'Test' },
            locals: { user: null, session: null },
            slots: { default: '<p>content</p>' },
        })
        // The sci-fi background (bg-gradient-radial) is conditionally rendered
        // only when theme !== 'abyssal', so it should be absent.
        // Note: animate-bounce appears in AchievementAward (always rendered),
        // so we only check for the sci-fi-specific bg-gradient-radial.
        expect(html).not.toContain('bg-gradient-radial')
    })

    it('does not render legacy sci-fi background even under default theme', async () => {
        // The animated-blob/particle blocks were removed entirely (not just
        // hidden for abyssal), so they are absent regardless of theme.
        const html = await container.renderToString(AppLayout, {
            props: { theme: 'default', title: 'Test' },
            locals: { user: null, session: null },
            slots: { default: '<p>content</p>' },
        })
        expect(html).not.toContain('bg-gradient-radial')
    })

    it('defaults to abyssal theme when no theme prop is passed', async () => {
        const html = await container.renderToString(AppLayout, {
            props: { title: 'Test' },
            locals: { user: null, session: null },
            slots: { default: '<p>content</p>' },
        })
        expect(html).toContain('theme-abyssal')
        expect(html).not.toContain('bg-gradient-radial')
        // Note: animate-bounce appears in AchievementAward (always rendered),
        // so it cannot be asserted absent here — see sibling test above.
    })

    it('mounts the AppNotifications island in the default notifications slot', async () => {
        const html = await container.renderToString(AppLayout, {
            props: { title: 'Test' },
            locals: { user: null, session: null },
            slots: { default: '<p>content</p>' },
        })
        // The island SSRs the notification overlay shells it owns.
        expect(html).toContain('id="achievement-award-overlay"')
        expect(html).toContain('id="challenge-complete-overlay"')
        // Old controllers are gone — only the island renders these overlays.
        expect(html).not.toContain('achievement-card-template')
        expect(html).not.toContain('challenge-card-template')
    })
})
