import { test, expect } from '@playwright/test'
import { GAMES, getGameUrl } from '@cetus/shared/games'

const NAV_TARGETS = GAMES.filter(g => g.isActive).map(g => ({
    title: g.name,
    url: getGameUrl(g.id),
    id: g.id,
}))

// Field plate pages (tetris, bubble-shooter, bejeweled, 2048) swap the
// shared GamePage chrome for a bespoke header whose home link is the
// "← Catalogue" anchor (href="/#games").
const FIELD_PLATE_GAMES = new Set([
    'tetris',
    'bubble_shooter',
    'bejeweled',
    '2048',
])

// Standard game shell pilots (HPA-1293) render the 56px GameBar: no "Home"
// nav link — the CETUS wordmark is the way home (href="/").
const SHELL_GAMES = new Set(['snake'])

test.describe('Game catalog navigation', () => {
    test('every specimen card on the homepage navigates to its game page', async ({
        page,
    }) => {
        // Same 23-navigation loop as the Home-link test below.
        test.slow()
        for (const game of NAV_TARGETS) {
            await page.goto('/')
            // A specimen is an <a data-testid="specimen-card"> whose whole
            // vessel is the link (no separate "Play Now" link). Featured games
            // render twice (hero vitrine + their depth zone); both link to the
            // same URL, so the first match is fine.
            const card = page
                .getByTestId('specimen-card')
                .filter({ hasText: game.title })
                .first()
            await expect(card).toBeVisible()
            await card.click()
            await expect(page).toHaveURL(game.url)
        }
    })

    test('every game page has a working Home link back to the catalog', async ({
        page,
    }) => {
        // 23 sequential page navigations through the dev server's
        // on-demand compilation exceed the default 30s test timeout
        // (pre-existing slowness, surfaced by HPA-1293's pilot addition);
        // the assertions themselves are unchanged.
        test.slow()
        for (const game of NAV_TARGETS) {
            await page.goto(game.url)
            if (FIELD_PLATE_GAMES.has(game.id)) {
                // Field plates gate the page behind the intro sheet; start
                // the dive to release the header, then follow its catalogue
                // link back home.
                await expect(page.locator('#start-btn')).toBeEnabled({
                    timeout: 10000,
                })
                await page.locator('#start-btn').click()
                await expect(page.locator('#field-sheet')).toBeHidden()
                await page.getByRole('link', { name: '← Catalogue' }).click()
                await expect(page).toHaveURL('/#games')
            } else if (SHELL_GAMES.has(game.id)) {
                // Standard shell: the mandatory Start sheet (showModal)
                // leaves the GameBar inert until dismissed — start the run
                // first, then follow the CETUS wordmark home. The live run
                // raises the game's beforeunload guard on navigation; a
                // real user confirms it.
                await expect(page.locator('#start-btn')).toBeEnabled({
                    timeout: 10000,
                })
                await page.locator('#start-btn').click()
                await expect(
                    page.locator('dialog[data-game-sheet]')
                ).toBeHidden()
                page.once('dialog', dialog => {
                    void dialog.accept()
                })
                await page.getByRole('link', { name: 'C CETUS' }).click()
                await expect(page).toHaveURL('/')
            } else {
                await page.getByRole('link', { name: 'Home' }).click()
                await expect(page).toHaveURL('/')
            }
            // The depth-zoned catalog is the homepage's landing marker.
            await expect(
                page.getByRole('heading', { name: 'SHALLOW' })
            ).toBeVisible()
        }
    })
})
