import { test, expect, type Locator, type Page } from '@playwright/test'
import type { TetrisInitResult } from '@/lib/games/tetris/initFramework'

const readState = (page: Page) =>
    page.evaluate(() =>
        (
            window as unknown as Window & { tetrisGame: TetrisInitResult }
        ).tetrisGame.getState()
    )

const sheetFor = (page: Page) => page.locator('dialog[data-game-sheet]')

const statValue = (sheet: Locator, label: string) =>
    sheet.locator('.std-rows > div').filter({ hasText: label }).locator('dd')

async function gotoReady(page: Page) {
    await page.goto('/tetris')
    await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 15000 })
}

test.describe('Tetris Challenge', () => {
    test('keyboard play, hold, results, and replay use the live game', async ({
        page,
    }, testInfo) => {
        await page.setViewportSize({ width: 1280, height: 900 })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await expect(page).toHaveTitle('Tetris Challenge — Cetus')
        await expect(sheet).toBeVisible()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(sheet.locator('.std-sheet-title')).toHaveText(
            'Tetris Challenge'
        )
        await expect(sheet.locator('.std-sheet-title')).toBeFocused()
        await page.screenshot({ path: testInfo.outputPath('tetris-intro.png') })

        await sheet
            .getByRole('button', { name: 'How to play', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'help')
        await expect(
            sheet.getByRole('button', { name: 'Got it' })
        ).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(sheet.locator('.std-sheet-title')).toBeFocused()

        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect
            .poll(() => page.evaluate(() => document.activeElement?.id ?? null))
            .toBe('tetris-board')
        const canvas = page.locator('#tetris-container canvas')
        const initial = await readState(page)
        expect(initial.queue).toHaveLength(3)
        expect(initial.stats.pieces).toBe(0)
        await page.keyboard.press('ArrowLeft')
        expect((await readState(page)).currentPiece?.x).toBe(
            (initial.currentPiece?.x ?? 0) - 1
        )
        await page.keyboard.press('c')
        const held = await readState(page)
        expect(held.heldPiece?.type).toBe(initial.currentPiece?.type)
        expect(held.currentPiece?.type).toBe(initial.queue[0].type)
        await expect(page.locator('#hold-btn')).toBeDisabled()
        await expect(page.locator('#hold-state')).toHaveText('Used')
        await page.keyboard.press('c')
        expect((await readState(page)).queue).toEqual(held.queue)
        await page.keyboard.press('Space')
        await expect
            .poll(async () => (await readState(page)).stats.pieces)
            .toBe(1)
        await expect(page.locator('#hold-btn')).toBeEnabled()
        await expect(page.locator('#hold-state')).toHaveText('Ready')
        await page.locator('#hold-btn').click()
        expect((await readState(page)).currentPiece?.type).toBe(
            initial.currentPiece?.type
        )
        await expect(canvas).toBeFocused()
        await page.screenshot({ path: testInfo.outputPath('tetris-board.png') })

        // Help from play auto-pauses and closes back to the focused board.
        await page.getByRole('button', { name: 'How to play' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'help')
        expect((await readState(page)).isPaused).toBe(true)
        await page.getByRole('button', { name: 'Got it' }).click()
        await expect(sheet).toBeHidden()
        expect((await readState(page)).isPaused).toBe(false)
        await expect
            .poll(() => page.evaluate(() => document.activeElement?.id ?? null))
            .toBe('tetris-board')

        await page.locator('#pause-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await sheet
            .getByRole('button', { name: 'End Game', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect(sheet).toBeVisible()
        await expect(statValue(sheet, 'Lines cleared')).toHaveText('0')
        await expect(statValue(sheet, 'Level reached')).toHaveText('1')
        await expect(statValue(sheet, 'Longest clear streak')).toHaveText('×0')
        await expect(
            sheet.getByRole('button', { name: 'Play again' })
        ).toBeVisible()
        await page.screenshot({
            path: testInfo.outputPath('tetris-results.png'),
        })

        await page.getByRole('button', { name: 'Play again' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(page.locator('#start-btn')).toBeEnabled()
        expect((await readState(page)).heldPiece).toBeNull()
        expect((await readState(page)).stats.pieces).toBe(0)
        expect((await readState(page)).isActive).toBe(false)
        await expect(page.locator('#score')).toHaveText('0')
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toHaveCount(0)
    })

    test('starting level applies before play, settings apply, and restart uses it', async ({
        page,
    }) => {
        const errors: string[] = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => {
            // Headless Chromium reports driver readback stalls during screenshots.
            if (
                /GL Driver Message.*GPU stall due to ReadPixels/.test(
                    message.text()
                )
            ) {
                return
            }
            if (message.type() === 'warning' || message.type() === 'error') {
                errors.push(message.text())
            }
        })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await expect(
            sheet.getByRole('radio', { name: '1', exact: true })
        ).toBeChecked()
        await sheet.locator('.std-seg-item').filter({ hasText: /^5$/ }).click()
        await expect(
            sheet.getByRole('radio', { name: '5', exact: true })
        ).toBeChecked()
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#level')).toHaveText('5')
        expect((await readState(page)).level).toBe(5)
        expect((await readState(page)).dropInterval).toBe(800)

        // P opens Pause; settings apply and persist.
        await page.keyboard.press('p')
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await expect(page.locator('#level')).toHaveText('5')
        await sheet.getByRole('button', { name: /Form letters/ }).click()
        await sheet.getByRole('button', { name: /Landing outline/ }).click()
        await sheet.getByRole('button', { name: /Sound/ }).click()
        await sheet.getByRole('button', { name: /Reduced motion/ }).click()
        await expect(
            sheet.getByRole('button', { name: /Form letters/ })
        ).toHaveAttribute('aria-pressed', 'true')
        await expect(
            sheet.getByRole('button', { name: /Landing outline/ })
        ).toHaveAttribute('aria-pressed', 'false')
        await expect(
            sheet.getByRole('button', { name: /Sound/ })
        ).toHaveAttribute('aria-pressed', 'false')
        await expect(
            sheet.getByRole('button', { name: /Reduced motion/ })
        ).toHaveAttribute('aria-pressed', 'true')

        await sheet.locator('.std-sheet-title').focus()
        await page.keyboard.press('p')
        await expect(sheet).toBeHidden()
        await expect
            .poll(() => page.evaluate(() => document.activeElement?.id ?? null))
            .toBe('tetris-board')
        expect((await readState(page)).isPaused).toBe(false)

        // P toggles back into Pause, then Restart returns to Start without autoplay.
        await page.keyboard.press('p')
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await sheet
            .getByRole('button', { name: 'Restart', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(sheet).toBeVisible()
        await expect(
            sheet.getByRole('radio', { name: '5', exact: true })
        ).toBeChecked()
        await expect(page.locator('#level')).toHaveText('5')
        expect((await readState(page)).isActive).toBe(false)
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toHaveCount(0)

        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#level')).toHaveText('5')
        expect((await readState(page)).level).toBe(5)
        expect((await readState(page)).dropInterval).toBe(800)
        await page.locator('#tetris-container canvas').focus()
        await page.keyboard.press('Space')
        await expect
            .poll(async () => (await readState(page)).stats.pieces)
            .toBe(1)
        expect(errors).toEqual([])
    })

    for (const reducedMotion of [false, true]) {
        test(`a four-row clear updates feedback, longest streak, and results (reduced motion: ${reducedMotion})`, async ({
            page,
        }, testInfo) => {
            if (reducedMotion) {
                await page.emulateMedia({ reducedMotion: 'reduce' })
            }
            await gotoReady(page)
            const sheet = sheetFor(page)
            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            // Arrange a vertical I over a four-row well, then use the real drop input.
            await page.evaluate(() => {
                const game = (
                    window as unknown as Window & {
                        tetrisGame: TetrisInitResult
                    }
                ).tetrisGame.game
                const state = game.getState()
                for (let row = 16; row < 20; row++) {
                    state.board[row] = Array.from({ length: 10 }, (_, col) =>
                        col === 9 ? null : 0x00ffff
                    )
                }
                Object.assign(state.currentPiece!, {
                    type: 'I',
                    shape: [[1], [1], [1], [1]],
                    x: 9,
                    y: 0,
                    color: 0x00ffff,
                })
            })
            const canvas = page.locator('#tetris-container canvas')
            await canvas.focus()
            await canvas.press('Space')
            await expect(page.locator('#lines')).toHaveText('4')
            const feedback = page.locator('#line-feedback')
            await expect(feedback).toHaveText('Tetris +1200')
            await expect(page.locator('#clear-flash .flash')).toHaveCount(
                reducedMotion ? 0 : 4
            )
            if (reducedMotion) {
                await expect(feedback).toHaveCSS('opacity', '1')
                expect(
                    await feedback.evaluate(
                        el =>
                            new DOMMatrixReadOnly(
                                getComputedStyle(el).transform
                            ).m42
                    )
                ).toBe(0)
                await page.screenshot({
                    path: testInfo.outputPath('tetris-reduced-motion.png'),
                })
            }
            await expect(feedback).toHaveCSS('opacity', '0')
            const afterClear = await readState(page)
            expect(afterClear.stats.consecutiveLineClears).toBe(1)
            expect(afterClear.stats.maxConsecutiveLineClears).toBe(1)

            // A blank placement resets the current streak, preserving the best one.
            await canvas.press('Space')
            await expect
                .poll(async () => (await readState(page)).stats.pieces)
                .toBe(2)
            const afterBlank = await readState(page)
            expect(afterBlank.stats.consecutiveLineClears).toBe(0)
            expect(afterBlank.stats.maxConsecutiveLineClears).toBe(1)
            await page.locator('#pause-btn').click()
            await sheet
                .getByRole('button', { name: 'End Game', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'results')
            await expect(statValue(sheet, 'Lines cleared')).toHaveText('4')
            await expect(statValue(sheet, 'Level reached')).toHaveText('1')
            await expect(statValue(sheet, 'Longest clear streak')).toHaveText(
                '×1'
            )
        })
    }

    test('sideways drift and short drags do not drop or rotate a form', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        // A T makes unintended rotation observable, unlike a square form.
        const shape = [
            [0, 1, 0],
            [1, 1, 1],
        ]
        await page.evaluate(shape => {
            const game = (
                window as unknown as Window & { tetrisGame: TetrisInitResult }
            ).tetrisGame
            Object.assign(game.getState().currentPiece!, {
                type: 'T',
                shape,
                color: 0x800080,
                x: 3,
                y: 0,
            })
        }, shape)
        const canvas = page.locator('#tetris-container canvas')
        await canvas.scrollIntoViewIfNeeded()
        const box = await canvas.boundingBox()
        if (!box) {
            throw new Error('Tetris canvas is missing')
        }
        const x = box.x + box.width / 2,
            y = box.y + box.height / 2

        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 80, y + 40, { steps: 8 })
        await page.mouse.up()
        const diagonal = await readState(page)
        expect(diagonal.stats.pieces).toBe(0)
        expect(diagonal.currentPiece?.x).toBe(
            3 + Math.round(80 / (box.width / 10))
        )
        expect(diagonal.currentPiece?.shape).toEqual(shape)

        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x - 20, y, { steps: 4 })
        await page.mouse.up()
        const short = await readState(page)
        expect(short.currentPiece?.x).toBe(diagonal.currentPiece!.x - 1)
        expect(short.currentPiece?.shape).toEqual(shape)
        expect(short.stats.pieces).toBe(0)

        // A drag returning to its origin is still not a tap.
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 20, y)
        await page.mouse.move(x, y)
        await page.mouse.up()
        expect((await readState(page)).currentPiece?.shape).toEqual(shape)
        expect((await readState(page)).currentPiece?.x).toBe(
            short.currentPiece!.x
        )

        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 5, y + 3)
        await page.mouse.up()
        expect((await readState(page)).currentPiece?.shape).toEqual([
            [1, 0],
            [1, 1],
            [1, 0],
        ])

        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 20, y + 80, { steps: 8 })
        await page.mouse.up()
        const dropped = await readState(page)
        expect(dropped.stats.pieces).toBe(1)
        const occupiedColumns = dropped.board.flatMap(row =>
            row.flatMap((cell, col) => (cell === null ? [] : [col]))
        )
        expect(Math.min(...occupiedColumns)).toBe(short.currentPiece!.x)
    })

    for (const { width, height } of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
    ]) {
        test(`standard shell fits the full well-plus-trays board and keeps key and pointer input after sheets at ${width}x${height}`, async ({
            page,
        }) => {
            // shortcut: canvas-heavy flow runs ~20-30s locally
            test.setTimeout(90_000)
            await page.setViewportSize({ width, height })
            await gotoReady(page)
            const sheet = sheetFor(page)
            await expect(sheet).toBeVisible()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            const startBox = await page.locator('#start-btn').boundingBox()
            expect(startBox).not.toBeNull()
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
            await expect(sheet).toContainText('Clear four rows')
            await page.keyboard.press('Escape')
            await expect(sheet).toHaveAttribute('data-sheet', 'start')

            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            await expect
                .poll(() =>
                    page.evaluate(() => document.activeElement?.id ?? null)
                )
                .toBe('tetris-board')

            // Full well + side trays as one bounding rectangle, side by side,
            // inside the viewport with no sideways scroll.
            const hostBox = await page.locator('#tetris-board').boundingBox()
            const frameBox = await page.locator('.plate-frame').boundingBox()
            const wellBox = await page
                .locator('#tetris-container')
                .boundingBox()
            const traysBox = await page.locator('.piece-trays').boundingBox()
            expect(hostBox).not.toBeNull()
            expect(frameBox).not.toBeNull()
            expect(wellBox).not.toBeNull()
            expect(traysBox).not.toBeNull()
            expect(hostBox!.width / hostBox!.height).toBeCloseTo(0.76, 2)
            expect(wellBox!.width / wellBox!.height).toBeCloseTo(0.5, 2)
            expect(frameBox!.x).toBeGreaterThanOrEqual(hostBox!.x - 1)
            expect(traysBox!.x).toBeGreaterThanOrEqual(
                frameBox!.x + frameBox!.width - 1
            )
            expect(traysBox!.x + traysBox!.width).toBeLessThanOrEqual(
                hostBox!.x + hostBox!.width + 1
            )
            expect(wellBox!.y).toBeGreaterThanOrEqual(hostBox!.y - 1)
            expect(wellBox!.y + wellBox!.height).toBeLessThanOrEqual(
                hostBox!.y + hostBox!.height + 1
            )
            expect(traysBox!.y).toBeGreaterThanOrEqual(hostBox!.y - 1)
            expect(traysBox!.y + traysBox!.height).toBeLessThanOrEqual(
                hostBox!.y + hostBox!.height + 1
            )
            expect(hostBox!.y + hostBox!.height).toBeLessThanOrEqual(height)
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth)
            ).toBeLessThanOrEqual(width)
            await expect(page.locator('.piece-trays')).toBeVisible()
            await expect(page.locator('#hold-btn')).toBeVisible()
            await expect(page.locator('.std-dock-touch-only')).toHaveCount(0)
            if (width > 640) {
                const hintBox = await page.locator('.std-hint').boundingBox()
                expect(hintBox).not.toBeNull()
                expect(hintBox!.y).toBeGreaterThanOrEqual(
                    hostBox!.y + hostBox!.height
                )
                expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(height)
            } else {
                await expect(page.locator('.std-hint')).toBeHidden()
            }

            // Keyboard input works with the board focused after Start closed
            // the sheet, after Help dismisses, and after Pause resumes.
            const beforeKey = await readState(page)
            await page.keyboard.press('ArrowLeft')
            expect((await readState(page)).currentPiece?.x).toBe(
                (beforeKey.currentPiece?.x ?? 0) - 1
            )
            await page.getByRole('button', { name: 'How to play' }).click()
            await expect(sheet).toHaveAttribute('data-sheet', 'help')
            expect((await readState(page)).isPaused).toBe(true)
            await page.getByRole('button', { name: 'Got it' }).click()
            await expect(sheet).toBeHidden()
            await expect(page.locator('#tetris-board')).toBeFocused()
            expect((await readState(page)).isPaused).toBe(false)
            await page.keyboard.press('p')
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await sheet
                .getByRole('button', { name: 'Resume', exact: true })
                .click()
            await expect(sheet).toBeHidden()
            await expect(page.locator('#tetris-board')).toBeFocused()
            expect((await readState(page)).isPaused).toBe(false)

            // Pointer/touch gestures still map the resized board: drag moves
            // columns and a stationary tap rotates.
            const shape = [
                [0, 1, 0],
                [1, 1, 1],
            ]
            await page.evaluate(shape => {
                const game = (
                    window as unknown as Window & {
                        tetrisGame: TetrisInitResult
                    }
                ).tetrisGame
                Object.assign(game.getState().currentPiece!, {
                    type: 'T',
                    shape,
                    color: 0x800080,
                    x: 3,
                    y: 0,
                })
            }, shape)
            const canvas = page.locator('#tetris-container canvas')
            const canvasBox = await canvas.boundingBox()
            expect(canvasBox).not.toBeNull()
            const x = canvasBox!.x + canvasBox!.width / 2
            const y = canvasBox!.y + canvasBox!.height / 2
            await page.mouse.move(x, y)
            await page.mouse.down()
            await page.mouse.move(x + canvasBox!.width * 0.22, y, {
                steps: 4,
            })
            await page.mouse.up()
            const dragged = await readState(page)
            expect(dragged.currentPiece?.x).toBe(5)
            expect(dragged.currentPiece?.shape).toEqual(shape)
            await page.mouse.click(x, y)
            expect((await readState(page)).currentPiece?.shape).toEqual([
                [1, 0],
                [1, 1],
                [1, 0],
            ])
        })
    }

    test('landscape keeps the Hold status inside the Hold button before and after holding', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 844, height: 390 })
        await gotoReady(page)
        const sheet = sheetFor(page)
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()

        const expectHoldStateInsideButton = async () => {
            const boxes = await page.evaluate(() => {
                const button = document
                    .querySelector('#hold-btn')
                    ?.getBoundingClientRect()
                const state = document
                    .querySelector('#hold-state')
                    ?.getBoundingClientRect()
                if (!button || !state) {
                    throw new Error('Hold button or status is missing')
                }
                return {
                    button: {
                        left: button.left,
                        right: button.right,
                        top: button.top,
                        bottom: button.bottom,
                    },
                    state: {
                        left: state.left,
                        right: state.right,
                        top: state.top,
                        bottom: state.bottom,
                    },
                }
            })
            expect(boxes.state.left).toBeGreaterThanOrEqual(
                boxes.button.left - 1
            )
            expect(boxes.state.right).toBeLessThanOrEqual(
                boxes.button.right + 1
            )
            expect(boxes.state.top).toBeGreaterThanOrEqual(boxes.button.top - 1)
            expect(boxes.state.bottom).toBeLessThanOrEqual(
                boxes.button.bottom + 1
            )
        }

        await expectHoldStateInsideButton()
        await page.keyboard.press('c')
        await expect(page.locator('#hold-state')).toHaveText('Used')
        await expectHoldStateInsideButton()
    })

    for (const width of [320, 390]) {
        test(`mobile ${width}px keeps square cells and supports swipe, hold, and empty results`, async ({
            page,
        }, testInfo) => {
            await page.setViewportSize({ width, height: 844 })
            await gotoReady(page)
            const sheet = sheetFor(page)
            const startBox = await page.locator('#start-btn').boundingBox()
            expect(startBox).not.toBeNull()
            expect(startBox!.y + startBox!.height).toBeLessThanOrEqual(844)
            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            const canvas = page.locator('#tetris-container canvas')
            const box = await canvas.boundingBox()
            expect(box).not.toBeNull()
            expect((box?.height ?? 0) / (box?.width ?? 1)).toBeCloseTo(2, 2)
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth)
            ).toBe(width)

            // Well and side column stay side by side on the phone.
            const wellBox = await page
                .locator('#tetris-container')
                .boundingBox()
            const traysBox = await page.locator('.piece-trays').boundingBox()
            expect(wellBox).not.toBeNull()
            expect(traysBox).not.toBeNull()
            expect(traysBox!.x).toBeGreaterThanOrEqual(
                wellBox!.x + wellBox!.width - 1
            )
            expect(traysBox!.x + traysBox!.width).toBeLessThanOrEqual(width)
            await expect(page.locator('#next-canvas')).toBeVisible()
            await expect(page.locator('#hold-btn')).toBeVisible()

            await page.locator('#pause-btn').click()
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await sheet
                .getByRole('button', { name: 'End Game', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'results')
            await expect(statValue(sheet, 'Lines cleared')).toHaveText('0')
            await expect(statValue(sheet, 'Level reached')).toHaveText('1')
            await expect(statValue(sheet, 'Longest clear streak')).toHaveText(
                '×0'
            )
            await page.getByRole('button', { name: 'Play again' }).click()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            await canvas.scrollIntoViewIfNeeded()
            const visibleBox = await canvas.boundingBox()
            const x = visibleBox!.x + visibleBox!.width / 2
            const y = visibleBox!.y + visibleBox!.height / 2
            const beforeSwipe = await readState(page)
            await page.mouse.move(x, y)
            await page.mouse.down()
            await page.mouse.move(x + visibleBox!.width * 0.22, y, {
                steps: 4,
            })
            await page.mouse.up()
            expect((await readState(page)).currentPiece?.x).toBe(
                (beforeSwipe.currentPiece?.x ?? 0) + 2
            )
            const shape = (await readState(page)).currentPiece!.shape
            await page.mouse.click(x, y)
            expect((await readState(page)).currentPiece?.shape).toEqual(
                shape[0].map((_, col) => shape.map(row => row[col]).reverse())
            )
            await page.mouse.move(x, y)
            await page.mouse.down()
            await page.mouse.move(x, y + 80, { steps: 4 })
            await page.mouse.up()
            await expect
                .poll(async () => (await readState(page)).stats.pieces)
                .toBe(1)
            await page.locator('#hold-btn').click()
            await expect(page.locator('#hold-btn')).toBeDisabled()
            await page.screenshot({
                path: testInfo.outputPath(`tetris-mobile-${width}.png`),
                fullPage: true,
            })
        })
    }
})

test.describe('Tetris Challenge (phone 390×844 touch)', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    test('real touch tap, swipe and cancellation work after dismissing sheets', async ({
        page,
    }) => {
        await gotoReady(page)
        const sheet = sheetFor(page)
        await expect(sheet).toBeVisible()

        // Dismiss Start with a real touch tap, then open and dismiss Help
        // with touch before interacting with the board.
        await page.locator('#start-btn').tap()
        await expect(sheet).toBeHidden()
        await page.getByRole('button', { name: 'How to play' }).tap()
        await expect(sheet).toHaveAttribute('data-sheet', 'help')
        await page.getByRole('button', { name: 'Got it' }).tap()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#tetris-board')).toBeFocused()

        const shape = [
            [0, 1, 0],
            [1, 1, 1],
        ]
        await page.evaluate(shape => {
            const game = (
                window as unknown as Window & { tetrisGame: TetrisInitResult }
            ).tetrisGame
            Object.assign(game.getState().currentPiece!, {
                type: 'T',
                shape,
                color: 0x800080,
                x: 3,
                y: 0,
            })
        }, shape)
        const canvas = page.locator('#tetris-container canvas')
        const box = await canvas.boundingBox()
        expect(box).not.toBeNull()
        const x = box!.x + box!.width / 2
        const y = box!.y + box!.height / 2

        // Real touch tap delivers pointerdown/pointerup through the canvas
        // touch-action:none surface and rotates the form.
        await page.touchscreen.tap(x, y)
        expect((await readState(page)).currentPiece?.shape).toEqual([
            [1, 0],
            [1, 1],
            [1, 0],
        ])

        // Genuine touch swipe via CDP: pointer events are delivered with
        // pointer capture; the horizontal drag moves columns without
        // rotating or dropping.
        const client = await page.context().newCDPSession(page)
        const touchEvent = (
            type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
            point?: { x: number; y: number }
        ) =>
            client.send('Input.dispatchTouchEvent', {
                type,
                touchPoints: point ? [point] : [],
            })
        await touchEvent('touchStart', { x, y })
        await touchEvent('touchMove', { x: x + 40, y })
        await touchEvent('touchMove', { x: x + box!.width * 0.22, y })
        await touchEvent('touchEnd')
        const dragged = await readState(page)
        expect(dragged.currentPiece?.x).toBe(5)
        expect(dragged.currentPiece?.shape).toEqual([
            [1, 0],
            [1, 1],
            [1, 0],
        ])
        expect(dragged.stats.pieces).toBe(0)

        // Cancelling a downward touch gesture clears the tracked gesture:
        // no hard drop or rotation happens, and a fresh touch works next.
        await touchEvent('touchStart', { x, y })
        await touchEvent('touchMove', { x, y: y + 90 })
        await touchEvent('touchCancel')
        const cancelled = await readState(page)
        expect(cancelled.stats.pieces).toBe(0)
        expect(cancelled.currentPiece?.x).toBe(5)
        expect(cancelled.currentPiece?.shape).toEqual([
            [1, 0],
            [1, 1],
            [1, 0],
        ])

        await touchEvent('touchStart', { x, y })
        await touchEvent('touchMove', { x, y: y + 90 })
        await touchEvent('touchEnd')
        await expect
            .poll(async () => (await readState(page)).stats.pieces)
            .toBe(1)
    })
})
