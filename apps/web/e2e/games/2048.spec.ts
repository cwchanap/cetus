import { test, expect, type Locator, type Page } from '@playwright/test'
import type { Game2048InitResult } from '@/lib/games/2048/initFramework'
import type { Game2048State } from '@cetus/games/2048/frameworkTypes'

const readState = (page: Page) =>
    page.evaluate(() =>
        (
            window as unknown as Window & {
                game2048: Game2048InitResult
            }
        ).game2048.getState()
    )

// Arrange deterministic positions, then exercise the real inputs and lifecycle.
const setBoard = (page: Page, values: number[][]) =>
    page.evaluate(values => {
        const handle = (
            window as unknown as Window & { game2048: Game2048InitResult }
        ).game2048
        const state = (handle.game as unknown as { state: Game2048State }).state
        state.board = values.map((row, r) =>
            row.map((value, col) =>
                value
                    ? {
                          id: `fixture-${r}-${col}`,
                          value,
                          position: { row: r, col },
                      }
                    : null
            )
        )
        state.maxTile = Math.max(state.maxTile, ...values.flat())
        handle.renderer.render(handle.getState())
    }, values)

const pair = [
    [2, 2, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
]
const pair32 = [
    [32, 32, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
]
const winPair = [
    [1024, 1024, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
]
const finalMove = [
    [2, 2, 8, 16],
    [8, 16, 32, 64],
    [16, 32, 64, 128],
    [32, 64, 128, 256],
]
const winStuckFinal = [
    [1024, 1024, 8, 16],
    [8, 16, 32, 64],
    [16, 32, 64, 128],
    [32, 64, 128, 256],
]

const sheetFor = (page: Page) => page.locator('dialog[data-game-sheet]')
const statValue = (sheet: Locator, label: string) =>
    sheet.locator('.std-rows > div').filter({ hasText: label }).locator('dd')

async function expectInsetCanvasRing(canvas: Locator) {
    const style = await canvas.evaluate(el => {
        const computed = getComputedStyle(el)
        return {
            boxShadow: computed.boxShadow,
            outlineStyle: computed.outlineStyle,
        }
    })
    expect(style.boxShadow).toContain('inset')
    expect(style.boxShadow).not.toBe('none')
    expect(style.outlineStyle).toBe('none')
}

async function gotoReady(page: Page) {
    await page.goto('/2048')
    await expect(sheetFor(page)).toBeVisible()
    await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 15000 })
}

async function startRun(page: Page) {
    await page.locator('#start-btn').click()
    await expect(sheetFor(page)).toBeHidden()
    await expect
        .poll(() => page.evaluate(() => document.activeElement?.id ?? null))
        .toBe('game-2048-container')
}

async function waitForDecision(page: Page, title: string) {
    const sheet = sheetFor(page)
    await expect(sheet).toHaveAttribute('data-sheet', 'pause')
    await expect(sheet.locator('.std-sheet-title')).toHaveText(title)
    await expect(sheet.locator('.std-sheet-title')).toBeFocused()
}

async function chooseUndos(sheet: Locator, label: string) {
    const group = sheet.getByRole('group', { name: 'Undos per dive' })
    await group.locator('.std-seg-item').filter({ hasText: label }).click()
    await expect(group.getByRole('radio', { name: label })).toBeChecked()
}

test.describe('2048 standard shell', () => {
    test('keyboard play, undo, Help auto-pause, Pause, Results and replay use the live game', async ({
        page,
    }, testInfo) => {
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.route('**/api/scores', route =>
            route.fulfill({ json: { success: true, newAchievements: [] } })
        )
        await gotoReady(page)
        const sheet = sheetFor(page)
        await expect(page).toHaveTitle('2048 — Cetus')
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(sheet.locator('.std-sheet-title')).toHaveText('2048')
        await expect(sheet.locator('.std-sheet-title')).toBeFocused()
        await page.screenshot({ path: testInfo.outputPath('2048-intro.png') })

        await sheet
            .getByRole('button', { name: 'How to play', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'help')
        await page.keyboard.press('Escape')
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(sheet.locator('.std-sheet-title')).toBeFocused()

        await startRun(page)
        const canvas = page.locator('#game-2048-container canvas')
        await actSetBoardAndMove(page, pair, 'ArrowLeft')
        await expect(page.locator('#score-display')).toHaveText('4')
        await expect(page.locator('#undo-btn')).toBeEnabled()
        await page.keyboard.press('u')
        await expect(page.locator('#score-display')).toHaveText('0')
        await expect(page.locator('#game-status')).toHaveText(
            'Move undone. 0 undos left.'
        )
        await expect(page.locator('#undo-btn')).toBeDisabled()

        await setBoard(page, pair32)
        await canvas.focus()
        await canvas.press('ArrowLeft')
        await expect(page.locator('#score-display')).toHaveText('64')
        await expect(page.locator('#next-target')).toHaveText('128')
        await expect(page.locator('[data-milestone="64"]')).toHaveAttribute(
            'aria-label',
            '64, reached'
        )
        await expect(page.locator('.std-hud .std-stat-label')).toHaveText([
            'Score',
            'Best',
            'Next tile',
        ])

        // Help from play auto-pauses; closing returns to the live board.
        await page.getByRole('button', { name: 'How to play' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'help')
        const held = await readState(page)
        expect(held.isPaused).toBe(true)
        await page.keyboard.press('ArrowDown')
        expect((await readState(page)).moveCount).toBe(held.moveCount)
        await sheet.getByRole('button', { name: 'Got it' }).click()
        await expect(sheet).toBeHidden()
        await expect
            .poll(() => page.evaluate(() => document.activeElement?.id ?? null))
            .toBe('game-2048-container')
        expect((await readState(page)).isPaused).toBe(false)

        await page.locator('#pause-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await sheet.locator('.std-sheet-title').focus()
        await page.keyboard.press('p')
        await expect(sheet).toBeHidden()
        expect((await readState(page)).isPaused).toBe(false)

        await page.locator('#pause-btn').click()
        await sheet
            .getByRole('button', { name: 'End Game', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect(sheet.locator('.std-sheet-title')).toHaveText(
            'Run complete'
        )
        await expect(page.locator('#final-score')).toHaveText('64')
        await expect(statValue(sheet, 'Highest tile')).toHaveText('64')
        await expect(statValue(sheet, 'Moves made')).toHaveText('1')
        await expect(statValue(sheet, 'Merges')).toHaveText('1')
        await page.screenshot({ path: testInfo.outputPath('2048-results.png') })

        await sheet.getByRole('button', { name: 'Play again' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(page.locator('#start-btn')).toBeEnabled()
        expect((await readState(page)).isActive).toBe(false)
        await expect(page.locator('#score-display')).toHaveText('0')
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toHaveCount(0)
    })

    test('keyboard navigation shows an inset focus ring on the canvas, including return from Undo', async ({
        page,
    }) => {
        await gotoReady(page)
        await startRun(page)
        const canvas = page.locator('#game-2048-container canvas')
        await page.keyboard.press('Tab')
        await expect(canvas).toBeFocused()
        await expectInsetCanvasRing(canvas)

        await setBoard(page, pair)
        await canvas.press('ArrowLeft')
        await expect(page.locator('#undo-btn')).toBeEnabled()
        await page.locator('#undo-btn').focus()
        await page.keyboard.press('Enter')
        await expect(canvas).toBeFocused()
        await expectInsetCanvasRing(canvas)
    })

    test('win with moves left pauses into a blocked decision, Keep playing resumes, and results submit at finish', async ({
        page,
    }, testInfo) => {
        await page.setViewportSize({ width: 1280, height: 900 })
        let submissions = 0
        await page.route('**/api/scores', route => {
            submissions++
            return route.fulfill({
                json: { success: true, newAchievements: [] },
            })
        })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await startRun(page)
        await setBoard(page, winPair)
        const canvas = page.locator('#game-2048-container canvas')
        await canvas.focus()
        await canvas.press('ArrowLeft')
        await waitForDecision(page, '2048 reached')

        expect((await readState(page)).isPaused).toBe(true)
        expect(submissions).toBe(0)
        await expect(
            sheet.getByRole('button', { name: 'Keep playing' })
        ).toBeVisible()
        await expect(
            sheet.getByRole('button', { name: 'Finish' })
        ).toBeVisible()
        for (const name of ['Resume', 'Restart', 'Play again', 'End Game']) {
            await expect(
                sheet.getByRole('button', { name, exact: true })
            ).toHaveCount(0)
        }
        await expect(sheet).not.toContainText('New best')
        await expect(sheet).not.toContainText('Previous best')
        await page.screenshot({ path: testInfo.outputPath('2048-win.png') })

        // P, Escape and a backdrop click cannot dismiss or resume the decision.
        await page.keyboard.press('p')
        await page.keyboard.press('Escape')
        await page.evaluate(() => {
            const dialog = document.querySelector<HTMLDialogElement>(
                'dialog[data-game-sheet]'
            )
            dialog?.dispatchEvent(
                new MouseEvent('click', { bubbles: true, cancelable: true })
            )
        })
        await expect(sheet).toBeVisible()
        await expect(sheet.locator('.std-sheet-title')).toHaveText(
            '2048 reached'
        )
        expect((await readState(page)).isPaused).toBe(true)

        await sheet.getByRole('button', { name: 'Keep playing' }).click()
        await expect(sheet).toBeHidden()
        expect((await readState(page)).isPaused).toBe(false)
        await expect
            .poll(() => page.evaluate(() => document.activeElement?.id ?? null))
            .toBe('game-2048-container')
        const afterWin = await readState(page)
        await canvas.press('ArrowDown')
        await expect
            .poll(async () => (await readState(page)).moveCount)
            .toBe(afterWin.moveCount + 1)
        await expect(page.locator('#next-target')).toHaveText('4096')
        await expect(page.locator('[data-milestone="2048"]')).toHaveAttribute(
            'aria-label',
            '2048, reached'
        )
        expect(submissions).toBe(0)

        await page.locator('#pause-btn').click()
        await sheet.getByRole('button', { name: 'End Game' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect.poll(() => submissions).toBe(1)
        await expect(statValue(sheet, 'Highest tile')).toHaveText('2048')
    })

    test('win -> continue -> stuck -> undo -> finish submits only at finish', async ({
        page,
    }) => {
        let submissions = 0
        await page.route('**/api/scores', route => {
            submissions++
            return route.fulfill({
                json: { success: true, newAchievements: [] },
            })
        })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await startRun(page)
        const canvas = page.locator('#game-2048-container canvas')

        await setBoard(page, winPair)
        await canvas.focus()
        await canvas.press('ArrowLeft')
        await waitForDecision(page, '2048 reached')
        expect(submissions).toBe(0)
        await sheet.getByRole('button', { name: 'Keep playing' }).click()
        await expect(sheet).toBeHidden()
        expect(submissions).toBe(0)

        await setBoard(page, finalMove)
        await canvas.press('ArrowLeft')
        await waitForDecision(page, 'No moves left')
        expect(submissions).toBe(0)
        await sheet.getByRole('button', { name: 'Undo last move' }).click()
        await expect(sheet).toBeHidden()
        expect((await readState(page)).stuck).toBe(false)
        expect((await readState(page)).isPaused).toBe(false)
        expect(submissions).toBe(0)

        await page.locator('#pause-btn').click()
        await sheet.getByRole('button', { name: 'End Game' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect.poll(() => submissions).toBe(1)
        await expect(statValue(sheet, 'Highest tile')).toHaveText('2048')
    })

    test('simultaneous win + stuck with undo keeps the decision paused until resolved', async ({
        page,
    }) => {
        let submissions = 0
        await page.route('**/api/scores', route => {
            submissions++
            return route.fulfill({
                json: { success: true, newAchievements: [] },
            })
        })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await startRun(page)
        await setBoard(page, winStuckFinal)
        const before = (await readState(page)).board
        const canvas = page.locator('#game-2048-container canvas')
        await canvas.focus()
        await canvas.press('ArrowLeft')
        await waitForDecision(page, '2048 reached')
        expect((await readState(page)).stuck).toBe(true)
        expect((await readState(page)).isGameOver).toBe(false)
        expect(submissions).toBe(0)

        await sheet.getByRole('button', { name: 'Keep playing' }).click()
        await waitForDecision(page, 'No moves left')
        expect((await readState(page)).isPaused).toBe(true)
        expect(submissions).toBe(0)

        await sheet.getByRole('button', { name: 'Undo last move' }).click()
        await expect(sheet).toBeHidden()
        const afterUndo = await readState(page)
        expect(afterUndo).toMatchObject({
            stuck: false,
            isPaused: false,
            won: true,
        })
        expect(afterUndo.board).toEqual(before)
        expect(submissions).toBe(0)

        await page.locator('#pause-btn').click()
        await sheet.getByRole('button', { name: 'End Game' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect.poll(() => submissions).toBe(1)
    })

    test('simultaneous win + stuck without undo: Keep playing finishes once', async ({
        page,
    }) => {
        let submissions = 0
        await page.route('**/api/scores', route => {
            submissions++
            return route.fulfill({
                json: { success: true, newAchievements: [] },
            })
        })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await startRun(page)
        await page.locator('#pause-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await chooseUndos(sheet, 'None')
        await sheet.getByRole('button', { name: 'Restart' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await startRun(page)
        expect((await readState(page)).undosLeft).toBe(0)

        await setBoard(page, winStuckFinal)
        const canvas = page.locator('#game-2048-container canvas')
        await canvas.focus()
        await canvas.press('ArrowLeft')
        await waitForDecision(page, '2048 reached')
        expect((await readState(page)).isGameOver).toBe(false)
        expect(submissions).toBe(0)

        await sheet.getByRole('button', { name: 'Keep playing' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        expect((await readState(page)).isGameOver).toBe(true)
        await expect(statValue(sheet, 'Highest tile')).toHaveText('2048')
        await expect.poll(() => submissions).toBe(1)
    })

    test('replay while a move animation is pending cancels it and draws the empty reset board', async ({
        page,
    }) => {
        await page.clock.install()
        await gotoReady(page)
        const sheet = sheetFor(page)
        await page.clock.pauseAt(
            await page.evaluate(() => Date.now() + 600_000)
        )
        await startRun(page)
        await setBoard(page, pair32)
        const canvas = page.locator('#game-2048-container canvas')
        await canvas.focus()
        await canvas.press('ArrowLeft')
        await expect.poll(async () => (await readState(page)).moveCount).toBe(1)
        // rAF is frozen: the move is live while its animation is pending.
        await page.locator('#pause-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await sheet
            .getByRole('button', { name: 'End Game', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await sheet.getByRole('button', { name: 'Play again' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        expect((await readState(page)).moveCount).toBe(0)
        expect((await readState(page)).isActive).toBe(false)
        const tileCount = () =>
            page.evaluate(() => {
                const renderer = (
                    window as unknown as {
                        game2048: {
                            renderer: { tileSprites: Map<string, unknown> }
                        }
                    }
                ).game2048.renderer
                return renderer.tileSprites.size
            })
        expect(await tileCount()).toBe(0)

        // Let the cancelled move animation run out; it must not redraw the
        // previous run beneath the Start sheet.
        await page.clock.runFor(500)
        expect(await tileCount()).toBe(0)
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(page.locator('#start-btn')).toBeEnabled()
    })

    for (const reward of ['achievement', 'challenge'] as const) {
        test(`Reduced motion makes the ${reward} reward dialog static`, async ({
            page,
        }) => {
            await page.route('**/api/scores', route =>
                route.fulfill({
                    json: {
                        success: true,
                        newAchievements:
                            reward === 'achievement'
                                ? [
                                      {
                                          id: 'tile_2048',
                                          name: 'Tile Master',
                                          description: 'Reach 2048',
                                          icon: '🏆',
                                          rarity: 'epic',
                                      },
                                  ]
                                : [],
                        challengeUpdates:
                            reward === 'challenge'
                                ? {
                                      completedChallenges: [
                                          {
                                              id: 'first_dive',
                                              name: 'First Dive',
                                              description: 'Finish a dive',
                                              icon: '🏆',
                                              xpReward: 50,
                                          },
                                      ],
                                      xpEarned: 50,
                                      levelUp: true,
                                      newLevel: 2,
                                  }
                                : undefined,
                    },
                })
            )
            await gotoReady(page)
            const sheet = sheetFor(page)
            await startRun(page)
            await page.locator('#pause-btn').click()
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await sheet.getByRole('button', { name: /Reduced motion/ }).click()
            await expect(
                sheet.getByRole('button', { name: /Reduced motion/ })
            ).toHaveAttribute('aria-pressed', 'true')
            await sheet
                .getByRole('button', { name: 'End Game', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'results')

            const rewardDialog = page.locator(
                'dialog[data-cetus-reward-dialog]'
            )
            await expect(rewardDialog).toBeVisible({ timeout: 15000 })
            await expect(rewardDialog).toHaveAttribute(
                'data-reduced-motion',
                'true'
            )
            await expect(rewardDialog).toHaveClass(/reward-reduced-motion/)
            expect(
                await rewardDialog.evaluate(
                    el => el.getAnimations({ subtree: true }).length
                )
            ).toBe(0)
            expect(
                await rewardDialog.evaluate(el =>
                    [...el.querySelectorAll('*')].every(child => {
                        const style = getComputedStyle(child)
                        return (
                            style.transitionDuration === '0s' &&
                            style.animationName === 'none'
                        )
                    })
                )
            ).toBe(true)

            await rewardDialog
                .getByRole('button', { name: 'Continue', exact: true })
                .click()
            await expect(rewardDialog).not.toBeVisible()
            await expect(sheet).toHaveAttribute('data-sheet', 'results')
            await expect(sheet.locator('.std-sheet-title')).toBeFocused()
            await sheet.getByRole('button', { name: 'Play again' }).click()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await startRun(page)
            await expect(page.locator('#game-2048-container')).toBeFocused()
        })
    }

    test('system reduced motion defaults board and rewards; toggling it off animates both', async ({
        page,
    }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await page.route('**/api/scores', route =>
            route.fulfill({
                json: {
                    success: true,
                    newAchievements: [
                        {
                            id: 'tile_2048',
                            name: 'Tile Master',
                            description: 'Reach 2048',
                            icon: '🏆',
                            rarity: 'epic',
                        },
                    ],
                },
            })
        )
        await gotoReady(page)
        const sheet = sheetFor(page)
        await startRun(page)
        const rendererReduced = () =>
            page.evaluate(
                () =>
                    (
                        window as unknown as {
                            game2048: {
                                renderer: { reducedMotion: boolean }
                            }
                        }
                    ).game2048.renderer.reducedMotion
            )
        await expect.poll(rendererReduced).toBe(true)
        await page.locator('#pause-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        const motionBtn = sheet.getByRole('button', { name: /Reduced motion/ })
        await expect(motionBtn).toHaveAttribute('aria-pressed', 'true')
        await motionBtn.click()
        await expect(motionBtn).toHaveAttribute('aria-pressed', 'false')
        await expect.poll(rendererReduced).toBe(false)
        await sheet
            .getByRole('button', { name: 'End Game', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')

        const rewardDialog = page.locator('dialog[data-cetus-reward-dialog]')
        await expect(rewardDialog).toBeVisible({ timeout: 15000 })
        await expect(rewardDialog).not.toHaveAttribute(
            'data-reduced-motion',
            'true'
        )
        await expect(rewardDialog).not.toHaveClass(/reward-reduced-motion/)
        await expect
            .poll(() =>
                rewardDialog.evaluate(
                    el => el.getAnimations({ subtree: true }).length
                )
            )
            .toBeGreaterThan(0)
        await rewardDialog
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        await expect(rewardDialog).not.toBeVisible({ timeout: 5000 })
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        expect(
            await page.evaluate(() => localStorage.getItem('cetus_preferences'))
        ).toBeNull()
    })

    test('live system reduced-motion change keeps an open reward visible in both directions', async ({
        page,
    }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await page.route('**/api/scores', route =>
            route.fulfill({
                json: {
                    success: true,
                    newAchievements: [
                        {
                            id: 'tile_2048',
                            name: 'Tile Master',
                            description: 'Reach 2048',
                            icon: '🏆',
                            rarity: 'epic',
                        },
                    ],
                },
            })
        )
        await gotoReady(page)
        const sheet = sheetFor(page)
        await startRun(page)
        await page.locator('#pause-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await sheet
            .getByRole('button', { name: 'End Game', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        const rewardDialog = page.locator('dialog[data-cetus-reward-dialog]')
        await expect(rewardDialog).toBeVisible({ timeout: 15000 })
        await expect(rewardDialog).toHaveAttribute(
            'data-reduced-motion',
            'true'
        )
        const container = rewardDialog.locator('#achievement-award-container')
        await expect(container).toBeVisible()
        await expect(container).toHaveCSS('opacity', '1')
        await expect(
            rewardDialog.getByRole('button', { name: 'Continue', exact: true })
        ).toBeVisible()

        // System off while the reward is open: card must stay visible.
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await expect(rewardDialog).not.toHaveAttribute(
            'data-reduced-motion',
            'true'
        )
        await expect(rewardDialog).toBeVisible()
        await expect(container).toBeVisible()
        await expect(container).toHaveCSS('opacity', '1')
        await expect(
            rewardDialog.getByRole('button', { name: 'Continue', exact: true })
        ).toBeVisible()

        // System back on while still open: stays visible and static.
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await expect(rewardDialog).toHaveAttribute(
            'data-reduced-motion',
            'true'
        )
        await expect(container).toBeVisible()
        await expect(container).toHaveCSS('opacity', '1')
        await rewardDialog
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        await expect(rewardDialog).not.toBeVisible()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
    })

    test('settings apply next dive and selected preferences survive restart', async ({
        page,
    }) => {
        const errors: string[] = []
        page.on('pageerror', error => errors.push(error.message))
        await gotoReady(page)
        const sheet = sheetFor(page)
        await startRun(page)
        await page.locator('#pause-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await chooseUndos(sheet, 'Three')
        expect((await readState(page)).undosLeft).toBe(1)
        await sheet.getByRole('button', { name: /Sound/ }).click()
        await sheet.getByRole('button', { name: /Reduced motion/ }).click()
        await expect(
            sheet.getByRole('button', { name: /Sound/ })
        ).toHaveAttribute('aria-pressed', 'false')
        await expect(
            sheet.getByRole('button', { name: /Reduced motion/ })
        ).toHaveAttribute('aria-pressed', 'true')

        await sheet.getByRole('button', { name: 'How to play' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'help')
        await page.keyboard.press('Escape')
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await sheet.getByRole('button', { name: 'Restart' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        expect((await readState(page)).isActive).toBe(false)
        await startRun(page)
        expect((await readState(page)).undosLeft).toBe(3)
        await expect(page.locator('#undos-left')).toHaveText('3')

        await page.locator('#pause-btn').click()
        await expect(
            sheet.getByRole('button', { name: /Sound/ })
        ).toHaveAttribute('aria-pressed', 'false')
        await expect(
            sheet.getByRole('button', { name: /Reduced motion/ })
        ).toHaveAttribute('aria-pressed', 'true')
        await chooseUndos(sheet, 'None')
        await sheet.getByRole('button', { name: 'Restart' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await startRun(page)
        expect((await readState(page)).undosLeft).toBe(0)
        await expect(page.locator('#undo-btn')).not.toBeVisible()
        expect(errors).toEqual([])
    })

    test('results and replay remain available while saving the finished dive', async ({
        page,
    }, testInfo) => {
        let releaseSave!: () => void
        const pendingSave = new Promise<void>(
            resolve => (releaseSave = resolve)
        )
        await page.route('**/api/scores', async route => {
            await pendingSave
            await route.fulfill({
                json: { success: true, newAchievements: [] },
            })
        })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await startRun(page)
        await page.locator('#pause-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await chooseUndos(sheet, 'None')
        await sheet.getByRole('button', { name: 'Restart' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await startRun(page)
        await setBoard(page, finalMove)
        const submitted = page.waitForRequest(
            request =>
                request.url().endsWith('/api/scores') &&
                request.method() === 'POST'
        )
        const canvas = page.locator('#game-2048-container canvas')
        await canvas.focus()
        await canvas.press('ArrowLeft')
        await submitted
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect(sheet.locator('.std-sheet-title')).toBeFocused()
        await expect(page.locator('#final-score')).toHaveText('4')
        await expect(statValue(sheet, 'Moves made')).toHaveText('1')
        await page.screenshot({
            path: testInfo.outputPath('2048-results-pending-save.png'),
        })

        await sheet.getByRole('button', { name: 'Play again' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        const response = page.waitForResponse('**/api/scores')
        releaseSave()
        await (await response).finished()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(page.locator('#score-display')).toHaveText('0')
        expect((await readState(page)).isActive).toBe(false)
    })

    for (const { width, height } of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
    ]) {
        test(`standard shell fits the square board and dock and keeps key and pointer input after sheets at ${width}x${height}`, async ({
            page,
        }) => {
            // shortcut: canvas-heavy flow runs ~20-30s locally
            test.setTimeout(90_000)
            await page.setViewportSize({ width, height })
            await gotoReady(page)
            const sheet = sheetFor(page)
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await expect(page.locator('.std-trow .std-kicker')).toHaveText(
                'N°·14 · Mid-water'
            )
            await expect(page.locator('h1.std-title')).toHaveText('2048')
            await expect(page.locator('.std-hud .std-stat-label')).toHaveText([
                'Score',
                'Best',
                'Next tile',
            ])
            const startBox = await page.locator('#start-btn').boundingBox()
            expect(startBox).not.toBeNull()
            expect(startBox!.y).toBeGreaterThanOrEqual(0)
            expect(startBox!.y + startBox!.height).toBeLessThanOrEqual(height)
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth)
            ).toBeLessThanOrEqual(width)

            // Records and Help from Start return to Start without starting.
            await sheet
                .getByRole('button', { name: 'Records', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'records')
            await expect(page.locator('#empty-log')).toBeVisible()
            await expect(sheet).toContainText(
                'Sign in to track daily commissions and earn XP.'
            )
            await page.keyboard.press('Escape')
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await sheet
                .getByRole('button', { name: 'How to play', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'help')
            await page.keyboard.press('Escape')
            await expect(sheet).toHaveAttribute('data-sheet', 'start')

            await startRun(page)
            const host = page.locator('#game-2048-container')
            const canvas = host.locator('canvas')
            const hostBox = await host.boundingBox()
            const canvasBox = await canvas.boundingBox()
            const dockBox = await page.locator('.std-dock').boundingBox()
            expect(hostBox).not.toBeNull()
            expect(canvasBox).not.toBeNull()
            expect(dockBox).not.toBeNull()
            expect(
                Math.abs(hostBox!.width - hostBox!.height)
            ).toBeLessThanOrEqual(1)
            expect(
                Math.abs(canvasBox!.width - canvasBox!.height)
            ).toBeLessThanOrEqual(1)
            expect(hostBox!.y + hostBox!.height).toBeLessThanOrEqual(height)
            expect(dockBox!.y).toBeGreaterThanOrEqual(
                hostBox!.y + hostBox!.height
            )
            expect(dockBox!.y + dockBox!.height).toBeLessThanOrEqual(height)
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth)
            ).toBeLessThanOrEqual(width)
            await expect(page.locator('.std-dock-touch-only')).toHaveCount(0)
            await expect(page.locator('#undo-btn')).toBeVisible()
            await expect(page.locator('.game2048-ladder')).toBeVisible()
            if (width > 640) {
                const hintBox = await page.locator('.std-hint').boundingBox()
                expect(hintBox).not.toBeNull()
                expect(hintBox!.y).toBeGreaterThanOrEqual(
                    dockBox!.y + dockBox!.height
                )
                expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(height)
            } else {
                await expect(page.locator('.std-hint')).toBeHidden()
            }

            // Keyboard works after Start, Help and Pause.
            await setBoard(page, pair)
            await page.keyboard.press('ArrowLeft')
            await expect(page.locator('#score-display')).toHaveText('4')
            await page.getByRole('button', { name: 'How to play' }).click()
            await expect(sheet).toHaveAttribute('data-sheet', 'help')
            expect((await readState(page)).isPaused).toBe(true)
            await sheet.getByRole('button', { name: 'Got it' }).click()
            await expect(sheet).toBeHidden()
            await expect(host).toBeFocused()
            await page.keyboard.press('p')
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await sheet.getByRole('button', { name: 'Resume' }).click()
            await expect(sheet).toBeHidden()
            await expect(host).toBeFocused()

            // A real pointer swipe moves the board at the resized geometry.
            await setBoard(page, pair)
            const box = (await canvas.boundingBox())!
            await page.mouse.move(
                box.x + box.width * 0.8,
                box.y + box.height / 2
            )
            await page.mouse.down()
            await page.mouse.move(
                box.x + box.width * 0.2,
                box.y + box.height / 2,
                {
                    steps: 5,
                }
            )
            await page.mouse.up()
            await expect
                .poll(async () => (await readState(page)).moveCount)
                .toBe(2)
        })
    }
})

test.describe('2048 standard shell (phone 390×844 touch)', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    test('real touch swipe moves the board and Start / Help dismiss by tap', async ({
        page,
    }) => {
        await gotoReady(page)
        const sheet = sheetFor(page)
        await page.locator('#start-btn').tap()
        await expect(sheet).toBeHidden()
        await expect
            .poll(() => page.evaluate(() => document.activeElement?.id ?? null))
            .toBe('game-2048-container')
        await page.getByRole('button', { name: 'How to play' }).tap()
        await expect(sheet).toHaveAttribute('data-sheet', 'help')
        await page.getByRole('button', { name: 'Got it' }).tap()
        await expect(sheet).toBeHidden()

        await setBoard(page, pair)
        const box = await page
            .locator('#game-2048-container canvas')
            .boundingBox()
        expect(box).not.toBeNull()
        const y = box!.y + box!.height / 2
        const client = await page.context().newCDPSession(page)
        await client.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x: box!.x + box!.width * 0.8, y }],
        })
        await client.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: box!.x + box!.width * 0.2, y }],
        })
        await client.send('Input.dispatchTouchEvent', {
            type: 'touchEnd',
            touchPoints: [],
        })
        await expect(page.locator('#score-display')).toHaveText('4')
        expect((await readState(page)).moveCount).toBe(1)
        await client.detach()
    })
})

async function actSetBoardAndMove(page: Page, values: number[][], key: string) {
    await setBoard(page, values)
    const canvas = page.locator('#game-2048-container canvas')
    await canvas.focus()
    await canvas.press(key)
}
