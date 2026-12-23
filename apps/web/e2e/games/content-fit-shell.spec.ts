import { test, expect } from '@playwright/test'

/**
 * Regression coverage for content-fit boards on a short landscape viewport:
 * the host must not center upward into the HUD, and its content must not be
 * clipped by overflow:hidden — the page scrolls instead.
 */
const contentFitRoutes = [
    { title: 'Quick Math', path: '/quick-math' },
    { title: 'Word Scramble', path: '/word-scramble' },
]

test.describe('content-fit standard shell boards', () => {
    test.use({ viewport: { width: 844, height: 390 } })

    for (const { title, path } of contentFitRoutes) {
        test(`${title} stays below the HUD with its controls inside the host`, async ({
            page,
        }) => {
            await page.goto(path)
            const startSheet = page.locator(
                'dialog[data-game-sheet][data-sheet="start"]'
            )
            await expect(startSheet).toBeVisible()
            await startSheet.getByRole('button', { name: 'Start' }).click()
            await expect(
                page.locator('dialog[data-game-sheet]')
            ).not.toBeVisible()

            const expectContentFit = async () => {
                const metrics = await page.evaluate(() => {
                    const box = (element: Element) => {
                        const rect = element.getBoundingClientRect()
                        return {
                            top: rect.top,
                            bottom: rect.bottom,
                            left: rect.left,
                            right: rect.right,
                        }
                    }
                    const hud = document.querySelector('.std-hud')
                    const host =
                        document.querySelector<HTMLElement>('.std-board-host')
                    if (!hud || !host) {
                        return null
                    }
                    return {
                        hud: box(hud),
                        host: {
                            ...box(host),
                            clientHeight: host.clientHeight,
                            scrollHeight: host.scrollHeight,
                        },
                        controls: Array.from(
                            host.querySelectorAll('input, button')
                        ).map(box),
                        document: {
                            clientHeight: document.documentElement.clientHeight,
                            scrollHeight: document.documentElement.scrollHeight,
                        },
                    }
                })
                expect(
                    metrics,
                    'shell HUD and board host are rendered'
                ).not.toBeNull()
                if (!metrics) {
                    return
                }

                expect(metrics.host.top).toBeGreaterThanOrEqual(
                    metrics.hud.bottom - 0.5
                )
                expect(metrics.host.scrollHeight).toBeLessThanOrEqual(
                    metrics.host.clientHeight + 1
                )
                for (const control of metrics.controls) {
                    expect(control.bottom).toBeLessThanOrEqual(
                        metrics.host.bottom + 0.5
                    )
                }
                expect(metrics.document.scrollHeight).toBeGreaterThan(
                    metrics.document.clientHeight
                )
            }

            await expectContentFit()

            // Enlarged browser text makes the content taller than the
            // short-stage floor; the same fit contract must hold then.
            await page.evaluate(
                () =>
                    new Promise<void>(resolve => {
                        document.documentElement.style.fontSize = '32px'
                        requestAnimationFrame(() => resolve())
                    })
            )
            await expectContentFit()
        })
    }
})
