import { test, expect, type Page } from '@playwright/test'
import { signInTestUser } from '../helpers/test-auth'
import { GameShellPage, requireBox } from '../pages/GameShellPage'

/**
 * Standard game shell coverage (HPA-1293) with Snake as the first pilot:
 * chrome, geometry, fonts, sheet flow (Start / Pause / Results), real
 * keyboard + touch input and the session-bar account affordances. Mine
 * Grid and Circuit Hacker scenarios are appended by later tasks.
 *
 * Gameplay is driven with real input (keyboard / D-pad taps). The
 * `window.snakeGame` debug handle is only read for state assertions and
 * used for no input; the terminal state is reached by steering into a wall
 * (the snake starts mid-board heading right, so one ArrowUp turn dies at
 * the top wall in ~11 moves × 150ms — fully deterministic, food on the
 * path cannot save it).
 *
 * The account flow must keep its run alive while it works (the mandatory
 * Start sheet leaves the bar inert until dismissed), so it freezes game
 * time first with `page.clock` install + pauseAt: SnakeGame's Date.now-
 * driven move tick and the GameTimer countdown cannot advance, so the run
 * cannot end no matter how slowly the account steps complete.
 */

const KICKER = 'N°·13 · Mid-water'
const TITLE = 'Snake'
const BAR_HEIGHT = 56
const DEATH_TIMEOUT = 15000

/** A display name long enough to stress the compact trigger + menu clamp. */
const LONG_DISPLAY_NAME =
    'Maximilian Ferdinand Bartholomew Montgomery-Abercrombie the Third'

/** Read-only projection of the snake model via the debug handle. */
async function snakeState(page: Page) {
    return page.evaluate(() => {
        const handle = (
            window as unknown as {
                snakeGame?: {
                    getState?: () => Record<string, unknown> | undefined
                }
            }
        ).snakeGame
        const state = handle?.getState?.()
        if (!state) {
            return null
        }
        return {
            direction: String(state.direction),
            gameStarted: state.gameStarted === true,
            isGameOver: state.isGameOver === true,
            score: Number(state.score),
            timeRemaining: Number(state.timeRemaining),
            maxLength: Number(state.maxLength),
            foodsEaten: Number(state.foodsEaten),
        }
    })
}

async function pollDirection(page: Page, direction: string) {
    await expect
        .poll(async () => (await snakeState(page))?.direction, {
            timeout: 5000,
        })
        .toBe(direction)
}

test.describe('Standard game shell — Snake (desktop 1280×800)', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    let shell: GameShellPage

    test.beforeEach(({ page }) => {
        shell = new GameShellPage(page, {
            path: '/snake',
            boardId: 'snake-container',
        })
    })

    test('start sheet, HUD, fonts and shell geometry', async ({ page }) => {
        await shell.goto()
        await shell.expectShell({ kicker: KICKER, title: TITLE })

        // Mandatory Start sheet, page behind it needs no scrolling.
        await shell.expectSheet(TITLE)

        // Escape must not dismiss a mandatory sheet.
        await page.keyboard.press('Escape')
        await shell.expectSheet(TITLE)

        // And Start sits fully in view before any click could scroll it
        // into place.
        await shell.expectFullyInView(shell.startButton, 'Start button')

        const scroll = await page.evaluate(() => ({
            scrollHeight: document.documentElement.scrollHeight,
            clientHeight: document.documentElement.clientHeight,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
        }))
        expect(scroll.scrollHeight).toBeLessThanOrEqual(scroll.clientHeight)
        expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth)

        // HUD: Score / Time / Length + timer bar, idle values.
        await expect(shell.hud).toBeVisible()
        for (const label of ['Score', 'Time', 'Length']) {
            await expect(
                shell.hud.locator('.std-stat-label', { hasText: label })
            ).toBeVisible()
        }
        await expect(page.locator('#snake-score')).toHaveText('0')
        await expect(page.locator('#snake-time')).toHaveText('60')
        await expect(page.locator('#snake-length')).toHaveText('3')
        await expect(shell.timerBar).toBeVisible()
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '100')

        // Font roles: Fraunces display title, Inter UI, JetBrains Mono HUD.
        const fonts = await shell.computedFonts()
        expect(fonts.title).toContain('Fraunces')
        expect(fonts.body).toContain('Inter')
        expect(fonts.hudValue).toContain('JetBrains Mono')

        await shell.expectGeometry({ barHeight: BAR_HEIGHT })
        await shell.expectNoHorizontalOverflow()
    })

    test('keyboard steering, pause freeze, resume, restart', async ({
        page,
    }) => {
        await shell.goto()
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await expect(shell.timerBar).toBeVisible()

        // The Pause tool is accessible-named "Pause" while running.
        const pauseTool = page.getByRole('button', {
            name: 'Pause',
            exact: true,
        })
        await expect(pauseTool).toBeVisible()

        // Reverse-direction rule, read via the debug handle: the initial
        // heading is right, so the opposite 'left' is ignored — the model
        // never turns, even past two move ticks (150ms each).
        await page.keyboard.press('ArrowLeft')
        await page.waitForTimeout(400)
        expect((await snakeState(page))?.direction).toBe('right')

        // A perpendicular turn steers with no extra click.
        await page.keyboard.press('ArrowUp')
        await pollDirection(page, 'up')

        // Heading up, 'down' is now the ignored opposite...
        await page.keyboard.press('ArrowDown')
        await page.waitForTimeout(400)
        expect((await snakeState(page))?.direction).toBe('up')

        // ...and 'left' is a legal perpendicular turn.
        await page.keyboard.press('ArrowLeft')
        await pollDirection(page, 'left')

        // P pauses: the sheet opens and time freezes across a real wait.
        await page.keyboard.press('p')
        await shell.expectSheet('Paused')

        // The playing layout holds the shell geometry gate while the run
        // is live (plan gate: live board geometry on desktop too). The
        // boxes are layout-static (the snake moves inside a fixed
        // canvas), so they are read mid-run with the game paused — the
        // check can never race the snake into a wall on a slow worker.
        await shell.expectGeometry({ barHeight: BAR_HEIGHT })

        const frozen = await snakeState(page)
        const frozenHud = await page.locator('#snake-time').textContent()
        await page.waitForTimeout(1300)
        const after = await snakeState(page)
        expect(after?.timeRemaining).toBe(frozen?.timeRemaining)
        await expect(page.locator('#snake-time')).toHaveText(frozenHud ?? '')

        // P resumes; focus is back on the board and the next key steers
        // immediately.
        await page.keyboard.press('p')
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await page.keyboard.press('ArrowUp')
        await pollDirection(page, 'up')

        // Restart (Pause sheet) returns to the idle Start sheet.
        await shell.openPause()
        await shell.restart()
        await shell.expectSheet(TITLE)
        await expect
            .poll(async () => {
                const state = await snakeState(page)
                return state
                    ? { started: state.gameStarted, score: state.score }
                    : null
            })
            .toEqual({ started: false, score: 0 })
    })

    test('finish shows results; play again keeps the board mounted', async ({
        page,
    }) => {
        await shell.goto()
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Tag the canvas element to prove it survives the sheet flow.
        await page.evaluate(() => {
            document
                .querySelector('#snake-container canvas')
                ?.setAttribute('data-e2e-probe', 'mounted')
        })

        // Real input to a deterministic terminal state: turn north, hold —
        // the snake crosses the board and dies at the top wall.
        await page.keyboard.press('ArrowUp')
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })

        // Results shows the run's final score and the three stats.
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)
        const rows = shell.sheet.locator('.std-rows > div')
        await expect(page.locator('#final-score')).toHaveText(
            String(final?.score)
        )
        await expect(
            rows.filter({ hasText: 'Final length' }).locator('dd')
        ).toHaveText(String(final?.maxLength))
        await expect(
            rows.filter({ hasText: 'Food eaten' }).locator('dd')
        ).toHaveText(String(final?.foodsEaten))
        await expect(
            rows.filter({ hasText: 'Survived' }).locator('dd')
        ).toHaveText(/^\d+s$/)

        // Play again returns to the idle Start sheet on the SAME canvas.
        await shell.playAgain()
        await expect
            .poll(async () => (await snakeState(page))?.gameStarted)
            .toBe(false)
        await expect(page.locator('#snake-container canvas')).toHaveAttribute(
            'data-e2e-probe',
            'mounted'
        )
    })

    test('fine pointer: no D-pad, keyboard hint visible', async () => {
        await shell.goto()
        await shell.dpad().expectHidden()
        await expect(shell.hint).toBeVisible()
        await expect(shell.hint).toHaveText('Arrows / WASD steer · P pauses')
    })
})

test.describe('Standard game shell — Snake (phone 390×844 touch)', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    let shell: GameShellPage

    test.beforeEach(({ page }) => {
        shell = new GameShellPage(page, {
            path: '/snake',
            boardId: 'snake-container',
        })
    })

    test('touch D-pad steers; hint hidden; shell geometry holds', async ({
        page,
    }) => {
        await shell.goto()
        await shell.expectShell({ kicker: KICKER, title: TITLE })
        await shell.dpad().expectVisible()
        await expect(shell.hint).toBeHidden()

        await shell.start()
        await shell.expectNoSheet()

        // Reverse-direction rule via the D-pad, read via the debug
        // handle: the initial heading is right, so the opposite 'left' is
        // ignored even past two move ticks; the perpendicular 'up'
        // steers.
        await shell.dpad().press('left')
        await page.waitForTimeout(400)
        expect((await snakeState(page))?.direction).toBe('right')
        await shell.dpad().press('up')
        await pollDirection(page, 'up')

        await shell.expectGeometry({ barHeight: BAR_HEIGHT })
        await shell.expectNoHorizontalOverflow()
    })

    test('account bar: guest link, signed-in trigger, clamped menu, logout', async ({
        page,
    }) => {
        // Deterministic freeze (repo-proven page.clock pattern, see the
        // 2048 spec): the mandatory Start sheet leaves the bar inert until
        // dismissed, so the run must be live during the account steps.
        // After pauseAt, SnakeGame's Date.now-driven move tick and the
        // GameTimer countdown cannot advance — the run cannot end no
        // matter how slowly the steps below complete.
        await page.clock.install()
        await shell.goto()
        const account = shell.account()

        // Guest: sign-in link lives in the 56px bar.
        await expect(account.signInLink).toBeVisible()
        const guestBarBox = await shell.bar.boundingBox()
        requireBox(guestBarBox, 'GameBar is rendered')
        expect(guestBarBox.height).toBe(BAR_HEIGHT)

        // Sign in as the seeded test user, then set a long display name
        // through the real profile route (GameBar renders SSR-side).
        await signInTestUser(page)
        await shell.goto()
        const response = await page.request.post('/api/user/profile', {
            data: { name: LONG_DISPLAY_NAME },
        })
        expect(response.status()).toBe(200)
        await page.reload()

        // Freeze game time 1s ahead, then start: the run stays alive (but
        // motionless) for every account step below, so the logout reload
        // raises the game's beforeunload guard — a real user confirms it.
        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
        await shell.start()
        await shell.expectNoSheet()

        // The shared helper's trigger locator is the real affordance; its
        // compact accessible name carries the long display name.
        await expect(account.trigger).toBeVisible()
        await expect(account.trigger).toHaveAccessibleName(
            `Account: ${LONG_DISPLAY_NAME}`
        )
        const barBox = await shell.bar.boundingBox()
        requireBox(barBox, 'GameBar is rendered')
        const triggerBox = await account.trigger.boundingBox()
        requireBox(triggerBox, 'account trigger is rendered')
        expect(triggerBox.y).toBeGreaterThanOrEqual(barBox.y)
        expect(triggerBox.y + triggerBox.height).toBeLessThanOrEqual(
            barBox.y + BAR_HEIGHT
        )

        // The open menu stays inside the 390px viewport.
        await account.trigger.click()
        await expect(account.menu).toBeVisible()
        const menuBox = await account.menu.boundingBox()
        requireBox(menuBox, 'account menu is rendered')
        expect(menuBox.x).toBeGreaterThanOrEqual(0)
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(390)
        await shell.expectNoHorizontalOverflow()

        // Logout works: the reload lands back on the guest bar. The live
        // (frozen) run raises the game's beforeunload guard — a real user
        // confirms it.
        page.once('dialog', dialog => {
            void dialog.accept()
        })
        await account.logout.click()
        await expect(account.signInLink).toBeVisible({ timeout: 15000 })
    })
})
