import { test, expect, type Locator, type Page } from '@playwright/test'
import { signInTestUser } from '../helpers/test-auth'
import { ASTEROID_DRIFT_RULES } from '@cetus/games/asteroid-drift/types'
import { selectGreedyChromaticTideColor } from '@cetus/games/chromatic-tide/test-fixtures'
import {
    CHROMATIC_TIDE_PALETTE,
    type ChromaticTideState,
} from '@cetus/games/chromatic-tide/types'
import { ICE_SLIDE_DAILY_2026_08_12_DIRECTIONS } from '@cetus/games/ice-slide/test-fixtures'
import {
    ICE_SLIDE_EXPEDITION_RISK_MULTIPLIER_BPS,
    createIceSlideExpeditionRunDefinition,
} from '@cetus/games/ice-slide/expedition'
import { parseGrid, slide } from '@cetus/games/ice-slide/physics'
import { SIGNAL_SWITCH_RULES } from '@cetus/games/signal-switch/types'
import { SIGNAL_SWITCH_BASE_PASS_POINTS } from '@cetus/games/signal-switch/scoring'
import type {
    Direction,
    GridPosition,
    IceSlideGameData,
    IceSlideRunDefinition,
    IceSlideState,
} from '@cetus/games/ice-slide/types'

/**
 * Two pinned 4-word seeds for deterministic Expedition crypto. The page
 * builds a 32-hex-char seed from the four words it draws on each fresh
 * Expedition start, so the override below returns these exact words for the
 * first two draws (first Expedition start, then New Expedition).
 */
const EXPEDITION_SEED_A_WORDS = [0x11111111, 0x22222222, 0x33333333, 0x44444444]
const EXPEDITION_SEED_B_WORDS = [0xaaaaaaaa, 0xbbbbbbbb, 0xcccccccc, 0xdddddddd]
const EXPEDITION_SEED_A_HEX = EXPEDITION_SEED_A_WORDS.map(word =>
    word.toString(16).padStart(8, '0')
).join('')
const EXPEDITION_SEED_B_HEX = EXPEDITION_SEED_B_WORDS.map(word =>
    word.toString(16).padStart(8, '0')
).join('')

/**
 * Breadth-first search over the same physics the page uses (parseGrid +
 * slide), producing a deterministic fall-free route for a generated stage.
 * Skipping `noop` and `hazard` outcomes mirrors `IceSlideGame.move`'s guard
 * behavior while avoiding falls entirely.
 */
function findExpeditionRoute(
    run: IceSlideRunDefinition,
    stageNumber: number
): readonly Direction[] {
    const stage = run.stages[stageNumber - 1]
    const grid = parseGrid({ id: stage.id, rows: stage.rows })
    let start: GridPosition | null = null
    for (let row = 0; row < grid.length; row++) {
        for (let col = 0; col < grid[row].length; col++) {
            if (grid[row][col] === 'start') {
                start = { row, col }
            }
        }
    }
    if (!start) {
        throw new Error(`No start tile on ${run.seed} stage ${stageNumber}`)
    }
    const directions: Direction[] = ['N', 'E', 'S', 'W']
    const delta = (direction: Direction) => ({
        row: direction === 'N' ? -1 : direction === 'S' ? 1 : 0,
        col: direction === 'E' ? 1 : direction === 'W' ? -1 : 0,
    })
    const queue: Array<{
        pos: GridPosition
        path: Direction[]
        grid: ReturnType<typeof parseGrid>
    }> = [{ pos: start, path: [], grid: grid.map(row => [...row]) }]
    // Position-only visited set: crystals are consumed by slide() but do not
    // affect movement physics (they never block or redirect), so two paths
    // reaching the same position with different crystal states have identical
    // remaining routes. This keeps the BFS fast without tracking crystal state.
    const seen = new Set<string>([`${start.row},${start.col}`])
    let cursor = 0
    while (cursor < queue.length) {
        const current = queue[cursor]
        cursor++
        for (const direction of directions) {
            const nextGrid = current.grid.map(row => [...row])
            const outcome = slide(nextGrid, current.pos, delta(direction))
            if (outcome.kind !== 'moved') {
                continue
            }
            const key = `${outcome.end.row},${outcome.end.col}`
            if (seen.has(key)) {
                continue
            }
            seen.add(key)
            const path = [...current.path, direction]
            if (outcome.reachedGoal) {
                return path
            }
            queue.push({ pos: outcome.end, path, grid: nextGrid })
        }
        if (seen.size > 100_000) {
            break
        }
    }
    throw new Error(`No route found for ${run.seed} stage ${stageNumber}`)
}

const expeditionSeedARun = createIceSlideExpeditionRunDefinition(
    EXPEDITION_SEED_A_HEX
)
const expeditionSeedBRun = createIceSlideExpeditionRunDefinition(
    EXPEDITION_SEED_B_HEX
)
const expeditionRouteAStage1 = findExpeditionRoute(expeditionSeedARun, 1)
const expeditionRouteAStage2 = findExpeditionRoute(expeditionSeedARun, 2)
const expeditionRouteAStage3 = findExpeditionRoute(expeditionSeedARun, 3)

/* One happy-path play test per game. Legacy GameScreen routes retried the
 * start click until the button's display toggled (startGameWhenReady);
 * shell routes park the click in the Start sheet instead, so each game's
 * describe defines its own ready helper against its sheet selector. */
async function expectIceSlideReadyAndIdle(page: Page): Promise<void> {
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const handle = (
                        window as Window & {
                            iceSlideGame?: {
                                getGame: () => {
                                    getState: () => { status: string }
                                } | null
                            }
                        }
                    ).iceSlideGame
                    if (!handle) {
                        return 'initializing'
                    }
                    return handle.getGame()?.getState().status ?? 'idle'
                }),
            { timeout: 10000 }
        )
        .toBe('idle')
}

async function expectVisibleGameSurface(
    page: Page,
    selector: string
): Promise<void> {
    const surface = page.locator(selector).first()
    await expect(surface).toBeVisible({ timeout: 10000 })

    const box = await surface.boundingBox()
    expect(box?.width ?? 0).toBeGreaterThan(100)
    expect(box?.height ?? 0).toBeGreaterThan(100)
}

async function clickGameSurface(page: Page, selector: string): Promise<void> {
    const surface = page.locator(selector).first()
    const box = await surface.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.click(
        (box?.x ?? 0) + (box?.width ?? 0) / 2,
        (box?.y ?? 0) + (box?.height ?? 0) / 2
    )
}

/** Complete one modal reward's exit ramp under a paused fake clock. Polling
 * the inline exit opacity first proves React committed the exit stage (and
 * registered its 500ms timer) before the clock advances. */
async function dismissRewardCard(page: Page, reward: Locator): Promise<void> {
    await reward.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect
        .poll(async () =>
            reward
                .locator('#achievement-award-container')
                .evaluate(el => (el as HTMLElement).style.opacity)
                .catch(() => null)
        )
        .toBe('0')
    await page.clock.runFor(600)
}

async function expectCanvasOutlineRing(canvas: Locator): Promise<void> {
    const style = await canvas.evaluate(el => {
        const computed = getComputedStyle(el)
        return {
            boxShadow: computed.boxShadow,
            outlineStyle: computed.outlineStyle,
            outlineWidth: computed.outlineWidth,
            outlineOffset: computed.outlineOffset,
        }
    })
    expect(style.outlineStyle).toBe('solid')
    expect(style.outlineWidth).toBe('2px')
    expect(style.outlineOffset).toBe('-2px')
    expect(style.boxShadow).toBe('none')
}

/* eslint-disable curly */
type RhythmInputKind = 'click' | 'keyboard'

type RhythmPerfectResult = {
    state: {
        perfectHits: number
        goodHits: number
        misses: number
        strayPresses: number
        combo: number
        score: number
        stability: number
        lastJudgment: 'perfect' | 'good' | 'miss' | null
    }
    hud: {
        combo: string
        stability: string
        score: string
    }
    judgment: string
}

async function performPerfectRhythmInput(
    page: Page,
    kind: RhythmInputKind
): Promise<RhythmPerfectResult> {
    return page.evaluate(inputKind => {
        const game = (
            window as Window & {
                rhythmReactorGame?: {
                    game: {
                        reset(): void
                        start(): void
                        update(deltaSeconds: number): void
                        getState(): {
                            elapsedSeconds: number
                            pendingNotes: Array<{
                                laneIndex: 0 | 1 | 2 | 3
                                hitTimeSeconds: number
                            }>
                            perfectHits: number
                            goodHits: number
                            misses: number
                            strayPresses: number
                            combo: number
                            score: number
                            stability: number
                            lastJudgment: 'perfect' | 'good' | 'miss' | null
                        }
                    }
                }
            }
        ).rhythmReactorGame?.game
        if (!game) throw new Error('Rhythm Reactor debug handle not ready')

        game.reset()
        game.start()

        let state = game.getState()
        const note = state.pendingNotes[0]
        if (!note) throw new Error('Rhythm Reactor chart has no first note')

        const MAX_UPDATES = 1000
        let reached = false
        for (let step = 0; step < MAX_UPDATES; step += 1) {
            state = game.getState()
            const remaining = note.hitTimeSeconds - state.elapsedSeconds
            if (remaining <= 1e-9) {
                reached = true
                break
            }
            game.update(Math.min(0.1, remaining))
        }
        if (!reached) {
            throw new Error(
                `Rhythm Reactor did not reach first note within ${MAX_UPDATES} updates`
            )
        }

        if (inputKind === 'click') {
            const button = document.querySelector<HTMLButtonElement>(
                `[data-rhythm-lane="${note.laneIndex}"]`
            )
            if (!button) throw new Error('Rhythm lane button not found')
            button.click()
        } else {
            const keys = ['d', 'f', 'j', 'k'] as const
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: keys[note.laneIndex],
                    bubbles: true,
                })
            )
        }

        const result = game.getState()
        if (result.lastJudgment !== 'perfect') {
            throw new Error(
                `Expected Perfect, got ${result.lastJudgment ?? 'none'}`
            )
        }

        const text = (id: string): string =>
            document.getElementById(id)?.textContent?.trim() ?? ''

        return {
            state: {
                perfectHits: result.perfectHits,
                goodHits: result.goodHits,
                misses: result.misses,
                strayPresses: result.strayPresses,
                combo: result.combo,
                score: result.score,
                stability: result.stability,
                lastJudgment: result.lastJudgment,
            },
            hud: {
                combo: text('rhythm-reactor-combo'),
                stability: text('rhythm-reactor-stability'),
                score: text('rhythm-reactor-score'),
            },
            judgment: text('rhythm-reactor-judgment'),
        }
    }, kind)
}
/* eslint-enable curly */

test.describe('Bubble Shooter', () => {
    test('queues rewards above Results and Play again returns to Start without autoplay', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install()
        await page.route('**/api/scores', route =>
            route.fulfill({
                json: {
                    success: true,
                    newAchievements: ['First specimen', 'Second specimen'].map(
                        (name, index) => ({
                            id: `review-award-${index}`,
                            name,
                            description: 'Achievement queue regression check',
                            icon: '🫧',
                            rarity: 'common',
                        })
                    ),
                },
            })
        )
        await page.goto('/bubble-shooter')
        await expectVisibleGameSurface(page, '#game-container canvas')
        const sheet = page.locator('dialog[data-game-sheet]')
        await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 10000 })
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#end-btn')).toBeVisible()

        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
        await page.locator('#end-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect(sheet).toBeVisible()

        const reward = page.locator('dialog[data-cetus-reward-dialog]')
        await expect(reward).toBeVisible({ timeout: 15000 })
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toContainText('First specimen')
        await expect(reward).toHaveAttribute('id', 'achievement-award-overlay')
        // The Results sheet stays open under the top-layer reward dialog;
        // gameplay keys cannot reach the board behind any dialog.
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await page.keyboard.press('p')
        await expect(sheet).toHaveAttribute('data-sheet', 'results')

        // First dismissal runs the exit ramp, then the queued second card
        // presents in the same dialog; advance the clock only once that
        // card is actually activated so its entrance timers exist.
        const firstSeq = await reward.getAttribute('data-seq')
        await dismissRewardCard(page, reward)
        await expect
            .poll(() => reward.getAttribute('data-seq'))
            .not.toBe(firstSeq)
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toContainText('Second specimen')
        await expect(reward).toBeVisible()

        await dismissRewardCard(page, reward)
        await expect(reward).not.toBeVisible({ timeout: 15000 })
        await expect(sheet).toHaveAttribute('data-sheet', 'results')

        // Replay returns to Start — never a silent auto-start.
        await page.getByRole('button', { name: 'Play again' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(page.locator('#score')).toHaveText('0')
        await expect(page.locator('#start-btn')).toBeEnabled()
        await expect(page.locator('#end-btn')).toHaveCount(0)

        // One fresh run starts cleanly after the queue drained.
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#end-btn')).toBeVisible()
        await expect(page.locator('#score')).toHaveText('0')
    })

    test('delayed save after Play again queues its reward until the next run pauses, then keeps the run paused', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install()
        let releaseSave!: () => void
        const saveGate = new Promise<void>(resolve => {
            releaseSave = resolve
        })
        await page.route('**/api/scores', async route => {
            await saveGate
            await route.fulfill({
                json: {
                    success: true,
                    newAchievements: [
                        {
                            id: 'late-award',
                            name: 'Late specimen',
                            description: 'Delayed save regression check',
                            icon: '🫧',
                            rarity: 'common',
                        },
                    ],
                },
            })
        })
        await page.goto('/bubble-shooter')
        await expectVisibleGameSurface(page, '#game-container canvas')
        const sheet = page.locator('dialog[data-game-sheet]')
        await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 10000 })
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()

        const saveResponse = page.waitForResponse(
            response =>
                response.url().includes('/api/scores') &&
                response.request().method() === 'POST'
        )
        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
        await page.locator('#end-btn').click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect(sheet).toBeVisible()

        // Play again and start the next run while save 1 is still in flight.
        await page.getByRole('button', { name: 'Play again' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#end-btn')).toBeVisible()

        // Release save 1 while run 2 is live: its reward must queue, not
        // open a modal over (or replace) the live run.
        releaseSave()
        await saveResponse
        await page.clock.runFor(100)
        const reward = page.locator('dialog[data-cetus-reward-dialog]')
        await expect(reward).not.toBeVisible()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#end-btn')).toBeVisible()

        // Pausing opens the sheet (game already paused): the queued reward
        // now presents above Pause.
        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await expect(reward).toBeVisible({ timeout: 15000 })
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toContainText('Late specimen')

        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        await page.clock.runFor(1300)
        await expect(reward).not.toBeVisible()
        await expect(sheet).toBeVisible()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await sheet.getByRole('button', { name: 'Resume', exact: true }).click()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#end-btn')).toBeVisible()
    })

    for (const { width, height, resized } of [
        { width: 1280, height: 800, resized: { width: 390, height: 844 } },
        { width: 390, height: 844, resized: { width: 1280, height: 800 } },
    ]) {
        test(`standard shell plays, pauses, logs and replays at ${width}x${height}`, async ({
            page,
        }) => {
            const scorePosts: Array<Record<string, unknown>> = []
            await page.route('**/api/scores', async route => {
                scorePosts.push(JSON.parse(route.request().postData() ?? '{}'))
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        success: true,
                        newAchievements: [],
                    }),
                })
            })
            await page.setViewportSize({ width, height })
            await page.goto('/bubble-shooter')
            await expectVisibleGameSurface(page, '#game-container canvas')
            const sheet = page.locator('dialog[data-game-sheet]')
            await expect(sheet).toBeVisible()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await expect(page.locator('#start-btn')).toBeEnabled()
            await expect(sheet).toContainText('5 shots')
            const startBox = await page.locator('#start-btn').boundingBox()
            expect(startBox).not.toBeNull()
            expect(startBox!.y + startBox!.height).toBeLessThanOrEqual(height)

            // Records and Help from Start return to Start without starting.
            await sheet
                .getByRole('button', { name: 'Records', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'records')
            await expect(page.locator('#empty-log')).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await sheet
                .getByRole('button', { name: 'How to play', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'help')
            await page.keyboard.press('Escape')
            await expect(sheet).toHaveAttribute('data-sheet', 'start')

            // Deterministic grid/bubble colors (mulberry32 seed 2) seeded
            // immediately before Start consumes the game's random draws: one
            // shot at the relative canvas point (0.25, 0.05) pops exactly 3
            // orbs (chain 3, score 30) at any canvas size.
            await page.evaluate(() => {
                let a = 2
                Math.random = () => {
                    a |= 0
                    a = (a + 0x6d2b79f5) | 0
                    let t = Math.imul(a ^ (a >>> 15), 1 | a)
                    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
                    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
                }
            })
            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            await expect(page.locator('#end-btn')).toBeVisible()
            const canvas = page.locator('#game-container canvas')
            const box = await canvas.boundingBox()
            expect(box!.width).toBeLessThan(width)
            expect(box!.width / box!.height).toBeCloseTo(3 / 4, 2)
            // Fit the whole board and its dock/hint rows inside the viewport.
            const boardBox = await page.locator('#game-container').boundingBox()
            const dockBox = await page.locator('.std-dock').boundingBox()
            expect(boardBox).not.toBeNull()
            expect(dockBox).not.toBeNull()
            let bottomMost = Math.max(
                boardBox!.y + boardBox!.height,
                dockBox!.y + dockBox!.height
            )
            if (width > 640) {
                // Desktop hint row (hidden on phone), ordered last.
                const hintBox = await page.locator('.std-hint').boundingBox()
                expect(hintBox).not.toBeNull()
                bottomMost = Math.max(bottomMost, hintBox!.y + hintBox!.height)
            }
            expect(bottomMost).toBeLessThanOrEqual(height)
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth)
            ).toBeLessThanOrEqual(width)

            // Pause tool opens the Pause sheet; P resumes from the focused
            // heading, then Tab stays trapped inside and Escape closes.
            await page
                .getByRole('button', { name: 'Pause', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await expect(sheet).toBeVisible()
            await page.keyboard.press('p')
            await expect(sheet).toBeHidden()
            await page
                .getByRole('button', { name: 'Pause', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await page.keyboard.press('Tab')
            expect(
                await sheet.evaluate(element =>
                    element.contains(document.activeElement)
                )
            ).toBe(true)
            await page.keyboard.press('Escape')
            await expect(sheet).toBeHidden()
            await expect(
                page.getByRole('button', { name: 'Pause', exact: true })
            ).toBeVisible()

            // Help from play auto-pauses; p does not dismiss Help; Escape
            // returns to the board and resumes.
            await page.getByRole('button', { name: 'How to play' }).click()
            await expect(sheet).toHaveAttribute('data-sheet', 'help')
            await page.keyboard.press('p')
            await expect(sheet).toHaveAttribute('data-sheet', 'help')
            await page.keyboard.press('Escape')
            await expect(sheet).toBeHidden()

            // Resize the play surface, then fire one shot at the resized
            // geometry. The real BubbleShooterGame resolves that shot to the
            // deterministic seed-2 outcome: one launch, 3 released, chain 3,
            // score 30; the HUD and Results follow the live stats.
            await page.setViewportSize(resized)
            await expectVisibleGameSurface(page, '#game-container canvas')
            const resizedCanvas = page.locator('#game-container canvas')
            const resizedBox = await resizedCanvas.boundingBox()
            expect(resizedBox).not.toBeNull()
            await page.mouse.click(
                resizedBox!.x + resizedBox!.width * 0.25,
                resizedBox!.y + resizedBox!.height * 0.05
            )
            await expect(page.locator('#bubbles-popped')).toHaveText('3', {
                timeout: 10000,
            })
            await expect(page.locator('#largest-combo')).toHaveText('×3')
            await expect(page.locator('#score')).toHaveText('30')
            await page.locator('#end-btn').click()
            await expect(sheet).toHaveAttribute('data-sheet', 'results')
            await expect(sheet).toBeVisible()
            await expect(sheet.locator('#final-score')).toHaveText('30')
            const statValue = (label: string) =>
                sheet
                    .locator('.std-rows > div')
                    .filter({ hasText: label })
                    .locator('dd')
            await expect(statValue('Orbs released')).toHaveText('3')
            await expect(statValue('Largest chain')).toHaveText('×3')
            await expect(statValue('Accuracy')).toHaveText('100%')

            // Results → Records lists exactly one visit for the run; Escape
            // returns to Results.
            await sheet
                .getByRole('button', { name: 'Records', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'records')
            await expect(page.locator('#recent-dives li')).toHaveCount(1)
            await page.keyboard.press('Escape')
            await expect(sheet).toHaveAttribute('data-sheet', 'results')

            // Play again → Start; canvas stays one and score resets.
            await page.getByRole('button', { name: 'Play again' }).click()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await expect(page.locator('#game-container canvas')).toHaveCount(1)
            await expect(page.locator('#score')).toHaveText('0')

            // Start → Pause → Restart returns to Start without autoplay.
            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            await page
                .getByRole('button', { name: 'Pause', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await sheet
                .getByRole('button', { name: 'Restart', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await expect(sheet).toBeVisible()
            await expect(page.locator('#end-btn')).toHaveCount(0)
            await expect(page.locator('#score')).toHaveText('0')

            // A fresh Start after restart fires one keyboard-driven shot and
            // ends with a corresponding rounded accuracy (0% or 100%).
            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            await page.keyboard.press('ArrowLeft')
            await page.keyboard.press('Space')
            await page.locator('#end-btn').click()
            await expect(sheet).toHaveAttribute('data-sheet', 'results')
            await expect(sheet).toBeVisible()
            await expect(statValue('Accuracy')).toHaveText(/^(0|100)%$/)
            await expect.poll(() => scorePosts.length).toBe(2)
            expect(scorePosts[1]).toMatchObject({
                gameData: { shotsFired: 1 },
            })
        })
    }
})

test.describe('Memory Matrix', () => {
    test('starts and reveals the card grid', async ({ page }) => {
        await page.goto('/memory-matrix')
        await expect(page.locator('#memory-board')).toBeVisible()

        // Standard shell (HPA-1292): the Start sheet gates the run; the
        // legacy End Game control survives as the End run title-row tool.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(async () => {
            const start = startSheet.getByRole('button', { name: 'Start' })
            await expect(start).toBeEnabled({ timeout: 500 })
            await start.click()
            await expect(startSheet).not.toBeVisible({ timeout: 500 })
        }).toPass({ timeout: 10000 })

        // The renderer creates 48 .memory-card elements (6×8 grid) during init.
        await expect(page.locator('#memory-board .memory-card')).toHaveCount(48)

        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: 'Run complete' })
        ).toBeVisible()
    })

    test('all 48 cards stay inside the board host and remain hittable on narrow phones', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        for (const viewport of [
            { width: 320, height: 568 },
            { width: 390, height: 844 },
        ]) {
            await page.setViewportSize(viewport)
            await page.goto('/memory-matrix')
            await expect(page.locator('#memory-board')).toBeVisible()

            const startSheet = page.locator(
                'dialog[data-game-sheet][data-sheet="start"]'
            )
            await expect(async () => {
                const start = startSheet.getByRole('button', { name: 'Start' })
                await expect(start).toBeEnabled({ timeout: 500 })
                await start.click()
                await expect(startSheet).not.toBeVisible({ timeout: 500 })
            }).toPass({ timeout: 20_000 })

            await expect(
                page.locator('#memory-board .memory-card')
            ).toHaveCount(48)

            // Flip a card so both face-down '?' and face-up emoji cards are
            // checked inside the constrained 4/3 host.
            await page.locator('#memory-board .memory-card').first().click()

            const metrics = await page.evaluate(() => {
                const host = document.querySelector('.std-board-host')
                const cards = Array.from(
                    document.querySelectorAll('#memory-board .memory-card')
                )
                if (!host) {
                    return null
                }
                const hr = host.getBoundingClientRect()
                let outside = 0
                let unreachable = 0
                for (const card of cards) {
                    const r = card.getBoundingClientRect()
                    if (
                        r.left < hr.left - 0.5 ||
                        r.right > hr.right + 0.5 ||
                        r.top < hr.top - 0.5 ||
                        r.bottom > hr.bottom + 0.5
                    ) {
                        outside += 1
                    }
                    const hit = document.elementFromPoint(
                        r.left + r.width / 2,
                        r.top + r.height / 2
                    )
                    if (!(hit instanceof Element) || !card.contains(hit)) {
                        unreachable += 1
                    }
                }
                return {
                    count: cards.length,
                    outside,
                    unreachable,
                    scrollWidth: document.documentElement.scrollWidth,
                    clientWidth: document.documentElement.clientWidth,
                }
            })

            expect(metrics).not.toBeNull()
            expect(metrics?.count).toBe(48)
            expect(metrics?.outside).toBe(0)
            expect(metrics?.unreachable).toBe(0)
            expect(metrics?.scrollWidth).toBeLessThanOrEqual(
                metrics?.clientWidth ?? 0
            )
        }
    })
})

test.describe('Word Scramble', () => {
    test('starts, accepts input, ends', async ({ page }) => {
        await page.goto('/word-scramble')
        // Standard shell (HPA-1292): the Start sheet gates the run; the HUD
        // keeps the score/time ids and the End run tool ends the run.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const answerInput = page.locator('#answer-input')
        await expect(answerInput).toBeDisabled()
        await expect(page.locator('#word-scramble-score')).toHaveText('0')

        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        // The closed dialog stays mounted — wait for the actual close so
        // the board (and its answer input) is interactive again.
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        await expect(answerInput).toBeEnabled()
        await expect(
            page.getByRole('button', { name: 'End run' })
        ).toBeVisible()

        // Focus preservation (HPA-1292 fix): typing right after Start
        // lands in the focused answer input — no click needed.
        await expect(answerInput).toBeFocused()
        await page.keyboard.type('zap')
        await expect(answerInput).toHaveValue('zap')

        // After start the timer should be ticking below the initial 60.
        await expect(page.locator('#word-scramble-time')).not.toHaveText(
            '60s',
            { timeout: 5000 }
        )

        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: "TIME'S UP!" })
        ).toBeVisible()
        await expect(answerInput).toBeDisabled()
    })
})

test.describe('Reflex Coin Collection', () => {
    test('renders, starts, accepts canvas input, and ends via the Pause sheet', async ({
        page,
    }) => {
        await page.goto('/reflex')
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        // Standard shell (HPA-1292): the Start sheet gates the run; the HUD
        // keeps the score id and the End Game action lives in the Pause
        // sheet (pausable game, Snake precedent).
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        await expect(page.locator('#reflex-score')).toHaveText('0')

        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()

        await clickGameSurface(page, '#game-canvas-container canvas')

        // Timer must move off its starting value after start.
        await expect(page.locator('#reflex-time')).not.toHaveText('60s', {
            timeout: 5000,
        })

        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        const pauseSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="pause"]'
        )
        await expect(pauseSheet).toBeVisible()
        await pauseSheet.getByRole('button', { name: 'End Game' }).click()
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: "TIME'S UP!" })
        ).toBeVisible()
    })
})

test.describe('Sudoku', () => {
    test('starts at chosen difficulty and ends with a Results sheet', async ({
        page,
    }) => {
        await page.goto('/sudoku')

        // Standard shell (HPA-1292): the Start sheet gates the run and
        // carries the Difficulty segments (idle-only newGame); the Pause
        // sheet holds End Game. The radio rides visually hidden inside its
        // segment label, so the click goes through the label.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const easy = page.getByRole('radio', { name: 'Easy', exact: true })
        await expect(easy).toBeEnabled({ timeout: 15000 })
        await startSheet.getByText('Easy', { exact: true }).click()
        await expect(easy).toBeChecked()

        await expect(async () => {
            const start = startSheet.getByRole('button', { name: 'Start' })
            await expect(start).toBeEnabled({ timeout: 500 })
            await start.click()
            await expect(startSheet).not.toBeVisible({ timeout: 500 })
        }).toPass({ timeout: 10000 })

        await expect(
            page.locator('#sudoku-container .sudoku-cell')
        ).toHaveCount(81)

        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        const pauseSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="pause"]'
        )
        await expect(pauseSheet).toBeVisible()
        await pauseSheet.getByRole('button', { name: 'End Game' }).click()
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: 'Game Over' })
        ).toBeVisible()
    })
})

test.describe('Bejeweled', () => {
    async function readHintNotice(page: Page): Promise<number[]> {
        await page.locator('#hint-btn').click()
        return (await page.locator('#board-notice').innerText())
            .match(/\d+/g)!
            .map(Number)
    }

    async function keyboardSwap(page: Page, coords: number[]) {
        const [row, col, targetRow, targetCol] = coords.map(value => value - 1)
        for (let r = 0; r < row; r++) {
            await page.keyboard.press('ArrowDown')
        }
        for (let c = 0; c < col; c++) {
            await page.keyboard.press('ArrowRight')
        }
        await page.keyboard.press('Enter')
        if (targetRow !== row) {
            const key = targetRow > row ? 'ArrowDown' : 'ArrowUp'
            for (let i = 0; i < Math.abs(targetRow - row); i++) {
                await page.keyboard.press(key)
            }
        } else {
            const key = targetCol > col ? 'ArrowRight' : 'ArrowLeft'
            for (let i = 0; i < Math.abs(targetCol - col); i++) {
                await page.keyboard.press(key)
            }
        }
        await page.keyboard.press('Enter')
    }

    async function dragSwap(page: Page, coords: number[]) {
        const [row, col, targetRow, targetCol] = coords
        const box = (await page
            .locator('#bejeweled-container canvas')
            .boundingBox())!
        const x = box.x + ((col - 0.5) * box.width) / 8
        const y = box.y + ((row - 0.5) * box.height) / 8
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(
            box.x + ((targetCol - 0.5) * box.width) / 8,
            box.y + ((targetRow - 0.5) * box.height) / 8,
            { steps: 5 }
        )
        await page.mouse.up()
    }

    test('keyboard navigation announces cursor moves and shows an inside focus outline on the board canvas', async ({
        page,
    }) => {
        await page.goto('/bejeweled')
        await expectVisibleGameSurface(page, '#bejeweled-container canvas')
        const sheet = page.locator('dialog[data-game-sheet]')
        await expect(sheet).toBeVisible()
        await expect(page.locator('#start-btn')).toBeEnabled({
            timeout: 15000,
        })
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#bejeweled-container')).toBeFocused()
        await page.keyboard.press('ArrowRight')
        await expect(page.locator('#board-notice')).toHaveText(
            /Row 1, column 2, \w+ gem/
        )
        await page.keyboard.press('Tab')
        const canvas = page.locator('#bejeweled-container canvas')
        await expect(canvas).toBeFocused()
        await expectCanvasOutlineRing(canvas)
    })

    test('countdown ticks the HUD and bar, freezes behind Pause, and time-up ends into Results', async ({
        page,
    }) => {
        await page.clock.install()
        await page.goto('/bejeweled')
        await expectVisibleGameSurface(page, '#bejeweled-container canvas')
        const sheet = page.locator('dialog[data-game-sheet]')
        await expect(sheet).toBeVisible()
        await expect(page.locator('#start-btn')).toBeEnabled({
            timeout: 15000,
        })
        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect(page.locator('#time-remaining')).toHaveText('60s')

        await page.clock.fastForward(1000)
        await expect(page.locator('#time-remaining')).toHaveText('59s')
        const timer = page.getByRole('progressbar', { name: 'Timer' })
        await expect(timer).toHaveAttribute('aria-valuenow', '98')

        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await page.clock.fastForward(5000)
        await expect(page.locator('#time-remaining')).toHaveText('59s')

        await sheet.getByRole('button', { name: 'Resume', exact: true }).click()
        await expect(sheet).toBeHidden()
        await page.clock.fastForward(1000)
        await expect(page.locator('#time-remaining')).toHaveText('58s')

        await page.clock.fastForward(60000)
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect(sheet).toBeVisible()
        await expect(sheet.locator('#final-score')).toHaveText('0')
        await expect(sheet.getByText('Moves made')).toBeVisible()
    })

    test('queues rewards above Results and Play again returns to Start without autoplay', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install()
        await page.route('**/api/scores', route =>
            route.fulfill({
                json: {
                    success: true,
                    newAchievements: ['First specimen', 'Second specimen'].map(
                        (name, index) => ({
                            id: `review-award-${index}`,
                            name,
                            description: 'Achievement queue regression check',
                            icon: '💎',
                            rarity: 'common',
                        })
                    ),
                },
            })
        )
        await page.goto('/bejeweled')
        await expectVisibleGameSurface(page, '#bejeweled-container canvas')
        const sheet = page.locator('dialog[data-game-sheet]')
        await expect(sheet).toBeVisible()
        await expect(page.locator('#start-btn')).toBeEnabled({
            timeout: 15000,
        })
        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'pause')
        await sheet
            .getByRole('button', { name: 'End Game', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await expect(sheet).toBeVisible()

        const reward = page.locator('dialog[data-cetus-reward-dialog]')
        await expect(reward).toBeVisible({ timeout: 15000 })
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toContainText('First specimen')
        await expect(reward).toHaveAttribute('id', 'achievement-award-overlay')
        await expect(sheet).toHaveAttribute('data-sheet', 'results')
        await page.keyboard.press('p')
        await expect(sheet).toHaveAttribute('data-sheet', 'results')

        const firstSeq = await reward.getAttribute('data-seq')
        await dismissRewardCard(page, reward)
        await expect
            .poll(() => reward.getAttribute('data-seq'))
            .not.toBe(firstSeq)
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toContainText('Second specimen')
        await expect(reward).toBeVisible()

        await dismissRewardCard(page, reward)
        await expect(reward).not.toBeVisible({ timeout: 15000 })
        await expect(sheet).toHaveAttribute('data-sheet', 'results')

        await page.getByRole('button', { name: 'Play again' }).click()
        await expect(sheet).toHaveAttribute('data-sheet', 'start')
        await expect(page.locator('#score')).toHaveText('0')
        await expect(page.locator('#moves')).toHaveText('0')
        await expect(page.locator('#start-btn')).toBeEnabled()
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toHaveCount(0)

        await page.locator('#start-btn').click()
        await expect(sheet).toBeHidden()
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toBeVisible()
        await expect(page.locator('#score')).toHaveText('0')
    })

    for (const { width, height, input } of [
        { width: 1280, height: 800, input: 'keyboard' as const },
        { width: 390, height: 844, input: 'drag' as const },
    ]) {
        test(`standard shell plays, hints, pauses, logs and replays at ${width}x${height}`, async ({
            page,
        }) => {
            // shortcut: canvas-heavy flow runs ~25-35s locally
            test.setTimeout(90_000)
            await page.setViewportSize({ width, height })
            await page.goto('/bejeweled')
            await expectVisibleGameSurface(page, '#bejeweled-container canvas')
            const sheet = page.locator('dialog[data-game-sheet]')
            await expect(sheet).toBeVisible()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await expect(page.locator('#start-btn')).toBeEnabled({
                timeout: 15000,
            })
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
            await expect(sheet).toContainText(
                'A swap holds only if it makes a line of three or more gems.'
            )
            await page.keyboard.press('Escape')
            await expect(sheet).toHaveAttribute('data-sheet', 'start')

            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            await expect(
                page.getByRole('button', { name: 'Pause', exact: true })
            ).toBeVisible()
            await expect
                .poll(() =>
                    page.evaluate(() => document.activeElement?.id ?? null)
                )
                .toBe('bejeweled-container')
            await expect(page.locator('.std-dock-touch-only')).toHaveCount(0)

            // Full board + Hint dock (+ desktop hint) fit inside the viewport.
            const boardBox = await page
                .locator('#bejeweled-container')
                .boundingBox()
            const dockBox = await page.locator('.std-dock').boundingBox()
            expect(boardBox).not.toBeNull()
            expect(dockBox).not.toBeNull()
            expect(
                Math.abs(boardBox!.width - boardBox!.height)
            ).toBeLessThanOrEqual(1)
            let bottomMost = Math.max(
                boardBox!.y + boardBox!.height,
                dockBox!.y + dockBox!.height
            )
            if (width > 640) {
                const hintBox = await page.locator('.std-hint').boundingBox()
                expect(hintBox).not.toBeNull()
                expect(hintBox!.y).toBeGreaterThanOrEqual(
                    dockBox!.y + dockBox!.height
                )
                bottomMost = Math.max(bottomMost, hintBox!.y + hintBox!.height)
            } else {
                await expect(page.locator('.std-hint')).toBeHidden()
            }
            expect(bottomMost).toBeLessThanOrEqual(height)
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth)
            ).toBeLessThanOrEqual(width)

            // Hint marks a legal swap; keyboard (desktop) or drag (phone)
            // performs it through the real board surface.
            if (input === 'keyboard') {
                await page.keyboard.press('h')
                const coords = (await page.locator('#board-notice').innerText())
                    .match(/\d+/g)!
                    .map(Number)
                await keyboardSwap(page, coords)
            } else {
                const coords = await readHintNotice(page)
                await dragSwap(page, coords)
            }
            await expect(page.locator('#moves')).toHaveText('1')
            await expect
                .poll(async () =>
                    Number(await page.locator('#score').innerText())
                )
                .toBeGreaterThan(0)
            await expect(page.locator('#hint-btn')).toBeEnabled()

            // Pause freezes the clock and exposes pace/sound/display prefs.
            await page
                .getByRole('button', { name: 'Pause', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await expect(sheet).toBeVisible()
            const pausedTime = await page.locator('#time-remaining').innerText()
            await page.waitForTimeout(1150)
            await expect(page.locator('#time-remaining')).toHaveText(pausedTime)
            await expect(
                sheet.getByRole('radio', { name: 'Swift' })
            ).toBeChecked()
            await sheet.getByText('Measured', { exact: true }).click()
            await expect(
                sheet.getByRole('radio', { name: 'Measured' })
            ).toBeChecked()
            await sheet.getByRole('button', { name: /Pigment glyphs/ }).click()
            await expect(
                sheet.getByRole('button', { name: /Pigment glyphs/ })
            ).toHaveAttribute('aria-pressed', 'true')
            await sheet.getByRole('button', { name: /Sound/ }).click()
            await expect(
                sheet.getByRole('button', { name: /Sound/ })
            ).toHaveAttribute('aria-pressed', 'false')
            await sheet.getByRole('button', { name: /Reduced motion/ }).click()
            await expect(
                sheet.getByRole('button', { name: /Reduced motion/ })
            ).toHaveAttribute('aria-pressed', 'true')
            await sheet.locator('.std-sheet-title').focus()
            await page.keyboard.press('p')
            await expect(sheet).toBeHidden()

            // Help from play auto-pauses; Escape returns and resumes.
            await page.getByRole('button', { name: 'How to play' }).click()
            await expect(sheet).toHaveAttribute('data-sheet', 'help')
            const helpTime = await page.locator('#time-remaining').innerText()
            await page.waitForTimeout(1150)
            await expect(page.locator('#time-remaining')).toHaveText(helpTime)
            await page.keyboard.press('Escape')
            await expect(sheet).toBeHidden()
            await expect
                .poll(() => page.locator('#time-remaining').innerText())
                .not.toBe(helpTime)

            // End Game through Pause shows Results with the design's fields.
            await page
                .getByRole('button', { name: 'Pause', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await sheet
                .getByRole('button', { name: 'End Game', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'results')
            await expect(sheet).toBeVisible()
            const statValue = (label: string) =>
                sheet
                    .locator('.std-rows > div')
                    .filter({ hasText: label })
                    .locator('dd')
            await expect(statValue('Moves made')).toHaveText('1')
            await expect(statValue('Best chain')).toHaveText(/^×[1-9]\d*$/)
            await expect(statValue('Matches cleared')).toHaveText(/^[1-9]\d*$/)
            await expect(sheet.locator('#final-score')).not.toHaveText('0')

            // Results -> Records lists exactly one visit; Escape returns to Results.
            await sheet
                .getByRole('button', { name: 'Records', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'records')
            await expect(page.locator('#recent-dives li')).toHaveCount(1)
            await expect(page.locator('#recent-dives')).toContainText('1 move')
            await page.keyboard.press('Escape')
            await expect(sheet).toHaveAttribute('data-sheet', 'results')

            // Play again -> Start; Start -> Pause -> Restart returns to Start.
            await page.getByRole('button', { name: 'Play again' }).click()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await expect(page.locator('#score')).toHaveText('0')
            await expect(page.locator('#moves')).toHaveText('0')
            await expect(
                page.getByRole('button', { name: 'Pause', exact: true })
            ).toHaveCount(0)

            await page.locator('#start-btn').click()
            await expect(sheet).toBeHidden()
            await page
                .getByRole('button', { name: 'Pause', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'pause')
            await sheet
                .getByRole('button', { name: 'Restart', exact: true })
                .click()
            await expect(sheet).toHaveAttribute('data-sheet', 'start')
            await expect(sheet).toBeVisible()
            await expect(
                page.getByRole('button', { name: 'Pause', exact: true })
            ).toHaveCount(0)
            await expect(page.locator('#score')).toHaveText('0')
        })
    }

    test('signed-in Records shows personal best, leaderboard and today’s commission', async ({
        page,
    }) => {
        await signInTestUser(page)
        await page.route('**/api/challenges', route =>
            route.fulfill({
                json: {
                    challenges: [
                        {
                            challengeId: 'score_bejeweled_200',
                            name: 'Gem Hunter',
                            description: 'Score 200+ points in Bejeweled',
                            icon: '💎',
                            type: 'score_target',
                            gameId: 'bejeweled',
                            targetValue: 200,
                            currentValue: 50,
                            xpReward: 50,
                            difficulty: 'medium',
                            completed: false,
                            completedAt: null,
                        },
                        {
                            challengeId: 'play_2_games',
                            name: 'Warm Up',
                            description: 'Play 2 games today',
                            icon: '🎮',
                            type: 'play_games',
                            targetValue: 2,
                            currentValue: 1,
                            xpReward: 30,
                            difficulty: 'easy',
                            completed: false,
                            completedAt: null,
                        },
                        {
                            challengeId: 'score_snake_100',
                            name: 'Snake Snack',
                            description: 'Score 100+ in Snake',
                            icon: '🐍',
                            type: 'score_target',
                            gameId: 'snake',
                            targetValue: 100,
                            currentValue: 0,
                            xpReward: 30,
                            difficulty: 'easy',
                            completed: false,
                            completedAt: null,
                        },
                    ],
                    xp: 120,
                    level: 2,
                    xpProgress: 20,
                    xpToNextLevel: 80,
                    streak: 1,
                    resetIn: 3600,
                    date: '2026-12-15',
                },
            })
        )
        await page.goto('/bejeweled')
        const sheet = page.locator('dialog[data-game-sheet]')
        await expect(page.locator('#start-btn')).toBeEnabled({
            timeout: 15000,
        })
        await sheet
            .getByRole('button', { name: 'Records', exact: true })
            .click()
        await expect(sheet).toHaveAttribute('data-sheet', 'records')
        await expect(sheet).toContainText('Personal best')
        await expect(sheet.getByText('Gem Hunter')).toBeVisible()
        await expect(sheet.getByText('Warm Up')).toBeVisible()
        await expect(sheet.getByText('Snake Snack')).toHaveCount(0)
    })
})

test.describe('Path Navigator', () => {
    test('starts, steps with the arrow keys, and ends via the Pause sheet', async ({
        page,
    }) => {
        await page.goto('/path-navigator')
        await expectVisibleGameSurface(page, '#path-navigator-container canvas')
        await expect(page.locator('#path-navigator-score')).toHaveText('0')

        // Standard shell (HPA-1292): the Start sheet gates the run; End Game
        // lives in the Pause sheet (pausable game, Snake precedent). The
        // touch D-pad is the shell DirectionPad dock — hidden on this
        // fine-pointer viewport.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        await expect(page.locator('.std-dock')).toBeHidden()

        // One arrow step = exactly the shared 25px clamped cardinal step.
        const before = await readPathNavigatorCursor(page)
        await page.keyboard.press('ArrowRight')
        await expect
            .poll(async () => (await readPathNavigatorCursor(page)).x)
            .toBe(before.x + 25)

        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        const pauseSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="pause"]'
        )
        await expect(pauseSheet).toBeVisible()
        await pauseSheet.getByRole('button', { name: 'End Game' }).click()
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(results.getByText('Time bonus')).toBeVisible()
    })
})

async function readPathNavigatorCursor(page: Page): Promise<{
    x: number
    y: number
}> {
    return page.evaluate(() => {
        const handle = (
            window as Window & {
                pathNavigatorGame?: {
                    getState: () => { cursor: { x: number; y: number } }
                }
            }
        ).pathNavigatorGame
        if (!handle) {
            throw new Error('Path Navigator debug handle not ready')
        }
        const cursor = handle.getState().cursor
        return { x: cursor.x, y: cursor.y }
    })
}

test.describe('Path Navigator (mobile)', () => {
    // isMobile + hasTouch flip the pointer/hover media features so the
    // touch D-pad dock (hidden for fine pointers) renders like on a phone.
    test.use({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
    })

    test('canvas fits 390px and the D-pad taps and holds step the runner', async ({
        page,
    }) => {
        await page.goto('/path-navigator')

        // No horizontal overflow on the narrow viewport (the legacy fixed
        // 800×600 board overflowed 390px phones).
        expect(
            await page.evaluate(
                () =>
                    document.documentElement.scrollWidth <=
                    document.documentElement.clientWidth
            )
        ).toBe(true)

        // Responsive canvas: CSS width fits the viewport and height scales
        // from the intrinsic 4:3 aspect ratio (no frozen pixel dimensions).
        const canvas = page.locator('#path-navigator-container canvas')
        await expect(canvas).toBeVisible()
        const canvasBox = await canvas.boundingBox()
        if (!canvasBox) {
            throw new Error('canvas not laid out')
        }
        expect(canvasBox.width).toBeLessThanOrEqual(390)
        expect(canvasBox.height).toBeGreaterThan(0)

        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()

        const dpad = page.locator('.std-dock')
        await expect(dpad).toBeVisible()

        // One tap = exactly one 25px step on the tapped axis and none on
        // the other — asserted per direction via the debug handle, so a
        // swapped or cancelled pair cannot mask a wrong mapping.
        const origin = await readPathNavigatorCursor(page)
        await dpad.getByRole('button', { name: 'Up' }).tap()
        await expect
            .poll(async () => await readPathNavigatorCursor(page))
            .toEqual({ x: origin.x, y: origin.y - 25 })

        await dpad.getByRole('button', { name: 'Down' }).tap()
        await expect
            .poll(async () => await readPathNavigatorCursor(page))
            .toEqual({ x: origin.x, y: origin.y })

        await dpad.getByRole('button', { name: 'Left' }).tap()
        await expect
            .poll(async () => await readPathNavigatorCursor(page))
            .toEqual({ x: origin.x - 25, y: origin.y })

        await dpad.getByRole('button', { name: 'Right' }).tap()
        await expect
            .poll(async () => await readPathNavigatorCursor(page))
            .toEqual({ x: origin.x, y: origin.y })

        // Hold right until the immediate step + two repeats (≥ 3 steps)
        // have fired. Waiting for the movement while still holding avoids
        // a fixed wall-clock hold racing interval startup on a busy worker.
        const client = await page.context().newCDPSession(page)
        const touchPress = (points: Array<{ x: number; y: number }>) =>
            client.send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: points,
            })
        const touchRelease = () =>
            client.send('Input.dispatchTouchEvent', {
                type: 'touchEnd',
                touchPoints: [],
            })
        const right = dpad.getByRole('button', { name: 'Right' })
        const box = await right.boundingBox()
        if (!box) {
            throw new Error('pad button not laid out')
        }
        await touchPress([
            { x: box.x + box.width / 2, y: box.y + box.height / 2 },
        ])
        try {
            await expect
                .poll(async () => (await readPathNavigatorCursor(page)).x, {
                    timeout: 5000,
                })
                .toBeGreaterThanOrEqual(origin.x + 75)
        } finally {
            await touchRelease()
        }
    })
})

test.describe('Evader', () => {
    test('renders, starts, accepts WASD input, and ends via the Pause sheet', async ({
        page,
    }) => {
        await page.goto('/evader')
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        // Standard shell (HPA-1292): the Start sheet gates the run; the HUD
        // keeps the score id and the End Game action lives in the Pause
        // sheet (pausable game, Snake precedent). The touch D-pad is the
        // shell DirectionPad dock — hidden on this fine-pointer viewport.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        await expect(page.locator('#evader-score')).toHaveText('0')

        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        await expect(page.locator('.std-dock')).toBeHidden()

        await page.keyboard.press('d')
        await page.keyboard.press('w')

        // Timer must move off its starting value after start.
        await expect(page.locator('#evader-time')).not.toHaveText('60s', {
            timeout: 5000,
        })

        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        const pauseSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="pause"]'
        )
        await expect(pauseSheet).toBeVisible()
        await pauseSheet.getByRole('button', { name: 'End Game' }).click()
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: "TIME'S UP!" })
        ).toBeVisible()
    })
})

test.describe('Snake', () => {
    test('starts, accepts arrow input, and restarts via the Pause sheet', async ({
        page,
    }) => {
        // Fake clock installed BEFORE navigation and paused before
        // Start: the run stays live-but-motionless until the Pause
        // click, so a stalled worker cannot let the snake reach a wall
        // between the direction assertion and the Pause click (which
        // would remove the running-only Pause button).
        await page.clock.install()
        await page.goto('/snake')
        await expectVisibleGameSurface(page, '#snake-container canvas')
        await expect(page.locator('#snake-score')).toHaveText('0')
        await page.clock.pauseAt(
            await page.evaluate(() => Date.now() + 600_000)
        )

        // The standard shell gates the run behind the mandatory Start
        // sheet (HPA-1293); Start closes the sheet and returns focus to the
        // board host (the button keeps its own display inside the closed
        // dialog, so the shared display:none helper does not apply here).
        const start = page.locator('#start-btn')
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(
            page.locator('dialog[data-game-sheet]')
        ).not.toHaveJSProperty('open', true)
        // Focus returns to the board host after the sheet closes; keys
        // pressed earlier still sit on the (focused) Start button and are
        // correctly bounced by the keyboard guard. Interval polling:
        // rAF-based polls stall under the paused fake clock.
        await page.waitForFunction(
            () => document.activeElement?.id === 'snake-container',
            undefined,
            { polling: 250 }
        )

        // With focus on the board host, arrows steer immediately (the
        // guard only skips button/anchor and dialog targets). Right is the
        // initial heading — a reverse press is ignored by the model, Down
        // is a legal turn. Advance exactly one controlled movement
        // window (the snake moves every 150ms of fake time), then check
        // the direction and click Pause WITHOUT advancing again.
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('ArrowDown')
        await page.clock.runFor(200)
        await page.waitForFunction(
            () => {
                const state = (
                    window as {
                        snakeGame?: {
                            getState: () => { direction: string }
                        }
                    }
                ).snakeGame?.getState()
                return state?.direction === 'down'
            },
            undefined,
            { polling: 250 }
        )

        // Restart lives in the Pause sheet and returns to the Start sheet
        // with the run idle (never auto-started).
        await page.getByRole('button', { name: 'Pause', exact: true }).click()
        await expect(page.locator('dialog[data-sheet="pause"]')).toBeVisible()
        await page.getByRole('button', { name: 'Restart' }).click()
        await expect(page.locator('dialog[data-sheet="start"]')).toBeVisible()
        // Run is idle again — unfreeze for the remaining assertions.
        await page.clock.resume()
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const state = (
                        window as {
                            snakeGame?: {
                                getState: () => {
                                    gameStarted: boolean
                                    score: number
                                }
                            }
                        }
                    ).snakeGame?.getState()
                    return state
                        ? { idle: !state.gameStarted, score: state.score }
                        : null
                })
            )
            .toEqual({ idle: true, score: 0 })

        // The SnakeScreen island mounts the game; the window.snakeGame
        // debug handle must exist after hydration (HPA-393).
        await expect
            .poll(() =>
                page.evaluate(() =>
                    Boolean((window as { snakeGame?: unknown }).snakeGame)
                )
            )
            .toBe(true)
    })
})

test.describe('Circuit Hacker', () => {
    test('renders, starts on the chosen difficulty, and can be stopped', async ({
        page,
    }) => {
        await page.goto('/circuit-hacker')
        // Standard shell (HPA-1293): the Start sheet opens over the board.
        // Pre-start the container id stays frozen but is empty — Circuit
        // Hacker sets PixiJS up inside start(), not at page load.
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        await expect(page.locator('#game-canvas-container')).toBeAttached()
        // Idle HUD: score 0, rotations 0, the default tier's full timer.
        await expect(page.locator('#circuit-hacker-score')).toHaveText('0')
        await expect(page.locator('#circuit-hacker-rotations')).toHaveText('0')
        await expect(page.locator('#circuit-hacker-time')).toHaveText('180s')
        // Segmented difficulty replaces the legacy select; Medium (7 × 7)
        // is the default.
        await expect(page.getByRole('radio', { name: '7 × 7' })).toBeChecked()

        // Smaller grid renders faster and exercises the segmented control;
        // the idle timer projection follows the selected tier (120s). The
        // radio input rides visually hidden in its segment label, so the
        // click goes through the visible label like a real user's.
        const easyRadio = page.getByRole('radio', {
            name: '5 × 5',
            exact: true,
        })
        await expect(easyRadio).toBeEnabled()
        await startSheet.getByText('5 × 5', { exact: true }).click()
        await expect(easyRadio).toBeChecked()
        await expect(page.locator('#circuit-hacker-time')).toHaveText('120s')

        // The Start button enables once the async initializer has mounted
        // (the island guards the pending async start itself).
        const startButton = page.locator('#start-btn')
        await expect(startButton).toBeEnabled()
        await startButton.click()
        await expect(startSheet).not.toBeVisible()
        // Canvas is created during start(); wait for it to appear.
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        // Timer ticks off the initial value (easy = 120s) once the loop
        // is running.
        await expect(page.locator('#circuit-hacker-time')).not.toHaveText(
            '120s',
            { timeout: 5000 }
        )

        // The manual stop survives as the title-row End run tool (only
        // visible while running — the shell's one intentional exception).
        const endRun = page.getByRole('button', { name: 'End run' })
        await expect(endRun).toBeVisible()

        // Manual stop fails the run with reason 'manual' → uniform Results.
        await endRun.click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        await expect(
            page.getByRole('heading', { level: 2, name: 'Game over' })
        ).toBeVisible()
        await expect(endRun).not.toBeVisible()
    })
})

test.describe('Satellite Sync', () => {
    /** Waits for the Start sheet, then clicks #start-btn ONCE: the button
     *  enables only when the async initializer has mounted, and the sheet
     *  closes when the actual start reports (the Circuit Hacker pilot
     *  pattern — a retry loop would wedge on a button that is
     *  mid-start disabled). The initial waits are generous: a cold Astro
     *  dev server compiles the route and hydrates the island lazily. */
    async function startSatelliteSyncWhenReady(page: Page): Promise<void> {
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible({ timeout: 15_000 })
        const startButton = page.locator('#start-btn')
        await expect(startButton).toBeEnabled({ timeout: 15_000 })
        await startButton.click()
        await expect(startSheet).not.toBeVisible({ timeout: 10_000 })
    }

    test('renders on the shell, starts, runs the timer, and End run returns to Start with zero POSTs', async ({
        page,
    }) => {
        let scoresRequests = 0
        await page.route('**/api/scores', async route => {
            scoresRequests += 1
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })
        await page.goto('/satellite-sync')
        // Standard shell (HPA-1292): the Start sheet opens over the board.
        // Pre-start the container id stays frozen but is empty — Satellite
        // Sync sets PixiJS up inside start(), not at page load.
        // Idle HUD: score 0, the level-1 budget, level 1, combo ×1 (the
        // SSR pass already renders it; hydration only opens the sheet).
        await expect(page.locator('#satellite-sync-score')).toHaveText('0')
        await expect(page.locator('#satellite-sync-time')).toHaveText('60s')
        await expect(page.locator('#satellite-sync-level')).toHaveText('1')
        await expect(page.locator('#satellite-sync-combo')).toHaveText('×1')
        await expect(page.locator('#game-canvas-container')).toBeAttached()

        await startSatelliteSyncWhenReady(page)
        // Canvas is created during start(); wait for it to appear.
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        // Timer ticks off the initial value once the loop is running.
        await expect(page.locator('#satellite-sync-time')).not.toHaveText(
            '60s',
            { timeout: 5000 }
        )

        // The manual stop survives as the title-row End run tool (only
        // visible while running — the shell's one intentional exception).
        const endRun = page.getByRole('button', { name: 'End run' })
        await expect(endRun).toBeVisible()

        // A manual stop never fires an end outcome and never submits:
        // the run returns straight to the Start sheet, zero POSTs.
        await endRun.click()
        await expect(page.locator('dialog[data-sheet="start"]')).toBeVisible()
        await expect(endRun).not.toBeVisible()
        expect(scoresRequests).toBe(0)
    })

    test('a zero-point timeout shows local Results with no save-status line and zero POSTs', async ({
        page,
    }) => {
        let scoresRequests = 0
        await page.route('**/api/scores', async route => {
            scoresRequests += 1
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })
        await page.goto('/satellite-sync')
        await startSatelliteSyncWhenReady(page)
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        // The level timer reads Date.now() on a 1s interval; skewing it
        // forward 55s expires level 1 without a fake-clock burst (a
        // clock.runFor burst renders 60s of PixiJS frames in one turn and
        // crashes the WebGL page).
        await page.evaluate(() => {
            const realNow = Date.now
            Date.now = () => realNow() + 55_000
        })
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible({ timeout: 10_000 })
        await expect(
            page.getByRole('heading', { level: 2, name: "TIME'S UP!" })
        ).toBeVisible()
        await expect(results.locator('.std-save-status')).toHaveCount(0)
        expect(scoresRequests).toBe(0)
    })

    test('an eligible timeout locks exactly one POST and settles Score saved', async ({
        page,
    }) => {
        let scoresRequests = 0
        await page.route('**/api/scores', async route => {
            scoresRequests += 1
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })
        await page.goto('/satellite-sync')
        await startSatelliteSyncWhenReady(page)
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        // Pre-aim satellite 0 at target 0 through the debug handle so the
        // keyboard path has a live snap candidate, then lock it (q
        // selects, Enter commits): the run carries a positive score.
        await page.evaluate(() => {
            const game = (
                window as Window & {
                    satelliteSyncGame?: {
                        getGame: () => {
                            update: (dt: number) => void
                            aimAtTarget: (
                                satId: string,
                                targetId: string
                            ) => unknown
                        } | null
                    }
                }
            ).satelliteSyncGame?.getGame()
            game?.update(0)
            game?.aimAtTarget('sat-0', 'target-0')
        })
        await page.keyboard.press('q')
        await page.keyboard.press('Enter')
        await expect(page.locator('#satellite-sync-score')).toHaveText('100')

        // Expire the level timer (see the zero-point test for the skew).
        await page.evaluate(() => {
            const realNow = Date.now
            Date.now = () => realNow() + 55_000
        })
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible({ timeout: 10_000 })
        await expect(results.locator('.std-save-status')).toHaveText(
            'Score saved'
        )
        await expect.poll(() => scoresRequests, { timeout: 10_000 }).toBe(1)
    })

    test('target-lock keys are blocked behind an open sheet', async ({
        page,
    }) => {
        await page.goto('/satellite-sync')
        await startSatelliteSyncWhenReady(page)
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        const lockedState = () =>
            page.evaluate(() => {
                const game = (
                    window as Window & {
                        satelliteSyncGame?: {
                            getGame: () => {
                                getState: () => {
                                    targets: { locked: boolean }[]
                                }
                            } | null
                        }
                    }
                ).satelliteSyncGame?.getGame()
                return game ? game.getState().targets[0].locked : null
            })

        // Pre-aim satellite 0 at target 0 through the debug handle so the
        // keyboard path has a live snap candidate.
        await page.evaluate(() => {
            const game = (
                window as Window & {
                    satelliteSyncGame?: {
                        getGame: () => {
                            update: (dt: number) => void
                            aimAtTarget: (
                                satId: string,
                                targetId: string
                            ) => unknown
                        } | null
                    }
                }
            ).satelliteSyncGame?.getGame()
            game?.update(0)
            game?.aimAtTarget('sat-0', 'target-0')
        })

        // Open Help over the live run: an open dialog owns the keyboard —
        // q/Enter must not select or lock beneath it.
        await page
            .locator('.std-tools')
            .getByRole('button', { name: 'How to play' })
            .click()
        const help = page.locator('dialog[data-sheet="help"]')
        await expect(help).toBeVisible()
        await page.keyboard.press('q')
        await page.keyboard.press('Enter')
        expect(await lockedState()).toBe(false)

        await help.getByRole('button', { name: 'Got it' }).click()
        await expect(help).not.toBeVisible()
        // Chrome restores focus to the dialog trigger asynchronously after
        // the close (overriding the shell's board-host return), so a
        // keyboard player returns to the board explicitly before playing.
        await page.evaluate(() =>
            (
                document.querySelector('.std-board-host') as HTMLElement | null
            )?.focus()
        )
        // Without the sheet the same keys lock the target.
        await page.keyboard.press('q')
        await page.keyboard.press('Enter')
        await expect.poll(() => lockedState()).toBe(true)
    })
})

test.describe('Ice Slide', () => {
    const DIRECTION_TO_KEY = {
        N: 'ArrowUp',
        E: 'ArrowRight',
        S: 'ArrowDown',
        W: 'ArrowLeft',
    } as const

    async function completeFrozenDaily(page: Page): Promise<void> {
        for (
            let stage = 0;
            stage < ICE_SLIDE_DAILY_2026_08_12_DIRECTIONS.length;
            stage++
        ) {
            for (const direction of ICE_SLIDE_DAILY_2026_08_12_DIRECTIONS[
                stage
            ]) {
                await page.keyboard.press(DIRECTION_TO_KEY[direction])
            }
            if (stage < ICE_SLIDE_DAILY_2026_08_12_DIRECTIONS.length - 1) {
                await expect(page.locator('#stage-clear-overlay')).toBeVisible()
                await page.locator('#stage-clear-continue-btn').click()
            }
        }
        await expect(page.locator('dialog[data-sheet="results"]')).toBeVisible()
    }

    /**
     * Override crypto.getRandomValues before navigation so each fresh
     * Expedition start draws the pinned 4-word seeds (first start = A, New
     * Expedition = B). Unrelated draws delegate to the native method, and
     * the expedition draw count is exposed for Retry Seed assertions.
     */
    async function installExpeditionCrypto(page: Page): Promise<void> {
        await page.addInitScript(
            (seeds: [number[], number[]]) => {
                const [seedA, seedB] = seeds
                const nativeGetRandomValues =
                    crypto.getRandomValues.bind(crypto)
                let expeditionCalls = 0
                crypto.getRandomValues = <
                    T extends ArrayBufferView<ArrayBuffer>,
                >(
                    array: T
                ): T => {
                    if (
                        array instanceof Uint32Array &&
                        array.length === 4 &&
                        (
                            array as unknown as {
                                __iceSlideExpeditionSeed?: boolean
                            }
                        ).__iceSlideExpeditionSeed === true
                    ) {
                        const words = expeditionCalls === 0 ? seedA : seedB
                        array.set(words)
                        expeditionCalls += 1
                        ;(
                            window as Window & {
                                __expeditionSeedCalls?: number
                            }
                        ).__expeditionSeedCalls = expeditionCalls
                        return array
                    }
                    return nativeGetRandomValues(array)
                }
            },
            [EXPEDITION_SEED_A_WORDS, EXPEDITION_SEED_B_WORDS] as [
                number[],
                number[],
            ]
        )
    }

    async function expeditionSeedCalls(page: Page): Promise<number> {
        return page.evaluate(() => {
            return (
                (window as Window & { __expeditionSeedCalls?: number })
                    .__expeditionSeedCalls ?? 0
            )
        })
    }

    async function expeditionRunKey(page: Page): Promise<string | null> {
        return page.evaluate(() => {
            const handle = (
                window as Window & {
                    iceSlideGame?: {
                        getGame: () => {
                            getState: () => { runKey: string }
                        } | null
                    }
                }
            ).iceSlideGame
            return handle?.getGame()?.getState().runKey ?? null
        })
    }

    async function expeditionState(page: Page): Promise<IceSlideState> {
        return page.evaluate(() => {
            const state = (
                window as Window & {
                    iceSlideGame?: {
                        getGame: () => {
                            getState: () => IceSlideState
                        } | null
                    }
                }
            ).iceSlideGame
                ?.getGame()
                ?.getState()
            if (!state) {
                throw new Error('Ice Slide game state is unavailable')
            }
            return state
        })
    }

    async function expeditionGameData(page: Page): Promise<IceSlideGameData> {
        return page.evaluate(() => {
            const data = (
                window as Window & {
                    iceSlideGame?: {
                        getGame: () => {
                            getGameData: () => IceSlideGameData
                        } | null
                    }
                }
            ).iceSlideGame
                ?.getGame()
                ?.getGameData()
            if (!data) {
                throw new Error('Ice Slide game data is unavailable')
            }
            return data
        })
    }

    async function pressRoute(
        page: Page,
        route: readonly Direction[]
    ): Promise<void> {
        for (const direction of route) {
            await page.keyboard.press(DIRECTION_TO_KEY[direction])
        }
    }

    /**
     * Start on the standard shell (HPA-1292): the Start button lives on
     * the mandatory Start sheet; the click closes the dialog once the run
     * is actually live. The button only enables after the async initializer
     * mount, so wait for that enabled state before the single click.
     */
    async function startIceSlideWhenReady(page: Page): Promise<void> {
        const startButton = page.locator('#start-btn')
        await expect(startButton).toBeEnabled({ timeout: 10000 })
        await startButton.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible({
            timeout: 5000,
        })
        // The shell returns focus to the board host after the sheet
        // closes; arrow input must never race a still-focused Start
        // button (the modal key guard would swallow it).
        await expect(page.locator('.std-board-host')).toBeFocused({
            timeout: 5000,
        })
    }

    /**
     * Start and wait for the canvas: the canvas only appears after the
     * async PixiJS setup, which is also what wires keyboard input. Input
     * sent before that is silently dropped, so tests that press keys (or
     * End a run) must wait for this signal first.
     */
    async function startExpeditionWhenReady(page: Page): Promise<void> {
        await startIceSlideWhenReady(page)
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')
    }

    async function reachExpeditionRouteChoiceAfterStage2(
        page: Page
    ): Promise<void> {
        await pressRoute(page, expeditionRouteAStage1)
        await expect(page.locator('#stage-clear-overlay')).toBeVisible()
        await page.locator('#stage-clear-continue-btn').click()
        await expect(page.locator('#expedition-stage-progress')).toContainText(
            'Stage 2 / 6'
        )

        await pressRoute(page, expeditionRouteAStage2)
        await expect(page.locator('#stage-clear-overlay')).toBeVisible()
        await page.locator('#stage-clear-continue-btn').click()
        await expect(
            page.locator('#expedition-route-choice-overlay')
        ).toBeVisible()
    }

    test('renders, starts, accepts a move, and can be ended', async ({
        page,
    }) => {
        await page.goto('/ice-slide')
        // Standard shell (HPA-1292): the Start sheet opens over the empty
        // board host; the canvas appears once the run starts.
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        await expect(page.locator('#game-canvas-container')).toBeAttached()
        await expect(page.locator('#ice-slide-score')).toHaveText('0')
        await expect(page.locator('#ice-slide-moves')).toHaveText('0')
        await expect(
            page.getByRole('radio', { name: 'Campaign' })
        ).toBeChecked()

        await startIceSlideWhenReady(page)
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        // ArrowDown clears First Frost in one slide.
        await page.keyboard.press('ArrowDown')
        await expect(page.locator('#ice-slide-level')).toHaveText('2', {
            timeout: 5000,
        })
        await expect(page.locator('#ice-slide-score')).not.toHaveText('0')

        // The manual stop survives as the title-row End run tool; a
        // scoring stop yields the uniform Results sheet.
        const endRun = page.getByRole('button', { name: 'End run' })
        await expect(endRun).toBeVisible()
        await endRun.click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        await expect(endRun).not.toBeVisible()
    })

    test('restores mode controls after ending a zero-score Campaign run', async ({
        page,
    }) => {
        await page.goto('/ice-slide')
        await expectIceSlideReadyAndIdle(page)
        await startIceSlideWhenReady(page)
        const endRun = page.getByRole('button', { name: 'End run' })
        await expect(endRun).toBeVisible()

        // A zero-score Campaign stop is local: back to the mandatory
        // Start sheet with the idle mode selection enabled.
        await endRun.click()
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        await expect(page.locator('dialog[data-sheet="results"]')).toHaveCount(
            0
        )

        const campaignSegment = page.getByRole('radio', { name: 'Campaign' })
        const dailySegment = page.getByRole('radio', { name: 'Daily' })
        await expect(campaignSegment).toBeEnabled()
        await expect(dailySegment).toBeEnabled()

        await startSheet.getByText('Daily', { exact: true }).click()
        await expect(dailySegment).toBeChecked()
    })

    test('preselects Daily and exposes objectives before the first move', async ({
        page,
    }) => {
        await page.clock.setFixedTime(new Date('2026-08-12T20:00:00Z'))
        await page.goto('/ice-slide?mode=daily')

        await expect(page.getByRole('radio', { name: 'Daily' })).toBeChecked()
        await startIceSlideWhenReady(page)
        await expect(page.locator('#daily-meta')).toBeVisible()
        await expect(page.locator('#daily-date')).toHaveText('2026-08-12')
        await expect(page.locator('#daily-stage-progress')).toHaveText(
            /1\s*\/\s*5/
        )
        await expect(page.locator('#daily-objective-clear')).toContainText(
            'Clear'
        )
        await expect(page.locator('#daily-objective-efficient')).toContainText(
            'Efficient'
        )
        await expect(page.locator('#daily-objective-bonus')).not.toHaveText('')
    })

    test('Play Again preserves Daily identity across rollover and Change Mode stays idle', async ({
        page,
    }) => {
        await page.clock.setFixedTime(new Date('2026-08-12T23:59:59Z'))
        await page.goto('/ice-slide?mode=daily')
        await startIceSlideWhenReady(page)
        await expect(page.locator('#daily-date')).toHaveText('2026-08-12')

        const endRun = page.getByRole('button', { name: 'End run' })
        const results = page.locator('dialog[data-sheet="results"]')
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await endRun.click()
        await expect(results).toBeVisible()

        // Same-run replay across the UTC rollover: Play Again retries the
        // captured run, so the date stays 2026-08-12.
        await page.clock.setFixedTime(new Date('2026-08-13T00:00:01Z'))
        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(startSheet).toBeVisible()
        await page.locator('#play-again-btn').click()
        await expect(page.locator('#daily-date')).toHaveText('2026-08-12')
        await expect(endRun).toBeVisible()

        // Change Mode: returning to Start from the replayed run leaves an
        // enabled three-way mode selection while idle.
        await endRun.click()
        await expect(results).toBeVisible()
        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(startSheet).toBeVisible()
        const modeInputs = page.locator('input[name="ice-slide-mode"]')
        await expect(modeInputs).toHaveCount(3)
        for (const name of ['Campaign', 'Daily', 'Expedition']) {
            await expect(page.getByRole('radio', { name })).toBeEnabled()
        }
        await expect(page.locator('#start-btn')).toBeEnabled()
        await expect(endRun).toHaveCount(0)
        await expect(page.locator('#play-again-btn')).toBeVisible()
        // Change Mode stays idle: selecting Campaign clears the same-run
        // replay offer (R22) and Start remains a fresh-run start.
        await startSheet.getByText('Campaign', { exact: true }).click()
        await expect(
            page.getByRole('radio', { name: 'Campaign' })
        ).toBeChecked()
        await expect(page.locator('#play-again-btn')).toHaveCount(0)
        await expect(page.locator('#start-btn')).toBeEnabled()
        await expect(endRun).toHaveCount(0)
    })

    test('falls back to Campaign for an unknown mode query', async ({
        page,
    }) => {
        await page.goto('/ice-slide?mode=not-a-mode')

        await expectIceSlideReadyAndIdle(page)
        await expect(
            page.getByRole('radio', { name: 'Campaign' })
        ).toBeChecked()
        await expect(page.locator('#start-btn')).toBeEnabled()
        await expect(page.getByRole('button', { name: 'End run' })).toHaveCount(
            0
        )
    })

    test('preselects Expedition from the query and stays idle until Start', async ({
        page,
    }) => {
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')

        await expectIceSlideReadyAndIdle(page)
        await expect(
            page.getByRole('radio', { name: 'Expedition' })
        ).toBeChecked()
        await expect(
            page.getByRole('radio', { name: 'Campaign' })
        ).not.toBeChecked()
        await expect(page.locator('#start-btn')).toBeEnabled()
        await expect(page.locator('#expedition-meta')).toHaveClass(/hidden/)
        // Preselection alone must not draw an Expedition seed.
        await expect(await expeditionSeedCalls(page)).toBe(0)
        // The Daily ranking only lives in Records (HPA-1292): opening it
        // for a non-Daily context keeps the panel hidden. The Start sheet
        // is open, so its own Records action opens it (the title-row tool
        // is inert behind the modal).
        await page
            .locator('dialog[data-sheet="start"]')
            .getByRole('button', { name: 'Records' })
            .click()
        const records = page.locator('dialog[data-sheet="records"]')
        await expect(records).toBeVisible()
        await expect(page.locator('#daily-leaderboard')).toHaveClass(/hidden/)
    })

    test('Expedition Start shows meta, six stages, Stage 1 EASY, and hides the Daily leaderboard', async ({
        page,
    }) => {
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)

        await expect(page.locator('#expedition-meta')).toBeVisible()
        await expect(page.locator('#expedition-seed')).toHaveText(
            EXPEDITION_SEED_A_HEX
        )
        expect(await expeditionRunKey(page)).toBe(expeditionSeedARun.runKey)
        await expect(page.locator('#expedition-stage-progress')).toContainText(
            'Stage 1 / 6'
        )
        // The tier suffix only appears after the run's HUD sync.
        await expect(page.locator('#expedition-stage-progress')).toContainText(
            'EASY'
        )
        // The Daily ranking only lives in Records; a non-Daily run keeps
        // it hidden even with the sheet open over live play.
        await page
            .locator('.std-tools')
            .getByRole('button', { name: 'Records' })
            .click()
        const records = page.locator('dialog[data-sheet="records"]')
        await expect(records).toBeVisible()
        await expect(page.locator('#daily-leaderboard')).toHaveClass(/hidden/)
        await records.getByRole('button', { name: 'Back' }).click()
        await expect(
            page.getByRole('button', { name: 'End run' })
        ).toBeVisible()
    })

    test('immediate Expedition End shows a local summary, sends no score, and labels Play Again as Retry Seed', async ({
        page,
    }) => {
        let scoresRequests = 0
        await page.route('**/api/scores', async route => {
            scoresRequests += 1
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)

        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        // R21: the run summary is Results-sheet content, not in-board
        // markup hidden behind the mandatory modal.
        const summary = results.locator('#expedition-summary')
        await expect(summary).toBeVisible()
        await expect(results.locator('#expedition-summary-seed')).toHaveText(
            EXPEDITION_SEED_A_HEX
        )
        await expect(
            results.locator('#expedition-summary-progress')
        ).toHaveText('0 / 6 stages')
        await expect(results.locator('#expedition-summary-stars')).toHaveText(
            '0 / 18 stars'
        )
        // Return to Start: the same-run replay is labelled Retry Seed.
        await results.getByRole('button', { name: 'Play again' }).click()
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        await expect(page.locator('#play-again-btn')).toHaveText('Retry Seed')
        expect(scoresRequests).toBe(0)
    })

    test('Retry Seed preserves the seed and run key without a new crypto draw', async ({
        page,
    }) => {
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)
        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        // R21: the summary lives inside the Results sheet — capture the
        // run identity while the finished run's Results are up.
        const seedBefore = await results
            .locator('#expedition-summary-seed')
            .textContent()
        const runKeyBefore = await expeditionRunKey(page)
        expect(await expeditionSeedCalls(page)).toBe(1)

        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(page.locator('#play-again-btn')).toHaveText('Retry Seed')

        await page.locator('#play-again-btn').click()
        await expect(
            page.getByRole('button', { name: 'End run' })
        ).toBeVisible()
        await expect(page.locator('#expedition-seed')).toHaveText(
            EXPEDITION_SEED_A_HEX
        )
        const seedAfter = await page.locator('#expedition-seed').textContent()
        const runKeyAfter = await expeditionRunKey(page)
        expect(seedAfter).toBe(seedBefore)
        expect(runKeyAfter).toBe(runKeyBefore)
        // Retry Seed replays the same run; it must not draw a second seed.
        expect(await expeditionSeedCalls(page)).toBe(1)
    })

    test('New Expedition starts a fresh run with a new seed and run key', async ({
        page,
    }) => {
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)
        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()

        // Back to Start with the Expedition selection retained, then the
        // named fresh-seed action (R22) draws a new seed.
        await results.getByRole('button', { name: 'Play again' }).click()
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        await page.locator('#new-expedition-btn').click()
        await expect(
            page.getByRole('button', { name: 'End run' })
        ).toBeVisible()
        await expect(page.locator('#expedition-seed')).toHaveText(
            EXPEDITION_SEED_B_HEX
        )
        expect(await expeditionRunKey(page)).toBe(expeditionSeedBRun.runKey)
        expect(await expeditionSeedCalls(page)).toBe(2)
        // The Daily ranking stays hidden in Records for the fresh run.
        await page
            .locator('.std-tools')
            .getByRole('button', { name: 'Records' })
            .click()
        await expect(page.locator('#daily-leaderboard')).toHaveClass(/hidden/)
    })

    test('Change Mode returns to an enabled SegmentedOption', async ({
        page,
    }) => {
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)
        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()

        await results.getByRole('button', { name: 'Play again' }).click()
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        const modeInputs = page.locator('input[name="ice-slide-mode"]')
        await expect(modeInputs).toHaveCount(3)
        for (const name of ['Campaign', 'Daily', 'Expedition']) {
            await expect(page.getByRole('radio', { name })).toBeEnabled()
        }
        await expect(page.locator('#start-btn')).toBeEnabled()
        await expect(page.getByRole('button', { name: 'End run' })).toHaveCount(
            0
        )
        await expect(page.locator('#expedition-meta')).toHaveClass(/hidden/)
        // R22: the finished Expedition offers the named same-run/fresh
        // actions alongside the mode selector...
        await expect(page.locator('#play-again-btn')).toHaveText('Retry Seed')
        await expect(page.locator('#new-expedition-btn')).toBeVisible()
        // ...and Change Mode (selecting Daily) clears the replay offer —
        // Start begins a fresh run in the newly selected mode.
        await startSheet.getByText('Daily', { exact: true }).click()
        await expect(page.getByRole('radio', { name: 'Daily' })).toBeChecked()
        await expect(page.locator('#play-again-btn')).toHaveCount(0)
        await expect(page.locator('#new-expedition-btn')).toHaveCount(0)
        await expect(page.locator('#start-btn')).toBeEnabled()
    })

    test('submits a positive partial Expedition run without a competition key', async ({
        page,
    }) => {
        let scoresBody: Record<string, unknown> = {}
        let scoresRequests = 0
        await page.route('**/api/scores', async route => {
            scoresRequests += 1
            scoresBody = JSON.parse(route.request().postData() ?? '{}')
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)

        // Clear stage 1 (non-final), Continue, then End on stage 2.
        await pressRoute(page, expeditionRouteAStage1)
        await expect(page.locator('#stage-clear-overlay')).toBeVisible()
        await page.locator('#stage-clear-continue-btn').click()
        await expect(page.locator('#expedition-stage-progress')).toContainText(
            'Stage 2 / 6'
        )

        await page.getByRole('button', { name: 'End run' }).click()
        await expect(page.locator('dialog[data-sheet="results"]')).toBeVisible()
        await expect.poll(() => scoresRequests, { timeout: 10_000 }).toBe(1)
        expect(scoresBody).toMatchObject({
            context: {
                mode: 'expedition',
                rulesetVersion: 2,
            },
            gameData: {
                mode: 'expedition',
                solved: false,
                levelsCleared: expect.any(Number),
            },
        })
        expect(scoresBody.score).toBeGreaterThan(0)
        expect(
            (scoresBody.context as { competitionKey?: unknown }).competitionKey
        ).toBeUndefined()
    })

    test('submits a positive partial Campaign run with no score context', async ({
        page,
    }) => {
        let scoresBody: Record<string, unknown> = {}
        let scoresRequests = 0
        await page.route('**/api/scores', async route => {
            scoresRequests += 1
            scoresBody = JSON.parse(route.request().postData() ?? '{}')
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })
        await page.goto('/ice-slide')
        await startIceSlideWhenReady(page)
        // Keyboard input attaches after the async canvas setup.
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        // ArrowDown clears First Frost in one slide; end on stage 2.
        await page.keyboard.press('ArrowDown')
        await expect(page.locator('#ice-slide-level')).toHaveText('2', {
            timeout: 5000,
        })
        await page.getByRole('button', { name: 'End run' }).click()
        await expect(page.locator('dialog[data-sheet="results"]')).toBeVisible()

        await expect.poll(() => scoresRequests, { timeout: 10_000 }).toBe(1)
        expect(scoresBody.score).toBeGreaterThan(0)
        expect(scoresBody.context).toBeUndefined()
        expect(scoresBody).toMatchObject({
            gameId: 'ice_slide',
            gameData: { mode: 'campaign', solved: false },
        })
    })

    test('locks input after a non-final Expedition clear until Continue', async ({
        page,
    }) => {
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)

        await pressRoute(page, expeditionRouteAStage1)
        await expect(page.locator('#stage-clear-overlay')).toBeVisible()
        const movesAfterClear = await page
            .locator('#ice-slide-moves')
            .textContent()

        // Stage-clear holds input: arrow keys must not change the run.
        await page.keyboard.press('ArrowUp')
        await page.keyboard.press('ArrowRight')
        await expect(page.locator('#ice-slide-moves')).toHaveText(
            movesAfterClear ?? '0'
        )
        await expect(page.locator('#stage-clear-overlay')).toBeVisible()

        await page.locator('#stage-clear-continue-btn').click()
        await expect(page.locator('#expedition-stage-progress')).toContainText(
            'Stage 2 / 6'
        )
        // The next stage accepts movement again.
        await pressRoute(page, expeditionRouteAStage2.slice(0, 1))
        await expect(page.locator('#ice-slide-moves')).not.toHaveText(
            movesAfterClear ?? '0'
        )
    })

    test('keeps both Expedition route choices readable on a 390px phone', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)
        await reachExpeditionRouteChoiceAfterStage2(page)

        for (const selector of [
            '#expedition-safe-btn',
            '#expedition-risk-btn',
        ]) {
            const metrics = await page.locator(selector).evaluate(button => {
                const label = button.querySelector('span')
                if (!label) {
                    throw new Error('route choice label missing')
                }
                const style = getComputedStyle(button)
                const availableWidth =
                    button.clientWidth -
                    parseFloat(style.paddingLeft) -
                    parseFloat(style.paddingRight)
                const labelRect = label.getBoundingClientRect()
                const buttonRect = button.getBoundingClientRect()
                return {
                    availableWidth,
                    labelWidth: labelRect.width,
                    labelScrollWidth: label.scrollWidth,
                    labelHeight: labelRect.height,
                    buttonHeight: buttonRect.height,
                }
            })
            expect(metrics.labelWidth).toBeLessThanOrEqual(
                metrics.availableWidth + 1
            )
            expect(metrics.labelScrollWidth).toBeLessThanOrEqual(
                metrics.availableWidth + 1
            )
            expect(metrics.labelHeight).toBeLessThanOrEqual(
                metrics.buttonHeight + 1
            )
        }
    })

    test('covers the Safe route and browser Undo state', async ({ page }) => {
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)

        await reachExpeditionRouteChoiceAfterStage2(page)
        const movesBeforeChoice = await page
            .locator('#ice-slide-moves')
            .textContent()
        await page.keyboard.press('ArrowUp')
        await expect(page.locator('#ice-slide-moves')).toHaveText(
            movesBeforeChoice ?? '0'
        )

        await page.locator('#expedition-safe-btn').click()
        await expect(
            page.locator('#expedition-route-choice-overlay')
        ).toHaveClass(/hidden/)

        const beforeMove = await expeditionState(page)
        expect(beforeMove.levelIndex).toBe(2)
        expect(beforeMove.status).toBe('playing')
        expect(expeditionRouteAStage3.length).toBeGreaterThan(1)

        await pressRoute(page, expeditionRouteAStage3.slice(0, 1))
        const afterMove = await expeditionState(page)
        expect(afterMove.levelIndex).toBe(beforeMove.levelIndex)
        expect(afterMove.status).toBe('playing')
        expect(afterMove.player).not.toEqual(beforeMove.player)
        expect(afterMove.moves).toBe(beforeMove.moves + 1)
        await expect(page.locator('#expedition-undo-btn')).toBeEnabled()

        await page.locator('#expedition-undo-btn').click()
        const afterUndo = await expeditionState(page)
        expect(afterUndo.player).toEqual(beforeMove.player)
        expect(afterUndo.grid).toEqual(beforeMove.grid)
        expect(afterUndo.moves).toBe(afterMove.moves)
        expect(afterUndo.undoChargesAvailable).toBe(0)
        expect(afterUndo.undoChargesUsed).toBe(1)
        await expect(page.locator('#ice-slide-moves')).toHaveText(
            String(afterMove.moves)
        )
        await expect(page.locator('#expedition-undo-btn')).toHaveText(
            'Undo (0)'
        )
        await expect(page.locator('#expedition-undo-btn')).toBeDisabled()
    })

    test('replays the Risk route deterministically on Retry Seed', async ({
        page,
    }) => {
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startExpeditionWhenReady(page)
        const seedBefore =
            (await page.locator('#expedition-seed').textContent()) ?? ''

        await reachExpeditionRouteChoiceAfterStage2(page)
        await page.locator('#expedition-risk-btn').click()
        const firstRiskData = await expeditionGameData(page)
        expect(firstRiskData.routeChoices).toEqual(['risky'])
        expect(firstRiskData.stageObjectiveIds[2]).toHaveLength(2)
        expect(firstRiskData.stageScoreMultipliersBps[2]).toBe(
            ICE_SLIDE_EXPEDITION_RISK_MULTIPLIER_BPS
        )
        const firstRiskSignature = firstRiskData.stageSignatures[2]
        const firstRiskObjectives = firstRiskData.stageObjectiveIds[2]

        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(page.locator('#play-again-btn')).toHaveText('Retry Seed')
        await page.locator('#play-again-btn').click()
        await expect(
            page.getByRole('button', { name: 'End run' })
        ).toBeVisible()
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')
        await expect(page.locator('#expedition-seed')).toHaveText(seedBefore)

        await reachExpeditionRouteChoiceAfterStage2(page)
        const beforeReplayChoice = await expeditionGameData(page)
        expect(beforeReplayChoice.routeChoices).toEqual([])

        await page.locator('#expedition-risk-btn').click()
        const replayedRiskData = await expeditionGameData(page)
        expect(replayedRiskData.routeChoices).toEqual(['risky'])
        expect(replayedRiskData.stageObjectiveIds[2]).toEqual(
            firstRiskObjectives
        )
        expect(replayedRiskData.stageSignatures[2]).toBe(firstRiskSignature)
        expect(replayedRiskData.stageScoreMultipliersBps[2]).toBe(
            ICE_SLIDE_EXPEDITION_RISK_MULTIPLIER_BPS
        )
    })

    for (const mode of ['campaign', 'daily'] as const) {
        test(`${mode} does not expose Expedition route choices or Undo`, async ({
            page,
        }) => {
            await page.goto(`/ice-slide?mode=${mode}`)
            await startIceSlideWhenReady(page)
            await expect(
                page.locator('#expedition-route-choice-overlay')
            ).toHaveClass(/hidden/)
            await expect(page.locator('#expedition-meta')).toHaveClass(/hidden/)
            await expect(page.locator('#expedition-undo-btn')).toBeHidden()
        })
    }

    test('loads the active Daily ranking in Records with the empty + signed-out states', async ({
        page,
    }) => {
        await page.clock.setFixedTime(new Date('2026-08-12T20:00:00Z'))
        await page.route('**/api/leaderboard?*', async route => {
            // The Records sheet's own generic leaderboard fetch may
            // interleave with the ranking child's scoped fetch; the scoped
            // key contract is pinned by the 'refreshes the Daily ranking'
            // journey — here only the child's states matter.
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    gameId: 'ice_slide',
                    gameName: 'Ice Slide',
                    viewerAuthenticated: false,
                    leaderboard: [],
                }),
            })
        })

        await page.goto('/ice-slide?mode=daily')

        // The ranking lives in the Records sheet now: open it first — the
        // mandatory Start sheet is up, so use its Records action.
        await page
            .locator('dialog[data-sheet="start"]')
            .getByRole('button', { name: 'Records' })
            .click()
        const records = page.locator('dialog[data-sheet="records"]')
        await expect(records).toBeVisible()
        await expect(page.locator('#daily-leaderboard-empty')).toBeVisible()
        await expect(
            page.locator('#daily-leaderboard-signed-out')
        ).toBeVisible()
    })

    test('renders a ranked Daily row and highlights the viewer', async ({
        page,
    }) => {
        await page.clock.setFixedTime(new Date('2026-08-12T20:00:00Z'))
        await page.route('**/api/leaderboard?*', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    gameId: 'ice_slide',
                    gameName: 'Ice Slide',
                    viewerAuthenticated: true,
                    leaderboard: [
                        {
                            rank: 1,
                            name: 'Pilot',
                            score: 4321,
                            elapsedSeconds: 87,
                            totalMoves: 31,
                            isCurrentUser: true,
                        },
                    ],
                }),
            })
        })

        await page.goto('/ice-slide?mode=daily')

        await page
            .locator('dialog[data-sheet="start"]')
            .getByRole('button', { name: 'Records' })
            .click()
        const rows = page.locator('#daily-leaderboard-rows')
        await expect(rows).toBeVisible()
        const rowText = (await rows.textContent()) ?? ''
        expect(rowText).toContain('#1')
        expect(rowText).toContain('Pilot')
        expect(rowText).toContain('4,321')
        expect(rowText).toContain('1:27')
        expect(rowText).toContain('31')
        expect(rowText).toContain('YOU')
    })

    test('shows unavailable for a leaderboard failure without blocking Daily play', async ({
        page,
    }) => {
        await page.clock.setFixedTime(new Date('2026-08-12T20:00:00Z'))
        await page.route('**/api/leaderboard?*', route =>
            route.fulfill({
                status: 503,
                contentType: 'application/json',
                body: JSON.stringify({
                    error: 'Scoped leaderboard is unavailable',
                    code: 'SCOPED_LEADERBOARD_UNAVAILABLE',
                }),
            })
        )

        await page.goto('/ice-slide?mode=daily')

        await page
            .locator('dialog[data-sheet="start"]')
            .getByRole('button', { name: 'Records' })
            .click()
        const records = page.locator('dialog[data-sheet="records"]')
        await expect(
            page.locator('#daily-leaderboard-unavailable')
        ).toBeVisible()
        await records.getByRole('button', { name: 'Back' }).click()
        await startIceSlideWhenReady(page)
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')
        await expect(
            page.getByRole('button', { name: 'End run' })
        ).toBeVisible()
        await expect(page.locator('#game-error')).toHaveClass(/hidden/)
    })

    test('refreshes the Daily ranking on a successful submit using the captured key', async ({
        page,
    }) => {
        await page.clock.setFixedTime(new Date('2026-08-12T20:00:00Z'))
        const leaderboardRequests: string[] = []
        await page.route('**/api/leaderboard?*', route => {
            leaderboardRequests.push(route.request().url())
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    gameId: 'ice_slide',
                    gameName: 'Ice Slide',
                    viewerAuthenticated: false,
                    leaderboard: [],
                }),
            })
        })
        let scoresBody: Record<string, unknown> = {}
        await page.route('**/api/scores', async route => {
            scoresBody = JSON.parse(route.request().postData() ?? '{}')
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })

        await page.goto('/ice-slide?mode=daily')
        await startIceSlideWhenReady(page)
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')

        await completeFrozenDaily(page)

        await expect
            .poll(() => Object.keys(scoresBody), { timeout: 10_000 })
            .not.toHaveLength(0)
        expect(scoresBody).toMatchObject({
            context: {
                mode: 'daily',
                competitionKey: 'ice-slide:daily:2026-08-12:g1:r1',
                rulesetVersion: 1,
            },
        })
        expect((scoresBody.gameData as { solved?: boolean }).solved).toBe(true)

        // Opening Records mounts the ranking child, which loads the
        // finished run's CAPTURED competition key (same key the score
        // POST carried — Daily identity survives a rollover boundary).
        // The save settles while Results is open; the settlement reload
        // (an already-mounted child refreshes on it) happens before the
        // sheet mounts, so the scoped fetch below is the single captured-
        // key load.
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results.locator('.std-save-status')).toHaveText(
            'Score saved'
        )
        // A completed Daily run's stars summary is visible INSIDE the
        // Results sheet (R21) — same contract as the Expedition summary.
        const dailyStars = results.locator('#run-final-stage-result')
        await expect(dailyStars).toBeVisible()
        await expect(dailyStars).toContainText('Daily stars')
        await results.getByRole('button', { name: 'Records' }).click()
        // The child's scoped fetch uses the CAPTURED run key — the same
        // one the score POST carried (the sheet's own generic leaderboard
        // fetch may interleave; the scoped key proves the ranking follows
        // the finished Daily run, not a re-derived active-day key).
        await expect
            .poll(
                () =>
                    leaderboardRequests.filter(url =>
                        url.includes('competitionKey=')
                    ),
                { timeout: 10_000 }
            )
            .not.toHaveLength(0)
        expect(
            leaderboardRequests.filter(url => url.includes('competitionKey='))
        ).toHaveLength(1)
        expect(
            leaderboardRequests.find(url => url.includes('competitionKey='))
        ).toContain('competitionKey=ice-slide%3Adaily%3A2026-08-12%3Ag1%3Ar1')
    })

    test('suppresses a delayed leaderboard response after switching to Campaign', async ({
        page,
    }) => {
        await page.clock.setFixedTime(new Date('2026-08-12T20:00:00Z'))
        let releaseDaily: () => void = () => undefined
        const dailyGate = new Promise<void>(resolve => {
            releaseDaily = resolve
        })
        let dailyRequests = 0
        await page.route('**/api/leaderboard?*', async route => {
            const url = new URL(route.request().url())
            if (url.searchParams.get('mode') === 'daily') {
                dailyRequests += 1
                await dailyGate
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        gameId: 'ice_slide',
                        gameName: 'Ice Slide',
                        viewerAuthenticated: false,
                        leaderboard: [
                            {
                                rank: 1,
                                name: 'Stale Daily Pilot',
                                username: null,
                                image: null,
                                score: 4321,
                                created_at: '2026-08-12T20:00:00.000Z',
                                mode: 'daily',
                                competitionKey:
                                    'ice-slide:daily:2026-08-12:g1:r1',
                                rulesetVersion: 1,
                                elapsedSeconds: 87,
                                totalMoves: 31,
                                isCurrentUser: false,
                            },
                        ],
                    }),
                })
                return
            }

            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    gameId: 'ice_slide',
                    gameName: 'Ice Slide',
                    leaderboard: [
                        {
                            rank: 1,
                            name: 'Campaign Pilot',
                            username: null,
                            score: 1234,
                            created_at: '2026-08-12T20:00:00.000Z',
                            image: null,
                        },
                    ],
                }),
            })
        })

        await page.goto('/ice-slide?mode=daily')
        await page
            .locator('dialog[data-sheet="start"]')
            .getByRole('button', { name: 'Records' })
            .click()
        const records = page.locator('dialog[data-sheet="records"]')
        await expect(records).toBeVisible()
        await expect.poll(() => dailyRequests, { timeout: 10_000 }).toBe(1)

        // Leave Records; the pending response must not populate anything
        // after the sheet closed.
        await records.getByRole('button', { name: 'Back' }).click()
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        // Switch the idle mode selection to Campaign.
        await startSheet.getByText('Campaign', { exact: true }).click()

        // Re-open Records: the non-Daily context keeps the ranking hidden,
        // and the resolved stale response must not fill it either.
        await startSheet.getByRole('button', { name: 'Records' }).click()
        await expect(page.locator('#daily-leaderboard')).toHaveClass(/hidden/)
        const dailyResponse = page.waitForResponse(response => {
            const url = new URL(response.url())
            return (
                url.pathname === '/api/leaderboard' &&
                url.searchParams.get('mode') === 'daily'
            )
        })
        releaseDaily()
        await (await dailyResponse).finished()
        const campaignRows = records.locator('.std-rows')
        await expect(campaignRows).toContainText('Campaign Pilot')
        await expect(campaignRows).not.toContainText('Stale Daily Pilot')
        await expect(page.locator('#daily-leaderboard')).toHaveClass(/hidden/)
        await expect(page.locator('#daily-leaderboard-rows')).toBeEmpty()
    })
})

test.describe('Mine Grid', () => {
    test('starts on Easy and exercises flag, reveal, and the run end', async ({
        page,
    }) => {
        await page.goto('/mine-grid')
        await expect(page.locator('#mine-grid-board')).toBeVisible()

        // The standard shell gates the run behind the mandatory Start
        // sheet; difficulty is its segmented option (HPA-1293). The radio
        // itself rides visually hidden inside its segment label, so the
        // click goes through the visible label like a real user's.
        const easy = page.getByRole('radio', { name: 'Easy' })
        await expect(easy).toBeEnabled({ timeout: 15000 })
        await page.getByText('Easy · 8×8').click()
        await expect(easy).toBeChecked()
        // The preset swap is visible in the HUD denominators
        // (Easy = 8×8, 8 mines, 56 safe cells).
        await expect(page.locator('#mine-grid-flags')).toHaveText('0/8')
        await expect(page.locator('#mine-grid-safe')).toHaveText('0/56')

        const start = page.locator('#start-btn')
        await expect(start).toBeEnabled()
        await start.click()
        await expect(
            page.locator('dialog[data-game-sheet]')
        ).not.toHaveJSProperty('open', true)

        // Dock (touch AND desktop): flag one cell, then switch back to
        // Reveal; right-click would flag regardless of the mode.
        await page.getByRole('button', { name: 'Flag', exact: true }).click()
        await page
            .locator('#mine-grid-board .mine-grid-cell[data-state="hidden"]')
            .first()
            .click()
        await expect(
            page.locator(
                '#mine-grid-board .mine-grid-cell[data-state="flagged"]'
            )
        ).toHaveCount(1)

        await page.getByRole('button', { name: 'Reveal', exact: true }).click()
        // Reveal until the run ends: a detonation or the full clear both
        // open the mandatory Results sheet (no reset tool on the shell).
        const results = page.locator('dialog[data-sheet="results"]')
        for (let click = 0; click < 56; click++) {
            if (await results.isVisible()) {
                break
            }
            const hidden = page.locator(
                '#mine-grid-board .mine-grid-cell[data-state="hidden"]'
            )
            if ((await hidden.count()) === 0) {
                break
            }
            await hidden.first().click()
            // A detonating/clearing click ends the run in the model
            // synchronously, but the Results dialog opens in a later
            // React render — sampling visibility alone can miss that
            // window and click again under the opening modal. Stop on
            // the terminal state instead; the awaited visibility check
            // below then waits for the dialog itself.
            const isGameOver = await page.evaluate(() => {
                const handle = (
                    window as unknown as {
                        mineGridGame?: {
                            getState?: () => { isGameOver?: boolean }
                        }
                    }
                ).mineGridGame
                return handle?.getState?.().isGameOver === true
            })
            if (isGameOver) {
                break
            }
        }
        await expect(results).toBeVisible()
    })
})

test.describe('Pattern Pulse', () => {
    test('completes one random sequence and accepts a numeric shortcut', async ({
        page,
    }: {
        page: Page
    }) => {
        await page.goto('/pattern-pulse')
        await expect(page.locator('#pattern-pulse-board')).toBeVisible()

        // Standard shell (HPA-1292): the Start sheet gates the run; the
        // HUD carries the shell stat ids and the status line stays live.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        await expect(page.locator('#pattern-pulse-length')).toHaveText('3')
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()

        const readState = () =>
            page.evaluate(() => {
                const handle = (
                    window as Window & {
                        patternPulseGame?: {
                            getState: () => {
                                phase: string
                                sequence: number[]
                                inputIndex: number
                            }
                        }
                    }
                ).patternPulseGame
                if (!handle) {
                    throw new Error('Pattern Pulse debug handle not ready')
                }
                return handle.getState()
            })

        await expect.poll(async () => (await readState()).phase).toBe('input')
        const first = (await readState()).sequence
        for (const pad of first) {
            await page.locator(`[data-pattern-pad="${pad}"]`).click()
        }
        await expect(page.locator('#pattern-pulse-score')).not.toHaveText('0')
        await expect(page.locator('#pattern-pulse-length')).toHaveText('4')

        await expect.poll(async () => (await readState()).phase).toBe('input')
        const second = (await readState()).sequence
        // The pad clicks leave focus on a pad button; the pad carries the
        // data-game-key-passthrough marker, so the numeric shortcut must
        // reach the game WITH the pad still focused (no blurring).
        await page.keyboard.press(String(second[0] + 1))
        await expect.poll(async () => (await readState()).inputIndex).toBe(1)

        // Reset through the debug handle (the shell has no mid-run reset
        // button): back to idle READY with the initial 3-pad sequence.
        await page.evaluate(() =>
            (
                window as Window & {
                    patternPulseGame?: { restart: () => void }
                }
            ).patternPulseGame?.restart()
        )
        await expect(page.locator('#pattern-status')).toHaveText('READY')
        await expect(page.locator('#pattern-pulse-length')).toHaveText('3')
    })
})

test.describe('Potion Sorter', () => {
    // Authored Easy preset, bottom→top per tube (levels.ts easy).
    const EASY_INITIAL_TUBES = [
        ['cyan', 'magenta', 'amber', 'cyan'],
        ['magenta', 'amber', 'cyan', 'magenta'],
        ['amber', 'cyan', 'magenta', 'amber'],
        [],
        [],
    ]

    // The renderer keeps .potion-layer spans in tube-array order (index 0
    // renders at the bottom), so DOM order reads bottom→top per tube. Static
    // placeholder spans beyond a tube's fill are [hidden] and excluded.
    const readBoard = (page: Page) =>
        page.evaluate(() =>
            Array.from(
                document.querySelectorAll(
                    '#potion-sorter-board [data-tube-index]:not([hidden])'
                )
            ).map(tube =>
                Array.from(
                    tube.querySelectorAll('.potion-layer:not([hidden])')
                ).map(layer => layer.getAttribute('data-liquid') ?? '')
            )
        )

    // Difficulty is the Start sheet's segmented option (HPA-1292 shell):
    // the radio rides visually hidden inside its segment label, so the
    // click goes through the visible label; retry until init resolves.
    const selectDifficulty = async (page: Page, label: string) => {
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(async () => {
            await startSheet.getByText(label, { exact: true }).click()
            await expect(page.getByRole('radio', { name: label })).toBeChecked({
                timeout: 500,
            })
        }).toPass({ timeout: 10000 })
    }

    // Shell route: the run starts through the mandatory Start sheet; the
    // sheet dialog closes once the run is live.
    const startWhenReady = async (page: Page) => {
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(async () => {
            const start = startSheet.getByRole('button', { name: 'Start' })
            await expect(start).toBeEnabled({ timeout: 500 })
            await start.click()
            await expect(startSheet).not.toBeVisible({ timeout: 500 })
        }).toPass({ timeout: 10000 })
    }

    // The dock Undo replaces the legacy #undo-btn.
    const undoButton = (page: Page) =>
        page.getByRole('button', { name: 'Undo last pour' })

    test('Easy pour+undo restores the board, debug-handle restart idles, solve shows Results, Play Again resets', async ({
        page,
    }) => {
        await page.goto('/potion-sorter')
        await expect(page.locator('#potion-sorter-board')).toBeVisible()
        await selectDifficulty(page, 'Easy')

        await startWhenReady(page)

        // One pour, then undo it: moves stay cumulative, board restores.
        await page.locator('[data-tube-index="0"]').click()
        await page.locator('[data-tube-index="3"]').click()
        await undoButton(page).click()
        await expect(page.locator('#potion-sorter-moves')).toHaveText('1')
        await expect(page.locator('#potion-sorter-undos')).toHaveText('1')
        expect(await readBoard(page)).toEqual(EASY_INITIAL_TUBES)

        // Reset through the debug handle (the shell has no mid-run reset
        // tool): the session reconciles to idle and the Start sheet reopens
        // with the exact Easy duration showing.
        await page.evaluate(() =>
            (
                window as Window & {
                    potionSorterGame?: { restart: () => void }
                }
            ).potionSorterGame?.restart()
        )
        await expect(page.locator('#potion-sorter-moves')).toHaveText('0')
        await expect(page.locator('#potion-sorter-undos')).toHaveText('0')
        await expect(page.locator('#potion-sorter-time')).toHaveText('03:00')

        // The authored Easy preset solves in exactly these 10 pours.
        await startWhenReady(page)
        const easySolution: Array<[number, number]> = [
            [0, 3],
            [2, 0],
            [1, 2],
            [1, 3],
            [0, 1],
            [2, 0],
            [2, 3],
            [1, 2],
            [0, 1],
            [0, 3],
        ]
        for (const [source, destination] of easySolution) {
            await page.locator(`[data-tube-index="${source}"]`).click()
            await page.locator(`[data-tube-index="${destination}"]`).click()
        }

        // Solved runs open the mandatory Results sheet (no overlay chrome):
        // score + exactly Moves / Undos / Time left.
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        const finalScore = Number(
            await results.locator('#final-score').textContent()
        )
        expect(finalScore).toBeGreaterThan(0)
        const statValues = results.locator('.std-rows dd')
        await expect(statValues).toHaveText(['10', /\d+/, /\d{2}:\d{2}/])

        // Play Again = back to the Start sheet (never a silent auto-start);
        // the Easy preset is retained and the HUD is fresh.
        await results.getByRole('button', { name: 'Play again' }).click()
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        await expect(page.getByRole('radio', { name: 'Easy' })).toBeChecked()
        await expect(page.locator('#potion-sorter-moves')).toHaveText('0')
        await expect(page.locator('#potion-sorter-undos')).toHaveText('0')
        // Idle clock shows the exact Easy duration (180s) before starting.
        await expect(page.locator('#potion-sorter-time')).toHaveText('03:00')
        await startWhenReady(page)
        expect(await readBoard(page)).toEqual(EASY_INITIAL_TUBES)
    })

    test('Hard renders nine wrapped idle tubes at 375×812 without overflow', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 375, height: 812 })
        await page.goto('/potion-sorter')
        await expect(page.locator('#potion-sorter-board')).toBeVisible()
        await selectDifficulty(page, 'Hard')

        const tubes = page.locator('[data-tube-index]')
        await expect(tubes).toHaveCount(9)

        const firstBox = await tubes.nth(0).boundingBox()
        const lastBox = await tubes.nth(8).boundingBox()
        expect(firstBox).not.toBeNull()
        expect(lastBox).not.toBeNull()
        expect(lastBox!.y).toBeGreaterThan(firstBox!.y)

        expect(
            await page.evaluate(
                () =>
                    document.documentElement.scrollWidth >
                    document.documentElement.clientWidth
            )
        ).toBe(false)
    })
})

test.describe('Gravity Flip', () => {
    // Shell route: the run starts through the mandatory Start sheet; the
    // sheet dialog closes once the run is live.
    const startWhenReady = async (page: Page) => {
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(async () => {
            const start = startSheet.getByRole('button', { name: 'Start' })
            await expect(start).toBeEnabled({ timeout: 500 })
            await start.click()
            await expect(startSheet).not.toBeVisible({ timeout: 500 })
        }).toPass({ timeout: 10000 })
    }

    test('loses to the authored spike, Results opens, Play Again re-arms a fresh run', async ({
        page,
    }) => {
        await page.goto('/gravity-flip')
        await expectVisibleGameSurface(page, '#gravity-flip-canvas canvas')

        await startWhenReady(page)

        // A collision ends the run in the model quickly; the mandatory
        // Results sheet opens over the still-mounted canvas.
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible({ timeout: 8000 })
        await expect(
            results.getByRole('heading', { name: 'Gravity lost' })
        ).toBeVisible()
        const finalScore = Number(
            await results.locator('#final-score').textContent()
        )
        expect(finalScore).toBeGreaterThanOrEqual(0)

        // Play again returns to the Start sheet on the SAME canvas.
        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(
            page.locator('dialog[data-game-sheet][data-sheet="start"]')
        ).toBeVisible()

        await expect
            .poll(() =>
                page.evaluate(() =>
                    Boolean(
                        (
                            window as Window & {
                                gravityFlipGame?: {
                                    getGame(): {
                                        getState(): {
                                            gameStarted: boolean
                                        }
                                    }
                                }
                            }
                        ).gravityFlipGame
                            ?.getGame()
                            .getState().gameStarted
                    )
                )
            )
            .toBe(false)

        // Space flips through the guarded document handler once the next
        // run is live (the dock button also flips; covered by unit tests).
        await startWhenReady(page)
        await page.keyboard.press(' ')
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (
                            window as Window & {
                                gravityFlipGame?: {
                                    getGame(): {
                                        getState(): { flips: number }
                                    }
                                }
                            }
                        ).gravityFlipGame
                            ?.getGame()
                            .getState().flips
                )
            )
            .toBeGreaterThan(0)
    })
})

test.describe('Signal Switch', () => {
    type SignalSwitchSnapshot = {
        safePasses: number
        combo: number
        score: number
        integrity: number
        isGameOver: boolean
    }

    /**
     * Bounded model advancement through the exposed debug handle: drives
     * game.update(0.1) until either one safe pass or game over. The hard
     * iteration cap sits well above the 90s run's ~900-step worst case.
     */
    async function advanceSignalSwitchRun(
        page: Page,
        stopOn: 'safe-pass' | 'game-over'
    ): Promise<SignalSwitchSnapshot> {
        return page.evaluate(stop => {
            const game = (
                window as Window & {
                    signalSwitchGame?: {
                        game: {
                            update: (deltaSeconds: number) => void
                            getState: () => SignalSwitchSnapshot
                        }
                    }
                }
            ).signalSwitchGame?.game
            if (!game) {
                throw new Error('Signal Switch debug handle not ready')
            }
            const MAX_UPDATES = 1000
            for (let step = 0; step < MAX_UPDATES; step += 1) {
                const state = game.getState()
                if (
                    stop === 'safe-pass'
                        ? state.safePasses >= 1
                        : state.isGameOver
                ) {
                    return state
                }
                game.update(0.1)
            }
            throw new Error(
                `Signal Switch run never reached ${stop} within ${MAX_UPDATES} updates`
            )
        }, stopOn)
    }

    test('safe pass scores, Reset restarts clean, three mismatches fail, Play Again re-arms', async ({
        page,
    }) => {
        await page.route('**/api/scores', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })

        const totalLanes = SIGNAL_SWITCH_RULES.laneUnlockSeconds.length

        await page.goto('/signal-switch')
        await expectVisibleGameSurface(page, '#signal-switch-canvas canvas')

        // Idle HUD values derive from the frozen rules constants.
        await expect(page.locator('#signal-switch-integrity')).toHaveText(
            String(SIGNAL_SWITCH_RULES.startingIntegrity)
        )
        await expect(page.locator('#signal-switch-time')).toHaveText(
            `${SIGNAL_SWITCH_RULES.duration}s`
        )

        // Standard shell (HPA-1292): the Start sheet gates the run.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()

        // Teaching action: lane 1 opens Cyan, first drone arrives Magenta.
        // Locked lanes stay disabled until their unlock.
        const gates = page.locator('.std-dock [data-signal-lane]')
        await expect(gates).toHaveCount(totalLanes)
        await expect(gates.nth(0)).toBeEnabled()
        await expect(gates.nth(totalLanes - 1)).toBeDisabled()
        await gates.nth(0).click()
        await advanceSignalSwitchRun(page, 'safe-pass')

        await expect(page.locator('#signal-switch-combo')).toHaveText('1')
        await expect(page.locator('#signal-switch-score')).toHaveText(
            String(SIGNAL_SWITCH_BASE_PASS_POINTS)
        )
        await expect(page.locator('#signal-switch-integrity')).toHaveText(
            String(SIGNAL_SWITCH_RULES.startingIntegrity)
        )

        // Leaving every further drone mismatched (spawn excludes the
        // lane's current signal, and the untouched gates stay Cyan) ends
        // the run deterministically at the third crossing.
        const failed = await advanceSignalSwitchRun(page, 'game-over')
        expect(failed.integrity).toBe(0)

        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: 'SIGNAL LOST' })
        ).toBeVisible()
        const statLabels = await results
            .locator('.std-rows dt')
            .allTextContents()
        expect(statLabels).toEqual([
            'Safe passes',
            'Best combo',
            'Lanes opened',
        ])
        const statValues = await results
            .locator('.std-rows dd')
            .allTextContents()
        expect(statValues[0]).toBe('1')
        expect(statValues[1]).toBe('1')

        // Play Again returns to the Start sheet; the next run starts clean.
        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(
            page.locator('dialog[data-game-sheet][data-sheet="start"]')
        ).toBeVisible()
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        await expect(page.locator('#signal-switch-integrity')).toHaveText(
            String(SIGNAL_SWITCH_RULES.startingIntegrity)
        )
        await expect(page.locator('#signal-switch-combo')).toHaveText('0')
        await expect(page.locator('#signal-switch-score')).toHaveText('0')
    })

    test('renders four reachable gates at 375×812 without horizontal overflow', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 375, height: 812 })
        await page.goto('/signal-switch')

        const totalLanes = SIGNAL_SWITCH_RULES.laneUnlockSeconds.length
        const gates = page.locator('.std-dock [data-signal-lane]')
        await expect(gates).toHaveCount(totalLanes)
        for (let index = 0; index < totalLanes; index += 1) {
            await expect(gates.nth(index)).toBeVisible()
        }

        expect(
            await page.evaluate(
                () => document.scrollingElement?.scrollWidth ?? Infinity
            )
        ).toBeLessThanOrEqual(375)

        for (let index = 0; index < totalLanes; index += 1) {
            const box = await gates.nth(index).boundingBox()
            expect(box).not.toBeNull()
            expect(box!.x).toBeGreaterThanOrEqual(0)
            expect(box!.x + box!.width).toBeLessThanOrEqual(375)
        }

        const canvas = page.locator('#signal-switch-canvas canvas')
        await expect(canvas).toBeVisible()
        const canvasBox = await canvas.boundingBox()
        expect(canvasBox).not.toBeNull()
        expect(canvasBox!.width).toBeLessThanOrEqual(375)
        expect(canvasBox!.height).toBeGreaterThan(0)
    })
})

test.describe('Rhythm Reactor', () => {
    test('covers idle, delegated perfect inputs, reset, end, and Play Again', async ({
        page,
    }) => {
        await page.route('**/api/scores', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })

        await page.goto('/rhythm-reactor')
        await expectVisibleGameSurface(page, '#rhythm-reactor-canvas canvas')

        // Standard shell (HPA-1292): the lane dock is always visible.
        const laneButtons = page.locator('.std-dock [data-rhythm-lane]')
        await expect(laneButtons).toHaveCount(4)
        for (let index = 0; index < 4; index += 1) {
            await expect(laneButtons.nth(index)).toBeVisible()
        }

        const rhythmStatIds = [
            '#rhythm-reactor-score',
            '#rhythm-reactor-time',
            '#rhythm-reactor-combo',
            '#rhythm-reactor-stability',
        ] as const
        for (const statId of rhythmStatIds) {
            await expect(page.locator(statId)).toBeVisible()
        }

        await expect(page.locator('#rhythm-reactor-time')).toHaveText('60s')
        await expect(page.locator('#rhythm-reactor-score')).toHaveText('0')
        await expect(page.locator('#rhythm-reactor-combo')).toHaveText('0')
        await expect(page.locator('#rhythm-reactor-stability')).toHaveText('60')

        // Standard shell (HPA-1292): the Start sheet gates the run; the
        // debug-handle input below re-starts a live run itself, so the
        // dock buttons must already be enabled when it runs.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        for (let index = 0; index < 4; index += 1) {
            await expect(laneButtons.nth(index)).toBeEnabled()
        }

        const clickResult = await performPerfectRhythmInput(page, 'click')
        expect(clickResult).toEqual({
            state: {
                perfectHits: 1,
                goodHits: 0,
                misses: 0,
                strayPresses: 0,
                combo: 1,
                score: 100,
                stability: 64,
                lastJudgment: 'perfect',
            },
            hud: {
                combo: '1',
                stability: '64',
                score: '100',
            },
            judgment: 'PERFECT',
        })
        await expect(page.locator('#rhythm-reactor-judgment')).toBeVisible()

        const keyboardResult = await performPerfectRhythmInput(page, 'keyboard')
        expect(keyboardResult).toEqual({
            state: {
                perfectHits: 1,
                goodHits: 0,
                misses: 0,
                strayPresses: 0,
                combo: 1,
                score: 100,
                stability: 64,
                lastJudgment: 'perfect',
            },
            hud: {
                combo: '1',
                stability: '64',
                score: '100',
            },
            judgment: 'PERFECT',
        })

        await page.evaluate(async () => {
            const game = (
                window as Window & {
                    rhythmReactorGame?: {
                        game: {
                            end(): Promise<void>
                        }
                    }
                }
            ).rhythmReactorGame?.game
            if (!game) {
                throw new Error('Rhythm Reactor debug handle not ready')
            }
            await game.end()
        })

        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: 'RHYTHM RUN COMPLETE' })
        ).toBeVisible()
        const statLabels = await results
            .locator('.std-rows dt')
            .allTextContents()
        expect(statLabels).toEqual(['Hits', 'Best combo', 'Accuracy'])
        const statValues = await results
            .locator('.std-rows dd')
            .allTextContents()
        expect(statValues[0]).toBe('1')
        expect(statValues[1]).toBe('1')
        expect(statValues[2]).toBe('100.0%')

        // Play Again returns to the Start sheet; the next run starts clean.
        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(
            page.locator('dialog[data-game-sheet][data-sheet="start"]')
        ).toBeVisible()
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const game = (
                        window as Window & {
                            rhythmReactorGame?: {
                                game: { getState(): { isActive: boolean } }
                            }
                        }
                    ).rhythmReactorGame?.game
                    return game?.getState().isActive ?? false
                })
            )
            .toBe(true)
    })

    test('renders lanes and stats at 375×812 without horizontal overflow', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 375, height: 812 })
        await page.goto('/rhythm-reactor')

        const laneButtons = page.locator('.std-dock [data-rhythm-lane]')
        await expect(laneButtons).toHaveCount(4)
        await page.locator('.std-dock').scrollIntoViewIfNeeded()
        for (let index = 0; index < 4; index += 1) {
            const lane = laneButtons.nth(index)
            await expect(lane).toBeVisible()
            const box = await lane.boundingBox()
            expect(box).not.toBeNull()
            expect(box!.x).toBeGreaterThanOrEqual(0)
            expect(box!.y).toBeGreaterThanOrEqual(0)
            expect(box!.x + box!.width).toBeLessThanOrEqual(375)
            expect(box!.y + box!.height).toBeLessThanOrEqual(812)
        }

        const rhythmStatIds = [
            '#rhythm-reactor-score',
            '#rhythm-reactor-time',
            '#rhythm-reactor-combo',
            '#rhythm-reactor-stability',
        ] as const
        for (const statId of rhythmStatIds) {
            const stat = page.locator(statId)
            await expect(stat).toBeVisible()
            expect(await stat.boundingBox()).not.toBeNull()
        }

        expect(
            await page.evaluate(
                () => document.scrollingElement?.scrollWidth ?? Infinity
            )
        ).toBeLessThanOrEqual(375)

        const canvas = page.locator('#rhythm-reactor-canvas canvas')
        await expect(canvas).toBeVisible()
        const canvasBox = await canvas.boundingBox()
        expect(canvasBox).not.toBeNull()
        expect(canvasBox!.width).toBeLessThanOrEqual(375)
        expect(canvasBox!.height).toBeGreaterThan(0)
    })
})

type AsteroidDriftSnapshot = {
    isActive: boolean
    outcome: string
    asteroids: number
    orbsCollected: number
    held: string[]
    player: {
        x: number
        y: number
        velocityX: number
        velocityY: number
    }
}

/**
 * Read the live run through the window.asteroidDriftGame debug handle.
 * Throws while the async init is still pending so expect.poll retries
 * until the handle exists.
 */
async function readAsteroidDrift(page: Page): Promise<AsteroidDriftSnapshot> {
    return page.evaluate(() => {
        const handle = (
            window as Window & {
                asteroidDriftGame?: {
                    getState: () => {
                        isActive: boolean
                        outcome: string
                        asteroids: unknown[]
                        orbsCollected: number
                        player: {
                            x: number
                            y: number
                            velocityX: number
                            velocityY: number
                        }
                    }
                    getGame: () => { pressedDirections: Set<string> }
                }
            }
        ).asteroidDriftGame
        if (!handle) {
            throw new Error('Asteroid Drift debug handle not ready')
        }
        const state = handle.getState()
        return {
            isActive: state.isActive,
            outcome: state.outcome,
            asteroids: state.asteroids.length,
            orbsCollected: state.orbsCollected,
            held: Array.from(handle.getGame().pressedDirections),
            player: state.player,
        }
    })
}

/**
 * The RNG-free intro asteroid spawns past the right edge at center Y and
 * reaches a stationary centered player after travelling (half canvas +
 * spawn offset) px at the initial speed. Padding covers frame pacing and
 * the rAF-clock vs simulation-clock skew.
 */
const ASTEROID_DRIFT_INTRO_TRAVEL_SECONDS =
    (ASTEROID_DRIFT_RULES.canvasWidth / 2 +
        ASTEROID_DRIFT_RULES.asteroidSpawnPadding +
        ASTEROID_DRIFT_RULES.introAsteroidRadius) /
    ASTEROID_DRIFT_RULES.asteroidInitialSpeed

test.describe('Asteroid Drift', () => {
    test('idle ship waits centered, the deterministic intro asteroid ends the run, and Play Again restarts fresh', async ({
        page,
    }) => {
        let scoresRequests = 0
        let scoresBody: Record<string, unknown> = {}
        await page.route('**/api/scores', async route => {
            scoresRequests += 1
            scoresBody = JSON.parse(route.request().postData() ?? '{}')
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })

        await page.goto('/asteroid-drift')
        await expectVisibleGameSurface(page, '#asteroid-drift-canvas canvas')
        await expect(page.locator('#asteroid-drift-score')).toHaveText('0')
        await expect(page.locator('#asteroid-drift-orbs')).toHaveText('0')
        await expect(page.locator('#asteroid-drift-time')).toHaveText(
            `${ASTEROID_DRIFT_RULES.duration}s`
        )

        // Idle: run inactive, arena empty, ship centered at rest.
        await expect
            .poll(async () => (await readAsteroidDrift(page)).isActive, {
                timeout: 10000,
            })
            .toBe(false)
        const idle = await readAsteroidDrift(page)
        expect(idle.asteroids).toBe(0)
        expect(idle.player.x).toBe(ASTEROID_DRIFT_RULES.canvasWidth / 2)
        expect(idle.player.y).toBe(ASTEROID_DRIFT_RULES.canvasHeight / 2)
        expect(idle.player.velocityX).toBe(0)

        // Standard shell (HPA-1292): the Start sheet gates the run.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()

        const started = await readAsteroidDrift(page)
        expect(started.isActive).toBe(true)
        // Only the deterministic intro asteroid exists at the opening.
        expect(started.asteroids).toBe(1)

        // No movement input: the intro asteroid wins the run.
        await expect
            .poll(
                async () => {
                    const state = await readAsteroidDrift(page)
                    return !state.isActive && state.outcome === 'collision'
                },
                {
                    timeout: Math.ceil(
                        (ASTEROID_DRIFT_INTRO_TRAVEL_SECONDS + 5) * 1000
                    ),
                }
            )
            .toBe(true)

        // Collision opens the Results sheet with the three shell stats.
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: 'SHIP LOST' })
        ).toBeVisible()
        const statLabels = await results
            .locator('.std-rows dt')
            .allTextContents()
        expect(statLabels).toEqual(['Survived', 'Orbs', 'Top speed'])
        const statValues = await results
            .locator('.std-rows dd')
            .allTextContents()
        expect(statValues[1]).toBe('0')
        // No thrust input this run: the ship never moved, so the per-run
        // speed peak stays 0.
        expect(statValues[2]).toBe('0')
        expect(statValues[0]).toMatch(/^\d+s$/)
        const finalScore = Number(
            (await results.locator('#final-score').textContent()) ?? '0'
        )
        const finalSurvival = Number(statValues[0].replace(/s$/, ''))
        expect(finalScore).toBeGreaterThan(0)
        expect(finalSurvival).toBeGreaterThan(0)
        expect(finalSurvival).toBeLessThan(ASTEROID_DRIFT_RULES.duration)

        await expect.poll(() => scoresRequests, { timeout: 10000 }).toBe(1)
        expect(scoresBody).toMatchObject({
            gameId: 'asteroid_drift',
            gameData: { survivedFullRun: false },
        })
        expect(scoresBody.score).toBeGreaterThan(0)

        // Play Again returns to the Start sheet; starting again arms a
        // fresh, active, centered run.
        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(
            page.locator('dialog[data-game-sheet][data-sheet="start"]')
        ).toBeVisible()
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        await expect
            .poll(
                async () => {
                    const state = await readAsteroidDrift(page)
                    return (
                        state.isActive &&
                        state.asteroids === 1 &&
                        state.player.x ===
                            ASTEROID_DRIFT_RULES.canvasWidth / 2 &&
                        state.player.velocityX === 0
                    )
                },
                { timeout: 5000 }
            )
            .toBe(true)
    })
})

test.describe('Asteroid Drift (mobile)', () => {
    // isMobile + hasTouch flip the pointer/hover media features so the
    // touch D-pad (hidden for fine pointers) renders like on a phone.
    test.use({
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
    })

    test('D-pad pointer holds thrust with momentum at 375×812', async ({
        page,
    }) => {
        await page.clock.install()
        await page.goto('/asteroid-drift')

        // No horizontal overflow on the narrow viewport.
        expect(
            await page.evaluate(
                () =>
                    document.documentElement.scrollWidth <=
                    document.documentElement.clientWidth
            )
        ).toBe(true)

        // All four DirectionPad dock buttons are visible and inside the
        // viewport (the legacy #asteroid-drift-dpad is the shell dock now).
        const dpad = page.locator('.std-dock')
        await expect(dpad).toBeVisible()
        await expect(dpad.getByRole('button')).toHaveCount(4)
        const buttonCenter = async (direction: string) => {
            const button = dpad.getByRole('button', {
                name: `Thrust ${direction}`,
            })
            await expect(button).toBeVisible()
            const box = await button.boundingBox()
            expect(box).not.toBeNull()
            expect(box!.x).toBeGreaterThanOrEqual(0)
            expect(box!.y).toBeGreaterThanOrEqual(0)
            expect(box!.x + box!.width).toBeLessThanOrEqual(375)
            expect(box!.y + box!.height).toBeLessThanOrEqual(812)
            return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
        }

        // Responsive canvas: CSS width fits the viewport and height scales
        // from the intrinsic aspect ratio (no frozen pixel dimensions).
        const canvas = page.locator('#asteroid-drift-canvas canvas')
        await expect(canvas).toBeVisible()
        const canvasBox = await canvas.boundingBox()
        expect(canvasBox).not.toBeNull()
        expect(canvasBox!.width).toBeLessThanOrEqual(375)
        expect(canvasBox!.height).toBeGreaterThan(0)

        // Standard shell (HPA-1292): the Start sheet gates the run; the
        // DirectionPad dock enables once it closes.
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(startSheet).toBeVisible()
        const start = startSheet.getByRole('button', { name: 'Start' })
        await expect(start).toBeEnabled({ timeout: 15000 })
        // Freeze the run before Start: the CDP/layout reads below must not
        // give the deterministic intro asteroid time to reach the ship.
        await page.clock.pauseAt(
            await page.evaluate(() => Date.now() + 600_000)
        )
        await start.click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()
        await expect(dpad.getByRole('button').first()).toBeEnabled()

        // Real pointer input via CDP touch dispatch: press-and-hold sends
        // genuine pointerdown/pointerup events, including simultaneous
        // multi-point holds a single mouse cannot express.
        const client = await page.context().newCDPSession(page)
        const touchPress = (points: Array<{ x: number; y: number }>) =>
            client.send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: points,
            })
        const touchRelease = () =>
            client.send('Input.dispatchTouchEvent', {
                type: 'touchEnd',
                touchPoints: [],
            })

        // Hold right: velocity and position turn positive. The clock is
        // paused, so advance exactly enough simulation time to move while
        // keeping the intro asteroid far from the ship.
        await touchPress([await buttonCenter('right')])
        await page.clock.runFor(160)
        await expect
            .poll(async () => (await readAsteroidDrift(page)).player.x, {
                timeout: 5000,
            })
            .toBeGreaterThan(ASTEROID_DRIFT_RULES.canvasWidth / 2)

        // Release right: the held direction disappears immediately while
        // momentum keeps the velocity briefly positive.
        await touchRelease()
        const momentum = await readAsteroidDrift(page)
        expect(momentum.held).not.toContain('right')
        expect(momentum.player.velocityX).toBeGreaterThan(0)

        // Diagonal: up+right held together reports both directions.
        await touchPress([
            await buttonCenter('up'),
            await buttonCenter('right'),
        ])
        await expect
            .poll(async () => (await readAsteroidDrift(page)).held.sort(), {
                timeout: 5000,
            })
            .toEqual(['right', 'up'])

        // Release both cleanly.
        await touchRelease()
        await expect
            .poll(async () => (await readAsteroidDrift(page)).held, {
                timeout: 5000,
            })
            .toEqual([])
    })
})

async function readChromaticTide(page: Page): Promise<ChromaticTideState> {
    return page.evaluate(() => {
        const handle = (
            window as Window & {
                chromaticTideGame?: {
                    getState: () => ChromaticTideState
                }
            }
        ).chromaticTideGame
        if (!handle) {
            throw new Error('Chromatic Tide debug handle not ready')
        }
        return handle.getState()
    })
}

test.describe('Chromatic Tide', () => {
    // Shell route: the run starts through the mandatory Start sheet; the
    // sheet dialog closes once the run is live.
    const startWhenReady = async (page: Page) => {
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(async () => {
            const start = startSheet.getByRole('button', { name: 'Start' })
            await expect(start).toBeEnabled({ timeout: 500 })
            await start.click()
            await expect(startSheet).not.toBeVisible({ timeout: 500 })
        }).toPass({ timeout: 10000 })
    }

    test('greedy dock clicks clear the board, Play Again resets, and a number key moves', async ({
        page,
    }) => {
        await page.route('**/api/scores', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })
        await page.goto('/chromatic-tide')
        await expectVisibleGameSurface(page, '#chromatic-tide-board')
        await startWhenReady(page)

        const started = await readChromaticTide(page)
        const initialCapturedCells = started.initialCapturedCells
        const maxMoves = 144 - initialCapturedCells

        for (let move = 0; move < maxMoves; move += 1) {
            const state = await readChromaticTide(page)
            if (state.outcome === 'cleared') {
                break
            }
            const color = selectGreedyChromaticTideColor(
                state.board,
                state.territoryColor
            )
            // The dock is the color control now; this offset still clicks
            // the real button center at this viewport.
            await page
                .locator(`[data-tide-color="${color}"]`)
                .click({ position: { x: 8, y: 20 } })
        }

        await expect
            .poll(async () => (await readChromaticTide(page)).outcome)
            .toBe('cleared')
        const results = page.locator(
            'dialog[data-game-sheet][data-sheet="results"]'
        )
        await expect(results).toBeVisible()
        await expect(
            results.getByRole('heading', { name: 'Tide complete' })
        ).toBeVisible()
        await expect(results.locator('#final-score')).not.toHaveText('0')
        const statValue = (label: string) =>
            results
                .locator('.std-rows > div')
                .filter({ hasText: label })
                .locator('dd')
        await expect(statValue('Cells captured')).toHaveText('144 / 144')
        await expect(page.locator('#chromatic-tide-captured')).toHaveText(
            '144 / 144'
        )

        await results.getByRole('button', { name: 'Play again' }).click()
        await expect(
            page.locator('dialog[data-game-sheet][data-sheet="start"]')
        ).toBeVisible()
        const replay = await readChromaticTide(page)
        expect(replay.isActive).toBe(false)
        expect(replay.outcome).toBe('playing')
        expect(replay.movesUsed).toBe(0)
        expect(replay.capturedCells).toBe(replay.initialCapturedCells)
        expect(replay.capturedCells).toBeLessThan(144)

        await startWhenReady(page)
        const restarted = await readChromaticTide(page)
        const keyboardColorIndex = CHROMATIC_TIDE_PALETTE.findIndex(
            color => color !== restarted.territoryColor
        )
        expect(keyboardColorIndex).toBeGreaterThanOrEqual(0)
        await page.keyboard.press(String(keyboardColorIndex + 1))
        await expect(page.locator('#chromatic-tide-moves')).toHaveText('1')
    })
})

test.describe('Chromatic Tide (mobile)', () => {
    test.use({
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
    })

    test('supports touch, live status, and a non-overflowing phone layout', async ({
        page,
    }) => {
        await page.goto('/chromatic-tide')
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(async () => {
            const start = startSheet.getByRole('button', { name: 'Start' })
            await expect(start).toBeEnabled({ timeout: 500 })
            await start.click()
            await expect(startSheet).not.toBeVisible({ timeout: 500 })
        }).toPass({ timeout: 10000 })
        await expectVisibleGameSurface(page, '#chromatic-tide-board')

        const status = page.locator('#chromatic-tide-status')
        await expect(status).toHaveCount(1)
        await expect(status).toHaveAttribute('aria-live', 'polite')

        const started = await readChromaticTide(page)
        const currentButton = page.locator(
            `[data-tide-color="${started.territoryColor}"]`
        )
        await expect(currentButton).toBeEnabled()
        await expect(currentButton).toHaveAttribute(
            'aria-label',
            /current territory/
        )

        const nextColor = CHROMATIC_TIDE_PALETTE.find(
            color => color !== started.territoryColor
        )
        expect(nextColor).toBeDefined()
        const nextButton = page.locator(`[data-tide-color="${nextColor}"]`)
        await nextButton.tap()

        await expect(page.locator('#chromatic-tide-moves')).toHaveText('1')
        await expect(nextButton).toBeEnabled()
        await expect(nextButton).toHaveAttribute(
            'aria-label',
            /current territory/
        )
        await expect(status).toContainText(`Territory ${nextColor}`)
        await expect(status).toContainText(/, \d+ of 144 captured, 1 move\./)

        const overflow = await page.evaluate(() => ({
            documentWidth: document.documentElement.scrollWidth,
            viewportWidth: document.documentElement.clientWidth,
            dockWidth: document.querySelector('.std-dock')?.scrollWidth ?? 0,
            dockClientWidth:
                document.querySelector('.std-dock')?.clientWidth ?? 0,
        }))
        expect(overflow.documentWidth).toBeLessThanOrEqual(
            overflow.viewportWidth
        )
        expect(overflow.dockWidth).toBeLessThanOrEqual(overflow.dockClientWidth)
    })
})
