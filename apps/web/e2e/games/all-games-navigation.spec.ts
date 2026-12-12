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

// Standard game shell pilots render the GameBar: no "Home" nav link — the
// CETUS wordmark is the way home (href="/"). Their mandatory Start sheet
// (showModal) gates the bar until a run starts, so the loop below starts a
// run before clicking the wordmark for these games.
const SHELL_GAMES = new Set(['snake', 'mine_grid', 'circuit_hacker'])

// Games whose live run actually registers a beforeunload guard (verified
// against each initializer): only these may prompt during the loop's own
// leave click. Deliberately NOT the same set as SHELL_GAMES/FIELD_PLATE_GAMES
// — Circuit Hacker and Bejeweled take the shell/field-plate leave FLOW but
// register no guard, so a prompt from them must be recorded as unexpected
// and fail their leg instead of being silently accepted.
const LEAVE_PROMPT_GAMES = new Set([
    'snake',
    'mine_grid',
    'tetris',
    'bubble_shooter',
    '2048',
])

test.describe('Game catalog navigation', () => {
    test('every specimen card on the homepage navigates to its game page', async ({
        page,
    }) => {
        // 23 sequential page navigations through the dev server's on-demand
        // compilation exceed the default 30s test timeout.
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
        // Same 23-navigation loop as the specimen-card test above.
        test.slow()
        // Shell pilots start a LIVE run before leaving via the wordmark; the
        // run's beforeunload guard opens a dialog a real user confirms. One
        // persistent handler for the whole loop: page.once() drops the LAST
        // dialog handler the moment it fires and Playwright then force-
        // closes the still-open dialog — racing the in-flight accept()
        // ("Cannot accept dialog which is already handled") and canceling
        // the navigation (surfaced when Mine Grid joined this branch).
        // STRICT scope: a beforeunload is confirmed ONLY while a live run
        // is being left through the loop's own leave click (armed window)
        // AND the current game legitimately starts such a run (shell
        // pilots via the wordmark, field plates via their catalogue
        // link). A beforeunload raised by any other game — whose loop leg
        // never starts a run — or at any other point (initial navigation,
        // sheet interactions) is recorded like any other dialog type,
        // dismissed, and fails that game's leg, so a blanket accept can
        // never green-light an unexpected dialog.
        const unexpectedDialogs: string[] = []
        let currentGame = '(before the loop)'
        let expectingBeforeUnload = false
        page.on('dialog', dialog => {
            const expectedBeforeUnload =
                dialog.type() === 'beforeunload' &&
                expectingBeforeUnload &&
                LEAVE_PROMPT_GAMES.has(currentGame)
            if (expectedBeforeUnload) {
                void dialog.accept().catch(() => undefined)
                return
            }
            unexpectedDialogs.push(
                `${currentGame}: ${dialog.type()}: ${dialog.message()}`
            )
            void dialog.dismiss().catch(() => undefined)
        })
        for (const game of NAV_TARGETS) {
            currentGame = game.id
            // Standard-shell games: install the fake clock BEFORE loading
            // the page and pause it below before Start, so the just-started
            // run cannot end (and open the mandatory Results sheet over the
            // CETUS link) while this test is delayed.
            if (SHELL_GAMES.has(game.id)) {
                await page.clock.install()
            }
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
                // Arm the narrow window: the live run's beforeunload guard
                // (tetris/2048/bubble shooter register one) may be
                // confirmed ONLY during this catalogue-link step. The URL
                // only settles after the dialog is accepted, so the flag
                // cannot reset too early.
                expectingBeforeUnload = true
                await page.getByRole('link', { name: '← Catalogue' }).click()
                await expect(page).toHaveURL('/#games')
                expectingBeforeUnload = false
            } else if (SHELL_GAMES.has(game.id)) {
                // Standard shell: the mandatory Start sheet (showModal)
                // leaves the GameBar inert until dismissed — start the run
                // first, then follow the CETUS wordmark home. The live run
                // raises the game's beforeunload guard on navigation; a
                // real user confirms it. The fake clock (installed above,
                // before goto) is paused BEFORE Start so the run stays
                // live-but-motionless through the link click no matter
                // how long the worker stalls between steps.
                await page.clock.pauseAt(
                    await page.evaluate(() => Date.now() + 600_000)
                )
                await expect(page.locator('#start-btn')).toBeEnabled({
                    timeout: 10000,
                })
                await page.locator('#start-btn').click()
                await expect(
                    page.locator('dialog[data-game-sheet]')
                ).toBeHidden()
                // Arm the narrow window: the live run's beforeunload guard
                // (snake and Mine Grid register one) may be confirmed ONLY
                // during this wordmark step (a real user confirms it). The
                // URL only settles after the dialog is accepted, so the
                // flag cannot reset too early.
                expectingBeforeUnload = true
                await page.getByRole('link', { name: 'C CETUS' }).click()
                await expect(page).toHaveURL('/')
                expectingBeforeUnload = false
                // Unfreeze before the remaining games navigate.
                await page.clock.resume()
            } else {
                await page.getByRole('link', { name: 'Home' }).click()
                await expect(page).toHaveURL('/')
            }
            // The depth-zoned catalog is the homepage's landing marker.
            await expect(
                page.getByRole('heading', { name: 'SHALLOW' })
            ).toBeVisible()
            // Any unexpected dialog observed during THIS game's leg fails
            // right here — the strict handler only ever confirms the
            // beforeunload guard of a game known to register one.
            expect(
                unexpectedDialogs,
                `${game.id} raised an unexpected dialog`
            ).toEqual([])
        }
    })
})
