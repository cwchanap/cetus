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
        // Preserve the gap between the arrow and both responsive labels
        // (Astro 7's default compressHTML: 'jsx' strips these newlines).
        expect(html).toMatch(/←<\/span>\s+<span class="hidden sm:inline">/)
        expect(html).toMatch(/<span class="sm:hidden">\s+Games<\/span>/)
    })

    it('reuses the Cetus wordmark from Navigation without a heading of its own', async () => {
        const html = await container.renderToString(GameBar, {
            locals: { user: null, session: null },
        })
        expect(html).toContain('cetus-wordmark')
        // The wordmark is a span: the page's single h1 is the game title
        // (StandardGameShell's .std-title).
        expect(html.match(/<h1[\s>]/g)).toBeNull()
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
