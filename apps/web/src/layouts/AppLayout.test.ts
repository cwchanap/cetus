// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest'
import { createContainer } from '@/test/createContainer'
import AppLayout from './AppLayout.astro'

// Extract the <body> tag's class attribute as tokens. The `\s` boundary is
// load-bearing: it keeps a lookalike attribute such as data-class="theme-web"
// from matching. (This suite runs in the node env, so there is no DOMParser
// to parse the HTML and read body.classList instead.)
function getBodyClassTokens(html: string): string[] {
    const bodyTag = html.match(/<body[^>]*>/)?.[0] ?? ''
    const classAttr = bodyTag.match(/\sclass="([^"]*)"/)?.[1] ?? ''
    return classAttr.split(/\s+/).filter(Boolean)
}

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

    it('applies exact theme class tokens on the body class attribute for both themes', async () => {
        for (const theme of ['abyssal', 'default'] as const) {
            const html = await container.renderToString(AppLayout, {
                props: { theme, title: 'Test' },
                locals: { user: null, session: null },
                slots: { default: '<p>content</p>' },
            })
            // Assert only on the <body> tag's own class attribute (see
            // getBodyClassTokens) so a token in another attribute can never
            // satisfy the assertion.
            const tokens = getBodyClassTokens(html)
            expect(tokens, `theme=${theme} class tokens`).toContain('theme-web')
            expect(tokens, `theme=${theme} class tokens`).not.toContain(
                'font-inter'
            )
            if (theme === 'abyssal') {
                expect(tokens, `theme=${theme} class tokens`).toContain(
                    'theme-abyssal'
                )
            } else {
                expect(tokens, `theme=${theme} class tokens`).not.toContain(
                    'theme-abyssal'
                )
            }
        }
    })

    it('body class extraction ignores a data-class lookalike attribute', () => {
        // Regression: data-class="theme-web …" alone must NOT satisfy the
        // body class assertions above (review fix round 3).
        const tokens = getBodyClassTokens(
            '<body data-class="theme-web theme-abyssal" class="unrelated">'
        )
        expect(tokens).toEqual(['unrelated'])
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

    describe('rewardModal prop (HPA-1293)', () => {
        const renderLayout = async (rewardModal?: boolean) =>
            container.renderToString(AppLayout, {
                props:
                    rewardModal === undefined
                        ? { title: 'Test' }
                        : { title: 'Test', rewardModal },
                locals: { user: null, session: null },
                slots: { default: '<p>content</p>' },
            })

        const islandProps = (html: string) =>
            html.match(/props="([^"]*)"/)?.[1] ?? ''

        it('defaults to the legacy island: modal=false forwarded, overlay shells SSRd', async () => {
            const html = await renderLayout()
            // Astro serializes the island prop explicitly (encoded false).
            expect(islandProps(html)).toContain('&quot;modal&quot;:[0,false]')
            expect(html).toContain('id="achievement-award-overlay"')
            expect(html).not.toContain('data-cetus-reward-dialog')
        })

        it('forwards rewardModal as the island modal prop: dialog SSRd, legacy overlays unmounted', async () => {
            const html = await renderLayout(true)
            expect(islandProps(html)).toContain('&quot;modal&quot;:[0,true]')
            expect(html).toContain('data-cetus-reward-dialog')
            // In modal mode the legacy overlay divs are unmounted (no
            // duplicate live regions), per the presentation contract.
            expect(html).not.toContain('id="achievement-award-overlay"')
            expect(html).not.toContain('id="challenge-complete-overlay"')
        })
    })
})
