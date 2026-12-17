import { expect, test, type Page } from '@playwright/test'
import type { Game2048InitResult } from '@/lib/games/2048/initFramework'
import type { Game2048State } from '@cetus/games/2048/frameworkTypes'
import type { TetrisInitResult } from '@/lib/games/tetris/initFramework'
import { signInTestUser } from '../helpers/test-auth'
import { GameShellPage, requireBox } from '../pages/GameShellPage'

/**
 * §3 review evidence for the four controller-owned boards (HPA-1291) on the
 * standard game shell. Focused on the field-plate-specific gates: site fonts,
 * single title row, Start before scrolling, HUD count, no D-pad/touch dock,
 * full board + controls fit, board aspect and a real input target after a
 * viewport resize, no private font requests, desktop keyboard vs phone touch,
 * signed-in single score + top-layer reward/focus return, and guest local
 * history. Pilot behavior remains covered by standard-game-shell.spec.ts.
 */

interface FieldPlateRoute {
    id: 'bejeweled' | 'tetris' | 'bubble' | '2048'
    gameId: string
    path: string
    title: string
    kicker: string
    boardId: string
    boardAspect: number
    canvasAspect: number
    canvasSelector: string
    hud: string[]
    requireDock: boolean
}

const ROUTES: FieldPlateRoute[] = [
    {
        id: 'bejeweled',
        gameId: 'bejeweled',
        path: '/bejeweled',
        title: 'Bejeweled',
        kicker: 'N°·01 · Shallow',
        boardId: 'bejeweled-container',
        boardAspect: 1,
        canvasAspect: 1,
        canvasSelector: '#bejeweled-container canvas',
        hud: ['Score', 'Time', 'Moves', 'Best chain'],
        requireDock: true,
    },
    {
        id: 'tetris',
        gameId: 'tetris',
        path: '/tetris',
        title: 'Tetris Challenge',
        kicker: 'N°·10 · Mid-water',
        boardId: 'tetris-board',
        boardAspect: 0.76,
        canvasAspect: 0.5,
        canvasSelector: '#tetris-container canvas',
        hud: ['Score', 'Lines', 'Level', 'Best'],
        requireDock: false,
    },
    {
        id: 'bubble',
        gameId: 'bubble_shooter',
        path: '/bubble-shooter',
        title: 'Bubble Shooter',
        kicker: 'N°·11 · Mid-water',
        boardId: 'game-container',
        boardAspect: 0.75,
        canvasAspect: 0.75,
        canvasSelector: '#game-container canvas',
        hud: ['Score', 'Released', 'Chain', 'Best'],
        requireDock: true,
    },
    {
        id: '2048',
        gameId: '2048',
        path: '/2048',
        title: '2048',
        kicker: 'N°·14 · Mid-water',
        boardId: 'game-2048-container',
        boardAspect: 1,
        canvasAspect: 1,
        canvasSelector: '#game-2048-container canvas',
        hud: ['Score', 'Best', 'Next tile'],
        requireDock: true,
    },
]

const BAR_HEIGHT = 56

const read2048State = (page: Page) =>
    page.evaluate(() =>
        (
            window as unknown as Window & {
                game2048: Game2048InitResult
            }
        ).game2048.getState()
    )

const set2048Board = (page: Page, values: number[][]) =>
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

const PAIR = [
    [2, 2, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
]

const readTetrisState = (page: Page) =>
    page.evaluate(() =>
        (
            window as unknown as Window & { tetrisGame: TetrisInitResult }
        ).tetrisGame.getState()
    )

const setTetrisTPiece = (page: Page) =>
    page.evaluate(() => {
        const game = (
            window as unknown as Window & { tetrisGame: TetrisInitResult }
        ).tetrisGame
        const piece = game.getState().currentPiece
        if (!piece) {
            throw new Error('Tetris current piece is missing')
        }
        Object.assign(piece, {
            type: 'T',
            shape: [
                [0, 1, 0],
                [1, 1, 1],
            ],
            color: 0x800080,
            x: 3,
            y: 0,
        })
    })

async function seedBubbleRandom(page: Page) {
    await page.evaluate(() => {
        // Deterministic seed 2 (mulberry32): the shot at relative canvas
        // (0.25, 0.05) resolves to 3 released orbs, chain 3, score 30.
        let a = 2
        Math.random = () => {
            a |= 0
            a = (a + 0x6d2b79f5) | 0
            let t = Math.imul(a ^ (a >>> 15), 1 | a)
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296
        }
    })
}

function trackPrivateFontRequests(page: Page): string[] {
    const requests: string[] = []
    page.on('request', request => {
        const url = request.url()
        if (
            url.includes('/fonts/field-plate/') ||
            /(?:newsreader|plex-mono|plex-sans)\.woff2/i.test(url)
        ) {
            requests.push(url)
        }
    })
    return requests
}

async function waitForLayout(page: Page) {
    await page.evaluate(
        () =>
            new Promise<void>(resolve => {
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve())
                )
            })
    )
}

async function expectSiteFontFacesLoaded(page: Page) {
    await page.evaluate(async () => {
        await document.fonts.ready
    })
    const report = await page.evaluate(() => {
        const normalizeFamily = (value: string) =>
            value.replace(/["']/g, '').split(',')[0].trim()
        const numericWeight = (value: string) =>
            value === 'normal' ? '400' : value === 'bold' ? '700' : value
        const sample = (selector: string) => {
            const element =
                selector === 'body'
                    ? document.body
                    : document.querySelector(selector)
            if (!element) {
                throw new Error(`font sample missing: ${selector}`)
            }
            const style = getComputedStyle(element)
            return {
                selector,
                family: normalizeFamily(style.fontFamily),
                weight: numericWeight(style.fontWeight),
                style: style.fontStyle,
            }
        }
        const samples = [
            sample('.std-title'),
            sample('body'),
            sample('.std-trow .std-kicker'),
            sample('.std-hud .std-stat-label'),
            sample('.std-hud .std-stat-value:not(.std-stat-big)'),
        ]
        const faces = [...document.fonts].map(face => ({
            family: normalizeFamily(face.family),
            weight: face.weight,
            style: face.style,
            status: face.status,
        }))
        const missing: string[] = []
        const checks: Record<string, boolean> = {}
        for (const role of samples) {
            const key = `${role.selector}:${role.family}:${role.weight}:${role.style}`
            const loaded = faces.some(
                face =>
                    face.family === role.family &&
                    face.weight === role.weight &&
                    face.style === role.style &&
                    face.status === 'loaded'
            )
            if (!loaded) {
                const candidates = faces
                    .filter(face => face.family === role.family)
                    .map(face => `${face.weight}/${face.style}:${face.status}`)
                missing.push(
                    `${key} (faces: ${candidates.join(', ') || 'none'})`
                )
            }
            checks[key] = document.fonts.check(
                `${role.style} ${role.weight} 16px "${role.family}"`
            )
        }
        const errors = faces
            .filter(face => face.status === 'error')
            .map(face => `${face.family} ${face.weight} ${face.style}`)
        return {
            status: document.fonts.status,
            samples,
            missing,
            checks,
            errors,
        }
    })
    expect(report.samples.map(sample => sample.family)).toEqual([
        'Fraunces',
        'Inter',
        'JetBrains Mono',
        'JetBrains Mono',
        'JetBrains Mono',
    ])
    expect(
        report.missing,
        'required font faces are present and loaded'
    ).toEqual([])
    expect(report.errors, 'no font faces failed to load').toEqual([])
    expect(report.status).toBe('loaded')
    expect(
        Object.values(report.checks).filter(ok => !ok),
        'document.fonts.check reports the required loaded faces'
    ).toEqual([])
}

async function expectShellReady(
    page: Page,
    shell: GameShellPage,
    route: FieldPlateRoute,
    options: { strictFonts?: boolean } = {}
) {
    if (options.strictFonts !== false) {
        await expectSiteFontFacesLoaded(page)
    }
    await expect(page.locator('.std-trow .std-kicker')).toHaveCount(1)
    await expect(page.locator('h1.std-title')).toHaveCount(1)
    await shell.expectShell({ kicker: route.kicker, title: route.title })
    await shell.expectSheet(route.title, { timeout: 30_000 })
    await shell.expectHudLabels(route.hud)
    await shell.expectNoTouchControls()
    await shell.expectNoHorizontalOverflow()
    await expect(shell.startButton).toBeEnabled({ timeout: 15_000 })
    await shell.expectFullyInView(shell.startButton, 'Start button')

    const canvas = page.locator(route.canvasSelector)
    await expect(canvas).toBeVisible({ timeout: 15_000 })
    const box = await canvas.boundingBox()
    requireBox(box, `${route.title} canvas is rendered`)
    expect(box.width).toBeGreaterThan(100)
    expect(box.height).toBeGreaterThan(100)

    const fonts = await shell.computedFonts()
    expect(fonts.title).toContain('Fraunces')
    expect(fonts.body).toContain('Inter')
    expect(fonts.hudValue).toContain('JetBrains Mono')
}

async function startRun(
    page: Page,
    shell: GameShellPage,
    route: FieldPlateRoute,
    touch = false
) {
    if (route.id === 'bubble') {
        await seedBubbleRandom(page)
    }
    await expect(shell.startButton).toBeEnabled({ timeout: 15_000 })
    await shell.expectFullyInView(shell.startButton, 'Start button')
    if (touch) {
        await shell.startButton.tap()
    } else {
        await shell.startButton.click()
    }
    await shell.expectNoSheet()
    await shell.expectBoardFocused()
}

async function expectPlayingLayout(
    page: Page,
    shell: GameShellPage,
    route: FieldPlateRoute
) {
    await waitForLayout(page)
    await shell.expectGeometry({
        barHeight: BAR_HEIGHT,
        requireDock: route.requireDock,
        boardAspect: route.boardAspect,
        hintLast: true,
    })
    await shell.expectNoHorizontalOverflow()
    await shell.expectFullyInView(shell.boardHost, `${route.title} board`)
    if (route.requireDock) {
        await shell.expectFullyInView(shell.dock, `${route.title} dock`)
    }
    if (await shell.hint.isVisible()) {
        await shell.expectFullyInView(shell.hint, `${route.title} hint`)
    }

    const hostBox = await shell.boardHost.boundingBox()
    const canvasBox = await page.locator(route.canvasSelector).boundingBox()
    requireBox(hostBox, `${route.title} board host`)
    requireBox(canvasBox, `${route.title} canvas`)
    expect(canvasBox.width / canvasBox.height).toBeCloseTo(
        route.canvasAspect,
        2
    )
    expect(canvasBox.x).toBeGreaterThanOrEqual(hostBox.x - 1)
    expect(canvasBox.y).toBeGreaterThanOrEqual(hostBox.y - 1)
    expect(canvasBox.x + canvasBox.width).toBeLessThanOrEqual(
        hostBox.x + hostBox.width + 1
    )
    expect(canvasBox.y + canvasBox.height).toBeLessThanOrEqual(
        hostBox.y + hostBox.height + 1
    )
}

async function touchDrag(
    page: Page,
    from: { x: number; y: number },
    to: { x: number; y: number }
) {
    const client = await page.context().newCDPSession(page)
    await client.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [from],
    })
    await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }],
    })
    await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [to],
    })
    await client.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
    })
    await client.detach()
}

async function bejeweledHintAndSwap(
    page: Page,
    mode: 'keyboard' | 'pointer' | 'touch'
) {
    if (mode === 'keyboard') {
        await page.keyboard.press('h')
        await expect(page.locator('#board-notice')).toContainText(
            /Swap row \d+, column \d+/
        )
        return
    }
    if (mode === 'touch') {
        await page.locator('#hint-btn').tap()
    } else {
        await page.locator('#hint-btn').click()
    }
    await expect(page.locator('#board-notice')).toContainText(
        /Swap row \d+, column \d+/
    )
    const coords = (
        (await page.locator('#board-notice').innerText()).match(/\d+/g) ?? []
    ).map(Number)
    expect(coords).toHaveLength(4)
    const [row, col, targetRow, targetCol] = coords
    const box = await page.locator('#bejeweled-container canvas').boundingBox()
    requireBox(box, 'Bejeweled canvas')
    const point = (r: number, c: number) => ({
        x: box.x + ((c - 0.5) * box.width) / 8,
        y: box.y + ((r - 0.5) * box.height) / 8,
    })
    const from = point(row, col)
    const to = point(targetRow, targetCol)
    if (mode === 'touch') {
        await touchDrag(page, from, to)
    } else {
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(to.x, to.y, { steps: 5 })
        await page.mouse.up()
    }
    await expect(page.locator('#moves')).toHaveText('1', { timeout: 10_000 })
    await expect
        .poll(async () => Number(await page.locator('#score').innerText()))
        .toBeGreaterThan(0)
    await expect(page.locator('#hint-btn')).toBeEnabled({ timeout: 10_000 })
}

async function bubbleSeededShot(
    page: Page,
    shell: GameShellPage,
    mode: 'pointer' | 'touch'
) {
    const box = await page.locator('#game-container canvas').boundingBox()
    requireBox(box, 'Bubble canvas')
    const x = box.x + box.width * 0.25
    const y = box.y + box.height * 0.05
    if (mode === 'touch') {
        await page.touchscreen.tap(x, y)
    } else {
        await page.mouse.click(x, y)
    }
    await expect(page.locator('#bubbles-popped')).toHaveText('3', {
        timeout: 10_000,
    })
    await expect(page.locator('#largest-combo')).toHaveText('×3')
    await expect(page.locator('#score')).toHaveText('30')
    await expect(
        shell.dock.getByRole('button', { name: 'End dive' })
    ).toBeVisible()
}

async function interactWithBoard(
    page: Page,
    shell: GameShellPage,
    route: FieldPlateRoute,
    mode: 'keyboard' | 'pointer' | 'touch'
) {
    switch (route.id) {
        case '2048': {
            await set2048Board(page, PAIR)
            const before = await read2048State(page)
            if (mode === 'keyboard') {
                await page.keyboard.press('ArrowLeft')
            } else {
                const box = await page
                    .locator(route.canvasSelector)
                    .boundingBox()
                requireBox(box, '2048 canvas')
                const y = box.y + box.height / 2
                if (mode === 'touch') {
                    await touchDrag(
                        page,
                        { x: box.x + box.width * 0.8, y },
                        { x: box.x + box.width * 0.2, y }
                    )
                } else {
                    await page.mouse.move(box.x + box.width * 0.8, y)
                    await page.mouse.down()
                    await page.mouse.move(box.x + box.width * 0.2, y, {
                        steps: 5,
                    })
                    await page.mouse.up()
                }
            }
            await expect
                .poll(async () => (await read2048State(page)).moveCount)
                .toBe(before.moveCount + 1)
            const after = await read2048State(page)
            expect(after.score).toBe(before.score + 4)
            break
        }
        case 'tetris': {
            await setTetrisTPiece(page)
            const canvas = page.locator(route.canvasSelector)
            const box = await canvas.boundingBox()
            requireBox(box, 'Tetris canvas')
            const x = box.x + box.width / 2
            const y = box.y + box.height / 2
            if (mode === 'keyboard') {
                await page.keyboard.press('ArrowLeft')
                const state = await readTetrisState(page)
                expect(state.currentPiece?.x).toBe(2)
            } else {
                if (mode === 'touch') {
                    await page.touchscreen.tap(x, y)
                } else {
                    await page.mouse.click(x, y)
                }
                const state = await readTetrisState(page)
                expect(state.currentPiece?.shape).toEqual([
                    [1, 0],
                    [1, 1],
                    [1, 0],
                ])
            }
            break
        }
        case 'bubble': {
            if (mode === 'keyboard') {
                await page.keyboard.press('p')
                await shell.expectSheet('Paused')
                await page.keyboard.press('Escape')
                await shell.expectNoSheet()
                await shell.expectBoardFocused()
            } else {
                await bubbleSeededShot(page, shell, mode)
            }
            break
        }
        case 'bejeweled': {
            await bejeweledHintAndSwap(page, mode)
            break
        }
    }
}

async function finishRun(
    page: Page,
    shell: GameShellPage,
    route: FieldPlateRoute
) {
    if (route.id === 'bubble') {
        await page.locator('#end-btn').click()
    } else {
        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        await shell.expectSheet('Paused')
        await shell.sheet
            .getByRole('button', { name: 'End Game', exact: true })
            .click()
    }
    await expect(shell.sheet).toHaveAttribute('data-sheet', 'results')
    await expect(shell.sheet).toBeVisible()
}

async function scoreNonZero(
    page: Page,
    shell: GameShellPage,
    route: FieldPlateRoute
) {
    switch (route.id) {
        case '2048':
            await set2048Board(page, PAIR)
            await page.locator(route.canvasSelector).focus()
            await page.keyboard.press('ArrowLeft')
            await expect
                .poll(async () => (await read2048State(page)).score)
                .toBeGreaterThan(0)
            break
        case 'tetris':
            await page.evaluate(() => {
                const handle = (
                    window as unknown as Window & {
                        tetrisGame: TetrisInitResult
                    }
                ).tetrisGame
                handle.game.addScore(120)
            })
            break
        case 'bubble':
            await bubbleSeededShot(page, shell, 'pointer')
            break
        case 'bejeweled':
            await bejeweledHintAndSwap(page, 'pointer')
            break
    }
}

test.describe('Field-plate standard shell — browser proof (desktop 1280x800)', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    for (const route of ROUTES) {
        test(`${route.title}: desktop keyboard, fit and resized pointer target`, async ({
            page,
        }) => {
            // shortcut: canvas-heavy flow runs ~20-30s locally
            test.setTimeout(90_000)
            const privateFonts = trackPrivateFontRequests(page)
            const shell = new GameShellPage(page, {
                path: route.path,
                boardId: route.boardId,
            })
            await shell.goto()
            await expectShellReady(page, shell, route)
            await startRun(page, shell, route)
            await expectPlayingLayout(page, shell, route)
            await interactWithBoard(page, shell, route, 'keyboard')

            await page.setViewportSize({ width: 390, height: 844 })
            await expectPlayingLayout(page, shell, route)
            await interactWithBoard(page, shell, route, 'pointer')
            expect(privateFonts).toEqual([])
        })
    }
})

test.describe('Field-plate standard shell — browser proof (phone 390x844 touch)', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    for (const route of ROUTES) {
        test(`${route.title}: phone touch, fit and resized keyboard`, async ({
            page,
        }) => {
            // shortcut: canvas-heavy flow runs ~20-30s locally
            test.setTimeout(90_000)
            const privateFonts = trackPrivateFontRequests(page)
            const shell = new GameShellPage(page, {
                path: route.path,
                boardId: route.boardId,
            })
            await shell.goto()
            await expectShellReady(page, shell, route)
            await expect(page.locator('.std-hint')).toBeHidden()
            await startRun(page, shell, route, true)
            await expectPlayingLayout(page, shell, route)
            await interactWithBoard(page, shell, route, 'touch')

            await page.setViewportSize({ width: 1280, height: 800 })
            await expectPlayingLayout(page, shell, route)
            await interactWithBoard(page, shell, route, 'keyboard')
            expect(privateFonts).toEqual([])
        })
    }
})

test.describe('Field-plate standard shell — signed-in score, reward and focus', () => {
    test.use({ viewport: { width: 1280, height: 800 } })
    test.beforeEach(async ({ page }) => {
        await page.route(/fonts\.(?:googleapis|gstatic)\.com/, route =>
            route.abort()
        )
    })

    for (const route of ROUTES) {
        test(`${route.title}: one signed-in score, top-layer reward, focus returns to Results`, async ({
            page,
        }) => {
            // shortcut: real save + reward flow runs ~15-25s locally
            test.setTimeout(90_000)
            await signInTestUser(page)
            const posts: Array<{ gameId: string; score: number }> = []
            page.on('request', request => {
                if (
                    request.method() === 'POST' &&
                    new URL(request.url()).pathname === '/api/scores'
                ) {
                    posts.push(request.postDataJSON())
                }
            })
            const shell = new GameShellPage(page, {
                path: route.path,
                boardId: route.boardId,
            })
            await shell.goto()
            await expectShellReady(page, shell, route, { strictFonts: false })
            await startRun(page, shell, route)
            await scoreNonZero(page, shell, route)

            const submitted = page.waitForResponse(
                response =>
                    new URL(response.url()).pathname === '/api/scores' &&
                    response.request().method() === 'POST',
                { timeout: 15_000 }
            )
            await finishRun(page, shell, route)
            const response = await submitted
            expect(response.status()).toBe(200)
            const body = (await response.json()) as { success: boolean }
            expect(body.success).toBe(true)

            const finalScore = Number(
                (await page.locator('#final-score').innerText()).replace(
                    /,/g,
                    ''
                )
            )
            expect(finalScore).toBeGreaterThan(0)
            expect(posts).toHaveLength(1)
            expect(posts[0]).toMatchObject({
                gameId: route.gameId,
                score: finalScore,
            })
            const best = await page.evaluate(async gameId => {
                const response = await fetch(
                    `/api/scores/best?gameId=${encodeURIComponent(gameId)}`
                )
                return (await response.json()) as { bestScore: number | null }
            }, route.gameId)
            expect(best.bestScore).toBe(finalScore)

            const reward = shell.rewardDialog()
            await expect(reward).toBeVisible({ timeout: 15_000 })
            await shell.expectRewardTopLayer()
            await shell.expectSheet('Run complete')
            await shell.dismissAllRewards()
            await expect(reward).not.toBeVisible()
            await shell.expectSheet('Run complete')
            await shell.expectHeadingFocused()
            await expect(shell.sheet).toHaveAttribute('data-sheet', 'results')
        })
    }
})

test.describe('Field-plate standard shell — guest local history', () => {
    test.use({ viewport: { width: 1280, height: 800 } })
    test.beforeEach(async ({ page }) => {
        await page.route(/fonts\.(?:googleapis|gstatic)\.com/, route =>
            route.abort()
        )
    })

    for (const route of ROUTES) {
        test(`${route.title}: guest finish records one visit and keeps it across Play again`, async ({
            page,
        }) => {
            const shell = new GameShellPage(page, {
                path: route.path,
                boardId: route.boardId,
            })
            await shell.goto()
            await expectShellReady(page, shell, route, { strictFonts: false })
            await startRun(page, shell, route)
            await finishRun(page, shell, route)

            await shell.openRecordsFromSheet()
            await expect(shell.sheet).toHaveAttribute('data-sheet', 'records')
            await expect(page.locator('#empty-log')).toHaveCount(0)
            await expect(page.locator('#recent-dives li')).toHaveCount(1)
            await page.keyboard.press('Escape')
            await expect(shell.sheet).toHaveAttribute('data-sheet', 'results')

            await shell.playAgain()
            await shell.openRecordsFromSheet()
            await expect(page.locator('#recent-dives li')).toHaveCount(1)
        })
    }
})
