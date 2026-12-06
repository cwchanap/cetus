// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest'
import { createContainer } from '@/test/createContainer'
import GameBar from './GameBar.astro'

// GameBar (HPA-1293): session-aware 56px bar that replaces the site
// Navigation on game pages via AppLayout's named header slot.
describe('GameBar (behavioral)', () => {
    let container: Awaited<ReturnType<typeof createContainer>>

    beforeAll(async () => {
        container = await createContainer()
    })

    it('renders a fixed 56px bar (h-14)', async () => {
        const html = await container.renderToString(GameBar, {
            locals: { user: null, session: null },
        })
        expect(html).toContain('h-14')
    })

    it('links "All games" to /#catalog', async () => {
        const html = await container.renderToString(GameBar, {
            locals: { user: null, session: null },
        })
        expect(html).toContain('href="/#catalog"')
        expect(html).toContain('All games')
        // Compact phone label.
        expect(html).toContain('Games')
    })

    it('reuses the Cetus wordmark from Navigation (one h1 heading inside the bar)', async () => {
        const html = await container.renderToString(GameBar, {
            locals: { user: null, session: null },
        })
        expect(html).toContain('cetus-wordmark')
        // Covers the bar's own markup only: exactly one heading here (the
        // wordmark h1); the page's h2 game title lives in GameScreen.
        const h1Matches = html.match(/<h1[\s>]/g)
        expect(h1Matches).toHaveLength(1)
    })

    it('shows a guest sign-in link to /login', async () => {
        const html = await container.renderToString(GameBar, {
            locals: { user: null, session: null },
        })
        expect(html).toContain('href="/login"')
        expect(html).toContain('Sign in')
        // No dropdown island for guests.
        expect(html).not.toContain('astro-island')
    })

    it('renders the compact UserDropdown island when signed in', async () => {
        // Full Better Auth user shape as middleware sets Astro.locals.user.
        const signedInUser = {
            id: 'u1',
            name: 'Commander Vale',
            email: 'vale@cetus.dev',
            image: null,
            emailVerified: true,
            createdAt: new Date('2026-01-01T00:00:00Z'),
            updatedAt: new Date('2026-01-01T00:00:00Z'),
        }
        const html = await container.renderToString(GameBar, {
            locals: { user: signedInUser, session: null },
        })
        expect(html).toContain('astro-island')
        // The compact prop reaches the view: fixed-size initials trigger with
        // an accessible account name (SSR'd by the container).
        expect(html).toContain('aria-label="Account: Commander Vale"')
        expect(html).toContain('rounded-full')
        expect(html).toContain('w-9')
        expect(html).not.toContain('Sign in')
    })
})
