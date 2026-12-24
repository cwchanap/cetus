import { test, expect, type Page } from '@playwright/test'
import { signInTestUser } from '../helpers/test-auth'
import {
    circuitFinalScore,
    circuitState,
    circuitTileCenter,
    computeCircuitPuzzle,
    seedCircuitRandom,
    solveCircuitPuzzle,
    type CircuitBoardState,
} from '../helpers/circuit-puzzle'
import { advanceGameTimeQueueingRAF } from '../helpers/clock-advance'
import { GameShellPage, requireBox } from '../pages/GameShellPage'

/**
 * Standard game shell coverage (HPA-1293) with Snake as the first pilot:
 * chrome, geometry, fonts, sheet flow (Start / Pause / Results), real
 * keyboard + touch input and the session-bar account affordances. Mine
 * Grid (second pilot) and Circuit Hacker (third pilot) live in the
 * describes below their Snake sections.
 *
 * Clock design (deterministic game timing, no real-time races): every
 * game-timing scenario installs Playwright's fake clock BEFORE the first
 * `goto()` at a fixed constant T0, then `pauseAt(PAUSE_AT)` once the
 * shell is loaded and BEFORE Start. PAUSE_AT lies minutes beyond any
 * real elapsed time since install (so it can never throw "fast-forward
 * to the past") while no game timer exists yet. With the clock paused
 * the run is live but motionless — requestAnimationFrame, setTimeout and
 * Date.now() stand still — so live-geometry reads (sheet closed, Pause
 * tool visible) and the whole account flow cannot race the snake or its
 * 60s countdown. Gameplay advances via controlled `page.clock.runFor`
 * ticks: the fake rAF render loop fires every 16ms of fake time, so
 * TICK guarantees at least one 150ms move tick at any phase — making
 * the reverse-direction rule and the wall-death terminal state
 * conclusive regardless of worker speed. Real input only (keyboard /
 * D-pad taps); the `window.snakeGame` debug handle is only read for
 * state assertions, for the Help-sheet blocked-input checks (wrapped
 * with counting spies) and for the record-line scenarios (head/food
 * reads decide each steering turn toward one food; the keys stay real);
 * it never drives input.
 *
 * Deterministic food layout (record-line runs): a scenario-level
 * `page.addInitScript` BEFORE navigation replaces `Math.random` with a
 * seeded function whose every draw returns the same constant, so
 * `generateFoodPosition` always computes cell (1,1) — floor(0.09 × 20)
 * = 1 on both axes — regardless of how many draws `generateId` or any
 * other code consumed in between (call-count-drift proof). When (1,1)
 * is occupied at spawn time, the game's bounded retry exhausts on the
 * same value and its fallback scan yields (0,0). Both record runs steer
 * real keys against that known layout: greedy travel to (1,1) eats
 * exactly one food (score 10), then a downward kill runs into the
 * bottom wall — the descending path never revisits (1,1) and the
 * respawned food at the (0,0) fallback is never touched, so each run
 * scores EXACTLY 10. The seed and the resulting scores are asserted
 * via exact score checks in the scenario.
 */

const KICKER = 'N°·13 · Mid-water'
const TITLE = 'Snake'
const BAR_HEIGHT = 56
const DEATH_TIMEOUT = 15000
/** Fixed fake-clock epoch T0 for page.clock.install. */
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0)
/** pauseAt target: ten minutes past T0 — beyond any real runtime budget. */
const PAUSE_AT = T0 + 600_000
/**
 * One controlled move tick: the snake moves every 150ms of fake time,
 * so a 200ms runFor fires at least one move tick at any phase.
 */
const TICK = 200
/**
 * Seeded Math.random replacement value for the record-line runs: with
 * the 20×20 grid, every draw computing cell (1,1) — see the header.
 * floor(0.09 × 20) = 1 on both axes (and 0.09 × 20 is comfortably
 * above 1, so no float edge).
 */
const SEEDED_RANDOM_VALUE = 0.09
/** Exact score of a record-line run under the seeded layout. */
const SEEDED_RUN_SCORE = 10
/** Two seeded foods: outranks the 10-point record-line runs on the shared top-10 board. */
const LEADERBOARD_RUN_SCORE = SEEDED_RUN_SCORE * 2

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
        const segments = Array.isArray(state.snake)
            ? (state.snake as { x: number; y: number }[])
            : []
        const food = state.food as { x: number; y: number } | null
        return {
            direction: String(state.direction),
            gameStarted: state.gameStarted === true,
            isGameOver: state.isGameOver === true,
            isPaused: state.isPaused === true,
            score: Number(state.score),
            timeRemaining: Number(state.timeRemaining),
            maxLength: Number(state.maxLength),
            foodsEaten: Number(state.foodsEaten),
            head: segments[0] ?? null,
            food: food ? { x: Number(food.x), y: Number(food.y) } : null,
        }
    })
}

const OPPOSITE_DIRECTION: Record<string, string> = {
    up: 'down',
    down: 'up',
    left: 'right',
    right: 'left',
}

const KEY_FOR_DIRECTION: Record<string, string> = {
    up: 'ArrowUp',
    down: 'ArrowDown',
    left: 'ArrowLeft',
    right: 'ArrowRight',
}

/**
 * Steer the live snake onto seeded food cells with real arrow keys,
 * reading the head/food cells from the debug handle to decide each turn
 * (greedy, never reversing): the loop exits once the run's score reaches
 * the target (one food by default). The score is checked BEFORE the
 * game-over state: the food and a wall can be reached within one control
 * window, and an already-eaten score is the intended outcome even then.
 * A death WITHOUT the score means the deterministic layout diverged.
 */
async function eatSeededFoodToScore(
    page: Page,
    targetScore = SEEDED_RUN_SCORE
) {
    for (let step = 0; step < 120; step += 1) {
        const state = await snakeState(page)
        // Score FIRST (see the doc comment): eating and a wall hit can
        // land inside one 200ms control window.
        if (state && state.score >= targetScore) {
            return
        }
        if (!state || state.isGameOver) {
            throw new Error(
                `run ended with score ${state?.score ?? 'unknown'} (< ${targetScore}): the deterministic seeded food layout diverged — re-verify the fixture`
            )
        }
        if (!state.head) {
            throw new Error('snake head state unavailable')
        }
        // A just-eaten food respawns after a controlled fake-clock beat.
        if (!state.food) {
            await page.clock.runFor(TICK)
            continue
        }
        const dx = state.food.x - state.head.x
        const dy = state.food.y - state.head.y
        const preferred =
            Math.abs(dx) >= Math.abs(dy)
                ? [dx > 0 ? 'right' : 'left', dy > 0 ? 'down' : 'up']
                : [dy > 0 ? 'down' : 'up', dx > 0 ? 'right' : 'left']
        // The game ignores a reverse input, so pick the first turn that
        // is not the opposite of the current heading.
        const reverse = OPPOSITE_DIRECTION[state.direction]
        const turn = preferred.find(d => d !== reverse)
        if (turn && turn !== state.direction) {
            await page.keyboard.press(KEY_FOR_DIRECTION[turn])
        }
        await page.clock.runFor(TICK)
    }
    throw new Error(
        `steering did not reach score ${targetScore} within 120 ticks`
    )
}

/**
 * Kill the finished-eating run deterministically: steer DOWN into the
 * bottom wall. Under the seeded fallback layout the respawned food is
 * never on the descending path, so the run dies at the score it already
 * reached. The caller asserts the Run complete sheet.
 */
async function steerToWallDeath(page: Page) {
    await page.keyboard.press('ArrowDown')
    await page.clock.runFor(4000)
}

/**
 * Window shape for the debug handle plus this spec's counting spies on
 * the game's input boundary.
 */
interface SnakeDebugWindow extends Window {
    snakeGame?: {
        game?: {
            changeDirection: (...args: unknown[]) => void
            pause: (...args: unknown[]) => void
            resume: (...args: unknown[]) => void
        }
    }
    __snakeInputSpies?: {
        changeDirection: number
        pause: number
        resume: number
    }
    __snakeInputOriginal?: {
        changeDirection: (...args: unknown[]) => void
        pause: (...args: unknown[]) => void
        resume: (...args: unknown[]) => void
    }
}

/**
 * Counting spies on the live game's input methods (via the debug
 * handle), installed BEFORE Help opens: a blocked key would be
 * swallowed invisibly by the paused guard in
 * `SnakeGame.changeDirection`, so only a spy on the boundary can prove
 * no key ever reaches gameplay. The sheet's own auto-pause/resume
 * shares pause/resume, so assertions read as exact totals (one sheet
 * auto-pause + one auto-resume + any pressed key). Always paired with
 * restoreSnakeGameInput().
 */
async function spySnakeGameInput(page: Page) {
    await page.evaluate(() => {
        const w = window as SnakeDebugWindow
        const game = w.snakeGame?.game
        if (!game) {
            throw new Error('snakeGame.game debug handle is not mounted')
        }
        const original = {
            changeDirection: game.changeDirection,
            pause: game.pause,
            resume: game.resume,
        }
        const spies = { changeDirection: 0, pause: 0, resume: 0 }
        const wrap = (name: 'changeDirection' | 'pause' | 'resume') => {
            return (...args: unknown[]) => {
                spies[name] += 1
                original[name].apply(game, args)
            }
        }
        w.__snakeInputSpies = spies
        w.__snakeInputOriginal = original
        game.changeDirection = wrap('changeDirection')
        game.pause = wrap('pause')
        game.resume = wrap('resume')
    })
}

/** Current call counts of the spies installed by spySnakeGameInput(). */
async function snakeInputSpies(page: Page) {
    return page.evaluate(() => {
        const spies = (window as SnakeDebugWindow).__snakeInputSpies
        if (!spies) {
            throw new Error('snake input spies are not installed')
        }
        return { ...spies }
    })
}

/** Put the original input methods back on the game instance. */
async function restoreSnakeGameInput(page: Page) {
    await page.evaluate(() => {
        const w = window as SnakeDebugWindow
        const game = w.snakeGame?.game
        const original = w.__snakeInputOriginal
        if (!game || !original) {
            return
        }
        game.changeDirection = original.changeDirection
        game.pause = original.pause
        game.resume = original.resume
        delete w.__snakeInputSpies
        delete w.__snakeInputOriginal
    })
}

/**
 * Realistic reward payloads (the exact shapes the score service passes
 * through the bridge — AchievementNotification / ChallengeUpdatesPayload).
 */
const REWARD_ACHIEVEMENT = {
    id: 'shell_reward_probe',
    name: 'Signal in the Deep',
    description: 'Score your first Snake points',
    icon: '🐍',
    rarity: 'common',
}

const REWARD_CHALLENGE = {
    completedChallenges: [
        {
            id: 'shell_challenge_probe',
            name: 'Warm Current',
            description: 'Play a Snake run',
            icon: '🌊',
            xpReward: 10,
        },
    ],
    xpEarned: 10,
    levelUp: false,
}

/** The AppNotifications bridge, typed loosely so the spec payloads stay
 * plain literals (the real bridge types live in env.d.ts / shared). */
function bridgeWindow(page: Page) {
    return {
        showAchievement: (payload: unknown) =>
            page.evaluate(payload => {
                ;(
                    window as Window & {
                        showAchievementAward?: (a: unknown[]) => void
                    }
                ).showAchievementAward?.([payload])
            }, payload),
        showChallenge: (payload: unknown) =>
            page.evaluate(payload => {
                ;(
                    window as Window & {
                        showChallengeComplete?: (c: unknown) => void
                    }
                ).showChallengeComplete?.(payload)
            }, payload),
    }
}

test.describe('Standard game shell — Snake (desktop 1280×800)', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    let shell: GameShellPage

    test.beforeEach(({ page }) => {
        shell = new GameShellPage(page, {
            path: '/snake',
            boardId: 'snake-container',
            debugHandle: 'snakeGame',
        })
    })

    test('start sheet, HUD, fonts and shell geometry', async ({ page }) => {
        await shell.goto()
        await shell.expectShell({ kicker: KICKER, title: TITLE })

        // Mandatory Start sheet, page behind it needs no scrolling.
        // Hydration-gated: under parallel workers the island can take
        // longer than the 5s default to hydrate and showModal.
        await shell.expectSheet(TITLE, { timeout: 30_000 })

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
        await expect(page.locator('#snake-time')).toHaveText('60s')
        await expect(page.locator('#snake-length')).toHaveText('3')
        await expect(shell.timerBar).toBeVisible()
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '100')

        // Font roles: Fraunces display title, Inter UI, JetBrains Mono HUD.
        const fonts = await shell.computedFonts()
        expect(fonts.title).toContain('Fraunces')
        expect(fonts.body).toContain('Inter')
        expect(fonts.hudValue).toContain('JetBrains Mono')

        // Desktop: Snake's touch-only dock wrapper is display:none, so
        // there is no dock layout box to require.
        await shell.expectGeometry({
            barHeight: BAR_HEIGHT,
            requireDock: false,
        })
        await shell.expectNoHorizontalOverflow()
    })

    test('keyboard steering, pause freeze, resume, restart', async ({
        page,
    }) => {
        // Longest scenario (~28–31s): explicit headroom so a busy machine
        // cannot turn it into a test-level timeout.
        test.setTimeout(90_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        // Freeze BEFORE Start: no game timers exist yet and PAUSE_AT is
        // minutes beyond any real elapsed time since install.
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await expect(shell.timerBar).toBeVisible()

        // Live playing-layout gate with the run active and NO sheet: the
        // running-only Pause tool is present and the full shell geometry
        // holds. The paused clock makes the boxes motionless, so nothing
        // here can race the snake into a wall on a slow worker.
        const pauseTool = page.getByRole('button', {
            name: 'Pause',
            exact: true,
        })
        await expect(pauseTool).toBeVisible()
        await shell.expectGeometry({
            barHeight: BAR_HEIGHT,
            requireDock: false,
        })
        await shell.expectNoHorizontalOverflow()

        // Reverse-direction rule with a controlled tick: the initial
        // heading is right, so the opposite 'left' must be ignored — the
        // tick applies the direction queue at least once, so a wrongly
        // queued reverse could not hide.
        await page.keyboard.press('ArrowLeft')
        await page.clock.runFor(TICK)
        const ignored = await snakeState(page)
        expect(ignored?.direction).toBe('right')
        expect(ignored?.isGameOver).toBe(false)

        // A perpendicular turn steers on the next controlled tick.
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(TICK)
        expect((await snakeState(page))?.direction).toBe('up')

        // Heading up, 'down' is now the ignored opposite...
        await page.keyboard.press('ArrowDown')
        await page.clock.runFor(TICK)
        expect((await snakeState(page))?.direction).toBe('up')

        // ...and 'left' is a legal perpendicular turn.
        await page.keyboard.press('ArrowLeft')
        await page.clock.runFor(TICK)
        expect((await snakeState(page))?.direction).toBe('left')

        // P pauses: the sheet opens and even controlled ticks cannot move
        // the frozen countdown.
        await page.keyboard.press('p')
        await shell.expectSheet('Paused')

        const frozen = await snakeState(page)
        const frozenHud = await page.locator('#snake-time').textContent()
        await page.clock.runFor(2000)
        const after = await snakeState(page)
        expect(after?.timeRemaining).toBe(frozen?.timeRemaining)
        await expect(page.locator('#snake-time')).toHaveText(frozenHud ?? '')

        // P resumes; focus is back on the board and the next key steers
        // on the next controlled tick.
        await page.keyboard.press('p')
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(TICK)
        expect((await snakeState(page))?.direction).toBe('up')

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
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Tag the canvas element to prove it survives the sheet flow.
        await page.evaluate(() => {
            document
                .querySelector('#snake-container canvas')
                ?.setAttribute('data-e2e-probe', 'mounted')
        })

        // Real input to a deterministic terminal state: turn north, then
        // controlled ticks cross the board — the snake dies at the top
        // wall (the head starts mid-row of the 20-row grid; food on the
        // path can grow but cannot prevent the wall death).
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(4000)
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

    test('results record + save lines (signed-in): first run New best, rerun previous best without it', async ({
        page,
    }) => {
        // Two full runs plus settle/refresh gates: explicit headroom.
        test.setTimeout(120_000)
        // Every signInTestUser call creates a FRESH user, so the first
        // run's baseline is a resolved "no record yet" (none).
        await signInTestUser(page)
        await page.clock.install({ time: T0 })
        // Deterministic food layout: seeded Math.random installed BEFORE
        // navigation (see the header) so both runs score EXACTLY
        // SEEDED_RUN_SCORE with real steering inputs.
        await page.addInitScript(value => {
            Math.random = () => value
        }, SEEDED_RANDOM_VALUE)

        // Hold the initial best lookup until the Records entry refresh has
        // superseded it. getBestScore takes no AbortSignal, but
        // useRemoteData's generation guard discards that first response once
        // the refresh starts. The held first response is a poisoned 999 — if
        // it ever applied, it could not masquerade as the required null — and
        // the entry refresh fixture matches the account's true pre-run null.
        // With no cached best row, the visible cell can only become
        // 'No score yet' when that refresh has been applied as non-loading,
        // error-free null data. Later post-save lookups continue to the
        // real API.
        let bestLookupCount = 0
        let releaseInitialBest!: () => void
        const initialBestGate = new Promise<void>(resolve => {
            releaseInitialBest = resolve
        })
        await page.route('**/api/scores/best?*', async route => {
            bestLookupCount += 1
            if (bestLookupCount === 1) {
                await initialBestGate
                await route.fulfill({ json: { bestScore: 999 } })
                return
            }
            if (bestLookupCount === 2) {
                await route.fulfill({ json: { bestScore: null } })
                return
            }
            await route.continue()
        })

        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // Precondition gate: the first request is already held (never
        // resolved data), and the second request is the Records entry
        // refresh. Releasing the first only after the second starts makes
        // the generation guard conclusive: the initial response cannot
        // apply, so 'No score yet' is a test-only applied-state signal —
        // loading is false, error is null and bestScore is null — not a
        // stale cached cell. Production Start never waits.
        await expect.poll(() => bestLookupCount, { timeout: 15000 }).toBe(1)
        await shell.openRecordsFromSheet()
        await expect.poll(() => bestLookupCount, { timeout: 15000 }).toBe(2)
        releaseInitialBest()
        await expect(shell.recordsBestValue()).toHaveText('No score yet', {
            timeout: 15000,
        })
        await expect(
            shell.sheet.getByText('Could not load your best score.')
        ).toHaveCount(0)
        await shell.recordsBack()
        await shell.expectStartSheet()

        /** One seeded run: eat the (1,1) food, die heading down, score 10. */
        const runSeededDeath = async () => {
            await shell.start()
            await shell.expectNoSheet()
            await eatSeededFoodToScore(page)
            await steerToWallDeath(page)
            await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
            const state = await snakeState(page)
            expect(state?.isGameOver).toBe(true)
            // Exact seeded score: one food, no drift — the whole
            // scenario's determinism rests on this line failing loudly
            // if the layout ever diverges.
            expect(state?.score).toBe(SEEDED_RUN_SCORE)
        }

        await runSeededDeath()

        // The save settles to a CONFIRMED save before the assertions:
        // wait on the debug getter (absent status is not settled).
        await shell.waitForSaveSettled('saved')

        // The fresh user's first save earns the real First Bite achievement
        // and its reward dialog opens above Results; under the paused fake
        // clock it never auto-dismisses, so dismiss it before interacting
        // with the sheet again.
        await shell.dismissAllRewards()

        // Baseline none + confirmed positive save: previous best value
        // None, the New best badge, and the saved confirmation — never an
        // error.
        await expect(shell.resultsRecordValue()).toHaveText('None')
        await expect(shell.resultsRecord()).toContainText('New best')
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')

        await shell.playAgain()
        // The settle refresh surfaced the saved best before the next
        // start captures its baseline from it.
        await expect(
            shell.sheet.getByText(`Best · ${SEEDED_RUN_SCORE}`)
        ).toBeVisible({ timeout: 15000 })

        // Second run: the same seeded choreography scores EXACTLY the
        // first run's value — lower-or-equal, so the previous best shows
        // WITHOUT a New best badge (an equal saved score never qualifies).
        await runSeededDeath()

        // The second run's own save must be confirmed BEFORE the badge
        // assertion — an unsettled (pending) run could mask a badge that
        // appears after save.
        await shell.waitForSaveSettled('saved')
        // Full stability gate (parity with the other run-finishing
        // scenarios): drain any reward the second save could have queued
        // BEFORE the record assertions — the modal would otherwise sit
        // over the Results sheet when the test ends.
        await shell.dismissAllRewards()

        await expect(shell.resultsRecordValue()).toHaveText(
            String(SEEDED_RUN_SCORE)
        )
        await expect(shell.resultsRecord().getByText('New best')).toHaveCount(0)
    })

    test('results save line (guest): sign-in prompt instead of a failure, result stays visible', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()

        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(4000)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)

        // The guest POST resolves (401 → unconfirmed) before asserting;
        // an absent status is NOT settled and must not pass the gate.
        await shell.waitForSaveSettled('unconfirmed')

        // Guest/UNAUTHENTICATED → a sign-in prompt, never a failure alert
        // and never an error-styled not-saved message.
        await expect(
            shell
                .resultsSaveStatus()
                .getByRole('link', { name: 'Sign in to save your scores' })
        ).toHaveAttribute('href', '/login')
        await expect(shell.resultsSaveStatus()).not.toContainText('not saved')
        await expect(shell.sheet.locator('[role="alert"]')).toHaveCount(0)
        // Unknown baseline renders the neutral em-dash value.
        await expect(shell.resultsRecordValue()).toHaveText('—')

        // The result is never hidden for the save failure: the score and
        // all three stats are VISIBLY rendered, not merely present.
        await expect(page.locator('#final-score')).toBeVisible()
        await expect(page.locator('#final-score')).toHaveText(
            String(final?.score)
        )
        const rows = shell.sheet.locator('.std-rows > div')
        await expect(rows).toHaveCount(3)
        for (const stat of ['Final length', 'Food eaten', 'Survived']) {
            const row = rows.filter({ hasText: stat })
            await expect(row).toBeVisible()
            const value = row.locator('dd')
            await expect(value).toBeVisible()
            await expect(value).not.toHaveText('')
        }
    })

    test('fine pointer: no D-pad, keyboard hint visible', async () => {
        await shell.goto()
        await shell.dpad().expectHidden()
        // The dock wrapper itself leaves the column (no layout box), so
        // it reserves no phantom gap under the board.
        await expect(shell.dock).toBeHidden()
        await expect(shell.hint).toBeVisible()
        await expect(shell.hint).toHaveText('Arrows / WASD steer · P pauses')
    })

    test('help sheet: accordion, origin return, auto-pause/resume, pause origin', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // Scenario 1 — from the mandatory Start sheet: the sheet's own
        // "How to play" opens Help (Rules expanded, others collapsed),
        // Back and Escape both return to the SAME dialog on Start.
        await shell.tagSheetElement()
        await shell.openHelpFromSheet()
        await shell.expectHelpAccordion()
        await shell.expectSameSheetElement()
        await shell.expectHeadingFocused()
        // The modal keeps the background inert: a focus attempt on an
        // outside control fails and the heading keeps focus.
        await shell.expectBackgroundInert()
        await shell.helpBack()
        await shell.expectStartSheet()
        await shell.expectSameSheetElement()
        await shell.expectHeadingFocused()

        await shell.openHelpFromSheet()
        await shell.expectSheet('How to play')
        await page.keyboard.press('Escape')
        await shell.expectStartSheet()

        // Scenario 2 — from active play: the Help tool auto-pauses the run
        // and opens Help; Back closes the dialog, refocuses the board host,
        // resumes the run and a gameplay key steers immediately.
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Spies go on BEFORE Help opens so the pressed keys below can be
        // proven to never reach gameplay — the paused guard would swallow
        // them without a trace.
        await spySnakeGameInput(page)
        await shell.openHelpFromTools()
        await shell.expectHelpAccordion()
        await shell.expectSameSheetElement()
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(true)

        // The modal blocks gameplay input: P cannot resume and steering
        // keys are ignored while Help is open over the frozen run — no
        // call reaches the game: changeDirection/resume stay 0 and pause
        // stays at the sheet's own single auto-pause.
        await page.keyboard.press('p')
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(TICK)
        await shell.expectSheet('How to play')
        const blocked = await snakeState(page)
        expect(blocked?.isPaused).toBe(true)
        expect(blocked?.direction).toBe('right')
        expect(await snakeInputSpies(page)).toEqual({
            changeDirection: 0,
            pause: 1,
            resume: 0,
        })

        await shell.helpBack()
        await shell.expectNoSheet()
        await shell.expectSameSheetElement()
        await shell.expectBoardFocused()
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(false)
        // The same steering key now reaches gameplay through the same spy
        // (changeDirection 0 → 1; resume 1 is the sheet's own
        // auto-resume): the spy works and the input path is open again.
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(TICK)
        expect(await snakeInputSpies(page)).toEqual({
            changeDirection: 1,
            pause: 1,
            resume: 1,
        })
        expect((await snakeState(page))?.direction).toBe('up')
        await restoreSnakeGameInput(page)

        // Scenario 3 — a manually paused run stays paused: Pause → Help →
        // Back lands on the Pause sheet again with no resume.
        await page.keyboard.press('p')
        await shell.expectSheet('Paused')
        await shell.openHelpFromSheet()
        await shell.expectSheet('How to play')
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(true)
        await shell.helpBack()
        await shell.expectSheet('Paused')
        await shell.expectHeadingFocused()
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(true)
    })

    test('records sheet (guest): seeded leaderboard + sign-in prompt, auto-pause from active play', async ({
        page,
    }) => {
        // Second-longest scenario (~26–31s): explicit headroom against
        // test-level timeouts under machine load.
        test.setTimeout(90_000)
        // A guest cannot save scores, so this test seeds the leaderboard
        // itself: a real signed-in run whose save is proven persisted
        // (Records shows the run's best), then the guest identity for the
        // assertions — real API, no route mocks, no error-branch pass.
        // Per-attempt unique display name, derived from the seeded
        // user's unique email, so the guest assertion below pins THIS
        // attempt's leaderboard row: a constant name would let an
        // earlier CI retry's row (same shared E2E DB, same score)
        // satisfy it without this attempt's row ever appearing.
        const seededEmail = await signInTestUser(page)
        const GUEST_RECORDS_NAME = `Guest Records ${seededEmail.split('@')[0]}`
        const guestProfile = await page.request.post('/api/user/profile', {
            data: { name: GUEST_RECORDS_NAME },
        })
        expect(guestProfile.status()).toBe(200)
        await page.clock.install({ time: T0 })
        // Two seeded foods keep this row inside the shared top-10 board
        // even after earlier Snake tests and retries add low-score rows.
        await page.addInitScript(value => {
            Math.random = () => value
        }, SEEDED_RANDOM_VALUE)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()
        await eatSeededFoodToScore(page, LEADERBOARD_RUN_SCORE)
        await steerToWallDeath(page)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)
        expect(final?.score).toBe(LEADERBOARD_RUN_SCORE)

        // T11 stability gate: the fresh user's real First Bite reward pops
        // the moment its save settles — settle + dismiss BEFORE any sheet
        // interaction so it cannot race the Records click (known flake,
        // see the task ledger).
        await shell.waitForSaveSettled('saved')
        await shell.dismissAllRewards()

        // The save has settled once Records shows the run's score as best.
        await shell.openRecordsFromSheet()
        await expect(shell.recordsBestValue()).toHaveText(
            String(final?.score),
            { timeout: 15000 }
        )
        await shell.recordsBack()
        await shell.expectSheet('Run complete')

        // Drop the seeded session cookie and reload as a guest. The fake
        // clock (installed above) survives the reload; pause beyond the
        // first run's consumed fake time so the later run stays frozen.
        await page.context().clearCookies()
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT + 600_000)

        // From the mandatory Start sheet: its Records button opens Records
        // and Back returns to the SAME Start dialog.
        await shell.openRecordsFromSheet()
        // Guest: sign-in prompt to /login and NO personal-best block; the
        // leaderboard is in a SUCCESSFUL state showing the seeded run's
        // rows — a failed fetch must never pass for a loaded board.
        await expect(
            shell.sheet.getByRole('link', {
                name: 'Sign in to track your personal best',
            })
        ).toHaveAttribute('href', '/login')
        await expect(
            shell.sheet.getByText('Personal best', { exact: true })
        ).toHaveCount(0)
        // The seeded run's own row: the named user's score cell carries
        // the saved score (a different user's row must not pass).
        const guestRow = shell.sheet
            .locator('.std-rows > div')
            .filter({ hasText: GUEST_RECORDS_NAME })
            .first()
        await expect(guestRow.locator('dd')).toHaveText(String(final?.score), {
            timeout: 15000,
        })
        await shell.recordsBack()
        await shell.expectStartSheet()

        // From active play: the Records tool auto-pauses the run; Back
        // closes, refocuses the board host and resumes the run.
        await shell.start()
        await shell.expectNoSheet()
        await shell.openRecordsFromTools()
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(true)
        await shell.recordsBack()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(false)
    })

    test('records sheet (signed-in): personal best equals the saved run, leaderboard has the user', async ({
        page,
    }) => {
        // Full deterministic run + leaderboard assertions under parallel
        // workers: the sibling worker's page can background this one and
        // stall the real-time game loop, so keep explicit timeout headroom
        // (same as the guest records scenario).
        test.setTimeout(90_000)
        // Per-attempt unique display name (from the seeded user's
        // unique email) for the leaderboard-row assertion — a constant
        // name would let an earlier CI retry's row pass for this run.
        const seededEmail = await signInTestUser(page)
        const RECORDS_NAME = `Records Pilot ${seededEmail.split('@')[0]}`
        const response = await page.request.post('/api/user/profile', {
            data: { name: RECORDS_NAME },
        })
        expect(response.status()).toBe(200)

        await page.clock.install({ time: T0 })
        // Same two-food seed as the guest records scenario: the row must
        // remain inside the shared top-10 board after earlier low-score saves.
        await page.addInitScript(value => {
            Math.random = () => value
        }, SEEDED_RANDOM_VALUE)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // Deterministic terminal run (same shape as the results scenario).
        await shell.start()
        await shell.expectNoSheet()
        await eatSeededFoodToScore(page, LEADERBOARD_RUN_SCORE)
        await steerToWallDeath(page)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)
        expect(final?.score).toBe(LEADERBOARD_RUN_SCORE)

        // The fresh user's first save earns the real First Bite achievement
        // and its reward dialog opens above Results; under the paused fake
        // clock it never auto-dismisses, so settle + dismiss BEFORE the
        // Records click (an inert sheet would block it forever).
        await shell.waitForSaveSettled('saved')
        await shell.dismissAllRewards()

        // Results → Records: the personal best equals the just-saved score
        // (refreshed after the save settles and again on Records entry).
        await shell.openRecordsFromSheet()
        await expect(shell.recordsBestValue()).toHaveText(
            String(final?.score),
            { timeout: 15000 }
        )
        const rows = shell.sheet.locator('.std-rows > div')
        await expect(
            rows.filter({ hasText: RECORDS_NAME }).first()
        ).toContainText(String(final?.score))
    })

    test('reward modal opens above the Start sheet; dismissal returns focus to the sheet heading', async ({
        page,
    }) => {
        // Hydration gate + two animation rounds: explicit headroom so a
        // busy machine cannot turn this into a test-level timeout.
        test.setTimeout(60_000)
        // Fake clock so the reward's own auto-dismiss/animation timers are
        // deterministic (the Start sheet has no game timers yet).
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(TITLE, { timeout: 30_000 })
        await shell.expectHeadingFocused()

        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)

        const reward = shell.rewardDialog()
        await expect(reward).toBeVisible()
        // Entrance ramp under the paused clock — advance deterministically.
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        await expect(reward.getByText('Signal in the Deep')).toBeVisible()
        // Legacy DIV overlays are unmounted on this modal-presentation
        // route (F7: the reward dialog itself carries the active overlay
        // id — only the legacy div form must be absent).
        await expect(page.locator('div#achievement-award-overlay')).toHaveCount(
            0
        )

        // The reward is the top-layer modal: the Start sheet stays open
        // underneath but its controls are inert.
        await shell.expectSheet(TITLE)
        await shell.expectRewardTopLayer()

        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        // Exit ramp, then the dialog closes and native focus restoration
        // hands focus back to the sheet heading.
        await page.clock.runFor(1000)
        await expect(reward).not.toBeVisible({ timeout: 15000 })
        await shell.expectSheet(TITLE)
        await shell.expectHeadingFocused()
    })

    test('a real backdrop click dismisses the reward and restores focus to the sheet', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(TITLE, { timeout: 30_000 })
        await shell.expectHeadingFocused()

        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        await expect(reward).toBeVisible()
        // Entrance ramp under the paused clock.
        await page.clock.runFor(800)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()

        // A real input event on the ::backdrop (viewport corner, well
        // outside the centered card) targets the dialog element itself —
        // the card click-target paths stay untouched.
        await page.mouse.click(10, 10)
        // Exit ramp under the paused clock, then the dialog closes and
        // native focus restoration hands focus back to the sheet heading.
        await page.clock.runFor(1300)
        await expect(reward).not.toBeVisible({ timeout: 15000 })
        await shell.expectSheet(TITLE)
        await shell.expectHeadingFocused()
    })

    test('reward during a live run queues until the run ends, then opens above Results', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // A reward arriving mid-run must NOT open a modal over live
        // play: any open dialog blocks game keys while the snake keeps
        // moving. It parks in the queue (no auto-dismiss burns) and
        // steering stays with the player.
        await page.keyboard.press('ArrowUp')
        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        await page.clock.runFor(800)
        await expect(reward).not.toBeVisible()
        await shell.expectNoSheet()

        // The run dies under the QUEUED reward: Results opens first
        // (gameplay stopped), and the reward then presents above it.
        await page.clock.runFor(3000)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        expect((await snakeState(page))?.isGameOver).toBe(true)
        await expect(reward).toBeVisible()
        await page.clock.runFor(800)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        await shell.expectRewardTopLayer()
        await shell.expectSheet('Run complete')

        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        // Exit ramp + close under fake time; Results stays open with
        // its heading focused.
        await page.clock.runFor(1300)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        await shell.expectHeadingFocused()
    })

    test('challenge reward opens above Results; Escape dismisses; Results stays open', async ({
        page,
    }) => {
        // Full deterministic run + reward rounds: explicit headroom (same
        // rationale as the sibling seeded-run scenarios).
        test.setTimeout(60_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()

        // Deterministic wall-death finish (same shape as the results test).
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(4000)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })

        await bridgeWindow(page).showChallenge(REWARD_CHALLENGE)
        const reward = shell.rewardDialog()
        await expect(reward).toBeVisible()
        await page.clock.runFor(1000)
        await expect(reward.locator('#challenge-complete-card')).toBeVisible()
        await shell.expectRewardTopLayer()

        await page.keyboard.press('Escape')
        await page.clock.runFor(1000)
        await expect(reward).not.toBeVisible()
        await shell.expectSheet('Run complete')
    })

    test('concurrent achievement + challenge serialize through the one reward dialog, each delivered exactly once', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(TITLE, { timeout: 30_000 })

        // Both bridges fired back-to-back: the island must serialize them
        // through ONE persistent dialog — achievements drain first, then
        // the challenge card; never two cards, never two dialogs.
        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        await bridgeWindow(page).showChallenge(REWARD_CHALLENGE)

        const reward = shell.rewardDialog()
        await expect(
            page.locator('dialog[data-cetus-reward-dialog]')
        ).toHaveCount(1)
        await expect(reward).toBeVisible()
        // Card 1: the achievement; the challenge card must not co-display.
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        await expect(reward.locator('#challenge-complete-card')).toHaveCount(0)
        await expect(reward.getByText('Signal in the Deep')).toBeVisible()
        await expect.poll(() => reward.getAttribute('data-seq')).toBe('1')
        await shell.expectRewardTopLayer()
        await shell.expectSheet(TITLE)

        // Continue → exit ramp → card 2: the challenge, same dialog.
        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        await page.clock.runFor(1300)
        await expect(reward.locator('#challenge-complete-card')).toBeVisible()
        await expect(
            reward.locator('#achievement-award-container')
        ).toHaveCount(0)
        await expect(reward.locator('#challenge-name')).toHaveText(
            'Warm Current'
        )
        await expect.poll(() => reward.getAttribute('data-seq')).toBe('2')
        await shell.expectRewardTopLayer()

        // Continue → the queue drained: the dialog closes and STAYS closed —
        // the seq counter never moves again (exactly one display per
        // delivered card; the paused clock could not auto-dismiss anything,
        // so every display here came from a real queue entry).
        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        await page.clock.runFor(1300)
        await expect(reward).not.toBeVisible()
        await page.clock.runFor(6000)
        await expect(reward).not.toBeVisible()
        await expect.poll(() => reward.getAttribute('data-seq')).toBe('2')
    })

    test('delayed save released during the next run: steering unaffected, reward queues until Results, Results never reopens from the stale end', async ({
        page,
    }) => {
        test.setTimeout(120_000)
        await signInTestUser(page)
        // Hold the run's score POST so the save is still pending when the
        // player clicks Play again — a pure ordering gate: route.continue()
        // delivers the REAL response (real First Bite achievement).
        let releaseSave!: () => void
        const saveGate = new Promise<void>(resolve => {
            releaseSave = resolve
        })
        await page.route('**/api/scores', async route => {
            await saveGate
            await route.continue()
        })
        await page.clock.install({ time: T0 })
        // Deterministic seeded run: exactly SEEDED_RUN_SCORE (> 0), so the
        // fresh user's save earns the real First Bite achievement.
        await page.addInitScript(value => {
            Math.random = () => value
        }, SEEDED_RANDOM_VALUE)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        await shell.start()
        await shell.expectNoSheet()
        await eatSeededFoodToScore(page)
        await steerToWallDeath(page)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        expect((await snakeState(page))?.score).toBe(SEEDED_RUN_SCORE)

        // Play again WITHOUT waiting for the save to settle: the sheet
        // state moves straight to Start while the POST is still held.
        await shell.playAgain()
        await shell.expectStartSheet()

        // Start the NEXT run, then release run 1's held save: its
        // reward (the fresh user's real First Bite) arrives while run 2
        // is LIVE. It must queue — not open a modal that blocks game
        // keys under a moving snake — and run 2's steering must work.
        await shell.start()
        await shell.expectNoSheet()
        releaseSave()
        const reward = shell.rewardDialog()
        // Give the real POST round-trip its window (the fake clock does
        // not gate network), then prove both halves: the reward stays
        // queued AND the turn lands (a wrongly-opened modal reward
        // would swallow ArrowDown in the keyboard guard).
        await page.clock.runFor(1000)
        await page.keyboard.press('ArrowDown')
        await page.clock.runFor(TICK)
        await expect
            .poll(async () => (await snakeState(page))?.direction)
            .toBe('down')
        await expect(reward).not.toBeVisible()
        await shell.expectNoSheet()

        // Run 2 dies heading down: Results opens (gameplay stopped) and
        // the queued reward now presents above it — the stale run-1 end
        // never reopens Results by itself, and dismissal leaves the
        // CURRENT run's Results open.
        await page.clock.runFor(4000)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        await expect(reward).toBeVisible({ timeout: 15000 })
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        await expect(reward.getByText('First Bite')).toBeVisible()
        await shell.expectRewardTopLayer()
        await shell.expectSheet('Run complete')

        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        await page.clock.runFor(1300)
        // The same save can carry a follow-on challenge card (which one
        // depends on the day's challenge rotation and the two score POSTs'
        // commit order), so drain the serialized queue instead of requiring
        // the first Continue to close the dialog.
        await shell.dismissAllRewards()
        await expect(reward).not.toBeVisible()
        await shell.expectSheet('Run complete')
        await shell.expectHeadingFocused()
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'results')
    })

    test('auto-dismiss: dismissal starts at the 5s deadline, completes after the exit animation, restores focus', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        // Pause BEFORE showing: with a running clock, fake time tracks
        // real time, so the round-trip assertions would drift across the
        // 5s deadline and the boundaries below would be unobservable
        // (seen as flake in a first run). Frozen, the show time is exact
        // and the auto-dismiss timer still fires THROUGH the island's own
        // scheduled callback when the clock crosses its deadline — the
        // test never touches the dismissal path itself.
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(TITLE, { timeout: 30_000 })
        await shell.expectHeadingFocused()

        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        await expect(reward).toBeVisible()
        // Entrance ramp (700ms) — the card is fully shown.
        await page.clock.runFor(800)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        // The island sets the card's inline opacity itself (entrance 1 →
        // exit 0), so the frozen clock can watch dismissal begin exactly
        // at the deadline without depending on real CSS transitions.
        const cardOpacity = () =>
            page.evaluate(
                () =>
                    document.getElementById('achievement-award-container')
                        ?.style.opacity ?? ''
            )
        await expect.poll(cardOpacity).toBe('1')

        // Just BEFORE the 5s deadline (4900ms after show): dismissal has
        // NOT begun — a materially early timer would already have faded
        // the card here.
        await page.clock.runFor(4100)
        await expect(reward).toHaveJSProperty('open', true)
        await expect(cardOpacity()).resolves.toBe('1')

        // At the deadline (5050ms after show > 5000): the island's own
        // auto-dismiss timer fired — exit styles applied while the dialog
        // is STILL open (the 500ms exit ramp is running).
        await page.clock.runFor(150)
        await expect(reward).toHaveJSProperty('open', true)
        await expect(cardOpacity()).resolves.toBe('0')

        // The exit ramp completes and the dialog closes: dismissal
        // completes only AFTER the exit animation, never before it.
        await page.clock.runFor(600)
        await expect(reward).not.toBeVisible()
        // Native focus restoration hands focus back to the previously
        // focused element: the Start sheet's heading (still open).
        await shell.expectSheet(TITLE)
        await shell.expectHeadingFocused()
    })

    test('pre-hydration backlog delivers exactly once per enqueued item on a fresh load', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install({ time: T0 })
        // Deterministic capture — no timers: this init script runs
        // BEFORE any page script and defines
        // window.__cetusNotificationBacklog as an accessor. When the
        // AppLayout inline head script later assigns its plain backlog
        // object, the setter fires SYNCHRONOUSLY: it captures the
        // object, enqueues the ONE achievement batch TWICE straight into
        // obj.achievements — the very object the head stubs would push
        // into, so the stub functions are not needed on this path (no
        // bridge call is made) — and records a stable marker. Two
        // enqueues of the one-item batch → two backlog items → exactly
        // two displays.
        await page.addInitScript(() => {
            const items = [
                {
                    id: 'backlog_probe_a',
                    name: 'Backlog One',
                    description: 'Queued before hydration',
                    icon: '🐍',
                    rarity: 'common',
                },
            ]
            // The declared backlog element type is the shared
            // AchievementNotification — the plain literal matches it at
            // runtime; the cast is compile-time only (erased before this
            // script is serialized into the page).
            type Backlog = NonNullable<Window['__cetusNotificationBacklog']>
            const batch = items as Backlog['achievements']
            let captured: Backlog | undefined
            Object.defineProperty(window, '__cetusNotificationBacklog', {
                configurable: true, // the island's `delete` must still work
                get: () => captured,
                set: (obj: Backlog) => {
                    captured = obj
                    obj.achievements.push(batch[0], batch[0])
                    ;(
                        window as typeof window & {
                            __backlogProbe?: { enqueued: number; len: number }
                        }
                    ).__backlogProbe = {
                        enqueued: 2,
                        len: obj.achievements.length,
                    }
                },
            })
        })
        await shell.goto()
        // The marker is recorded synchronously inside the head script's
        // backlog assignment — before goto() can return and independent
        // of the island's idle hydration (which may or may not have
        // deleted the live backlog by now). Asserting the MARKER, not
        // the live backlog, removes the enqueue/hydration races.
        expect(
            await page.evaluate(
                () =>
                    (
                        window as typeof window & {
                            __backlogProbe?: { enqueued: number; len: number }
                        }
                    ).__backlogProbe
            )
        ).toEqual({ enqueued: 2, len: 2 })

        // Takeover while the clock still runs — the sibling scenarios'
        // pattern, so the faked client:idle hydration timer cannot be
        // starved by a freeze. The island drains the backlog into its
        // queue and shows card 1 in real time.
        await shell.waitForNotificationBridge()
        // Freeze NOW — no clock jump (R26: assert COUNTS, not moments):
        // the runner can be delayed after takeover, so the freeze may
        // land past card 1's 5s auto-dismiss deadline. Which card is up
        // at the freeze instant is load-dependent and NOT asserted —
        // only the total number of displays ever is. pauseAt demands a
        // strictly FUTURE instant ("Cannot fast-forward to the past"),
        // so the target is just past the read; if the read→execute
        // roundtrip drifts past it under load the attempt still paused
        // the clock before throwing, and one retry against the
        // now-frozen instant always lands.
        const freezeClock = async (): Promise<void> => {
            const now = await page.evaluate(() => Date.now())
            await page.clock.pauseAt(now + 100)
        }
        await freezeClock().catch(freezeClock)

        const reward = shell.rewardDialog()
        // Deliveries at the freeze instant: exactly ONE (card 1 still
        // up) or exactly TWO (card 1 already auto-dismissed under load,
        // card 2 now up) — never zero (the backlog held two items, and a
        // present counter implies ≥1 display) and never more than two
        // (the queue only ever held two).
        let seqAtFreeze: string | null = null
        await expect
            .poll(
                async () => {
                    seqAtFreeze = await reward.getAttribute('data-seq')
                    return seqAtFreeze
                },
                { timeout: 15000 }
            )
            .not.toBeNull()
        expect(seqAtFreeze === '1' || seqAtFreeze === '2').toBe(true)

        // Drain deterministically (R26): Continue every displayed card
        // until the dialog stays closed. The frozen clock cannot move
        // the queue on its own, so every remaining display is driven by
        // these clicks — and two enqueues mean at most two of them.
        await shell.dismissAllRewards()
        // EXACT total (R26): two displays for two enqueues — not 1,
        // not 3+.
        await expect(reward).not.toBeVisible()
        await expect.poll(() => reward.getAttribute('data-seq')).toBe('2')
        // Sustained no-later-display check: advance well past the 5s
        // auto-dismiss window FIRST, then assert. A phantom later display
        // would re-open the dialog, re-mount the card container and bump
        // data-seq during the advance — all three must stay put AFTER it
        // (and stay put forever: the clock is paused from here on).
        await page.clock.runFor(6000)
        await expect(reward).not.toBeVisible()
        await expect.poll(() => reward.getAttribute('data-seq')).toBe('2')
        await expect(
            reward.locator('#achievement-award-container')
        ).toHaveCount(0)
    })

    test('sudoku (shell route) presents rewards in the modal reward dialog', async ({
        page,
    }) => {
        // Island hydration gate under parallel workers.
        test.setTimeout(60_000)
        await page.goto('/sudoku')
        await shell.waitForNotificationBridge()
        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)

        // Shell-route presentation (F7): the modal reward dialog opens and
        // the legacy DIV overlay stays unmounted — the dialog itself
        // carries the active overlay id.
        const reward = shell.rewardDialog()
        await expect(reward).toBeVisible()
        await expect(page.locator('div#achievement-award-overlay')).toHaveCount(
            0
        )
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
            debugHandle: 'snakeGame',
        })
    })

    test('touch D-pad steers; hint hidden; shell geometry holds', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.expectShell({ kicker: KICKER, title: TITLE })
        await shell.dpad().expectVisible()
        await expect(shell.hint).toBeHidden()

        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()

        // Live playing layout on the touch viewport too: the running-only
        // Pause tool is present and, under the paused clock, the boxes are
        // motionless for the geometry gate below.
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toBeVisible()

        // Reverse-direction rule via the D-pad with a controlled tick:
        // the initial heading is right, so the opposite 'left' must be
        // ignored even after the tick applies the direction queue.
        await shell.dpad().press('left')
        await page.clock.runFor(TICK)
        const ignored = await snakeState(page)
        expect(ignored?.direction).toBe('right')
        expect(ignored?.isGameOver).toBe(false)

        // The perpendicular 'up' steers on the next controlled tick.
        await shell.dpad().press('up')
        await page.clock.runFor(TICK)
        expect((await snakeState(page))?.direction).toBe('up')

        await shell.expectGeometry({ barHeight: BAR_HEIGHT })
        // V1: the pad is centered under the board, ~14px below it (the
        // shared gate asserts the gap; this asserts the centering).
        await shell.expectDpadCentered()
        await shell.expectNoHorizontalOverflow()
    })

    test('help sheet: accordion, origin return, auto-pause/resume, pause origin', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // Scenario 1 — from the Start sheet: open Help, check the accordion
        // and return via Back and Escape to the same Start dialog.
        await shell.tagSheetElement()
        await shell.openHelpFromSheet()
        await shell.expectHelpAccordion()
        await shell.expectSameSheetElement()
        await shell.expectHeadingFocused()
        // The modal keeps the background inert: a focus attempt on an
        // outside control fails and the heading keeps focus.
        await shell.expectBackgroundInert()
        await shell.helpBack()
        await shell.expectStartSheet()
        await shell.expectSameSheetElement()
        await shell.expectHeadingFocused()

        await shell.openHelpFromSheet()
        await shell.expectSheet('How to play')
        await page.keyboard.press('Escape')
        await shell.expectStartSheet()

        // Scenario 2 — the Help tool auto-pauses; Back resumes and the
        // keyboard ArrowUp steers immediately on the next controlled tick
        // (the keyboard path must work when Help is closed — touch alone
        // would pass a keyboard regression), with a retained D-pad tap as
        // separate touch coverage. Input spies go on BEFORE Help opens
        // (see the desktop scenario).
        await shell.start()
        await shell.expectNoSheet()
        await spySnakeGameInput(page)
        await shell.openHelpFromTools()
        await shell.expectHelpAccordion()
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(true)

        // The modal blocks gameplay input: P cannot resume and steering
        // keys are ignored while Help is open over the frozen run — no
        // call reaches the game: changeDirection/resume stay 0 and pause
        // stays at the sheet's own single auto-pause.
        await page.keyboard.press('p')
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(TICK)
        await shell.expectSheet('How to play')
        const blocked = await snakeState(page)
        expect(blocked?.isPaused).toBe(true)
        expect(blocked?.direction).toBe('right')
        expect(await snakeInputSpies(page)).toEqual({
            changeDirection: 0,
            pause: 1,
            resume: 0,
        })

        await shell.helpBack()
        await shell.expectNoSheet()
        await shell.expectSameSheetElement()
        await shell.expectBoardFocused()
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(false)
        // The same keyboard steering key now reaches gameplay through the
        // same spy (changeDirection 0 → 1; resume 1 is the sheet's own
        // auto-resume): the spy works and the keyboard path is open again.
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(TICK)
        expect(await snakeInputSpies(page)).toEqual({
            changeDirection: 1,
            pause: 1,
            resume: 1,
        })
        expect((await snakeState(page))?.direction).toBe('up')
        // Separate touch coverage: the D-pad still steers after the sheet
        // interaction (perpendicular 'left' from 'up').
        await shell.dpad().press('left')
        await page.clock.runFor(TICK)
        expect(await snakeInputSpies(page)).toEqual({
            changeDirection: 2,
            pause: 1,
            resume: 1,
        })
        expect((await snakeState(page))?.direction).toBe('left')
        await restoreSnakeGameInput(page)

        // Scenario 3 — Pause → Help → Back returns to the Pause sheet,
        // still paused, with no resume.
        await shell.openPause()
        await shell.openHelpFromSheet()
        await shell.expectSheet('How to play')
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(true)
        await shell.helpBack()
        await shell.expectSheet('Paused')
        await shell.expectHeadingFocused()
        await expect
            .poll(async () => (await snakeState(page))?.isPaused)
            .toBe(true)
    })

    test('reward above the Start bottom sheet: Continue reachable, no safe-area overlap', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        // A NONZERO device inset (a phone home-indicator): a zero-inset
        // viewport would pass even if the layout ignored env(safe-area
        // -inset-bottom). The shell's sheet action row consumes the env()
        // term (css: padding-bottom: env(safe-area-inset-bottom, 0px)).
        const SAFE_AREA_BOTTOM = 34
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Emulation.setSafeAreaInsetsOverride', {
            insets: { bottom: SAFE_AREA_BOTTOM },
        })
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(TITLE, { timeout: 30_000 })

        // The layout consumed the override: the Start sheet's action row
        // pads itself by exactly the emulated inset.
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const actions = document.querySelector<HTMLElement>(
                        'dialog[data-game-sheet] .std-actions'
                    )
                    return actions
                        ? getComputedStyle(actions).paddingBottom
                        : null
                })
            )
            .toBe(`${SAFE_AREA_BOTTOM}px`)

        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        await expect(reward).toBeVisible()
        // Entrance ramp under the paused clock.
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        // The reward owns the top layer; the Start bottom sheet stays open
        // underneath it.
        await shell.expectRewardTopLayer()
        await shell.expectSheet(TITLE)

        // The Continue button sits fully inside the 390×844 viewport AND
        // clears the device's bottom inset before the tap — a tap can
        // never need a scroll or land inside the inset zone.
        const continueButton = reward.getByRole('button', {
            name: 'Continue',
            exact: true,
        })
        await shell.expectFullyInView(
            continueButton,
            'reward Continue button',
            SAFE_AREA_BOTTOM
        )

        await continueButton.click()
        // Exit ramp, then the Start sheet remains with its heading focused.
        await page.clock.runFor(1300)
        await expect(reward).not.toBeVisible()
        await shell.expectSheet(TITLE)
        await shell.expectHeadingFocused()
    })

    test('records sheet (phone): bottom sheet with the saved run data, Back works', async ({
        page,
    }) => {
        // Same headroom as the desktop records scenarios.
        test.setTimeout(90_000)
        // Per-attempt unique display name (parity with the desktop records
        // scenarios): a constant name could let an earlier retry's row pass
        // for this run on the shared E2E database.
        const seededEmail = await signInTestUser(page)
        const RECORDS_NAME = `Records Phone ${seededEmail.split('@')[0]}`
        // Deterministic display name for the leaderboard-row assertion
        // (GameBar and the leaderboard render SSR/query-side).
        const response = await page.request.post('/api/user/profile', {
            data: { name: RECORDS_NAME },
        })
        expect(response.status()).toBe(200)

        await page.clock.install({ time: T0 })
        // Two seeded foods keep this row inside the shared top-10 board:
        // the suite's earlier Snake runs save 0 or 10, and a zero-score row
        // is legitimately crowded out before this late phone scenario.
        await page.addInitScript(value => {
            Math.random = () => value
        }, SEEDED_RANDOM_VALUE)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // A real deterministic run seeds the data: parity with desktop —
        // Records must show the SAVED best and a matching row, not just
        // any signed-in content.
        await shell.start()
        await shell.expectNoSheet()
        await eatSeededFoodToScore(page, LEADERBOARD_RUN_SCORE)
        // The finished run's save POST — awaited below BEFORE Play again:
        // the Records GET proves persistence, but only the POST response
        // (handled by the browser) proves the session is no longer
        // 'pending' when the run is reset.
        const savePost = page.waitForResponse(
            response =>
                response.request().method() === 'POST' &&
                response.url().includes('/api/scores') &&
                response.status() >= 200 &&
                response.status() < 300
        )
        await steerToWallDeath(page)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)
        expect(final?.score).toBe(LEADERBOARD_RUN_SCORE)

        // T11 stability gate (parity with the desktop records scenarios):
        // settle the fresh user's save and dismiss its real First Bite
        // reward BEFORE the Records click — the reward modal would
        // otherwise race the sheet interaction.
        await shell.waitForSaveSettled('saved')
        await shell.dismissAllRewards()

        // Results → Records FIRST: the Records best only shows the saved
        // score once the POST has committed and a refresh surfaced it —
        // persistence is confirmed before the run is reset.
        await shell.openRecordsFromSheet()
        await expect(shell.recordsBestValue()).toHaveText(
            String(final?.score),
            { timeout: 15000 }
        )
        await shell.recordsBack()
        await shell.expectSheet('Run complete')

        // Belt-and-braces: the save POST returned 2xx. The response
        // event can fire when the HEADERS arrive — before the app
        // processes the body — so the settled status is proven below by
        // polling the app itself.
        await savePost
        // Poll the debug handle's read-only session result: saveStatus
        // leaves 'pending' only when the structured end has committed a
        // settled save — Play again then resets a settled run, never one
        // still pending. The fake clock is paused after runFor, and it
        // fakes the in-page rAF this poll's default polling waits on,
        // so resume first: no faked time is needed past the run's death
        // (the run is over and the POST has settled).
        await page.clock.resume()
        await page.waitForFunction(() => {
            const r = (
                window as unknown as {
                    snakeGame?: {
                        getResult?: () => { saveStatus?: string } | null
                    }
                }
            ).snakeGame?.getResult?.()
            return !!r && r.saveStatus !== 'pending'
        })

        // Play again → the Start sheet, whose Records opens the bottom
        // sheet; Back returns to the SAME Start dialog.
        await shell.sheet.getByRole('button', { name: 'Play again' }).click()
        await shell.expectStartSheet()

        await shell.openRecordsFromSheet()
        // Bottom sheet: pinned to the viewport's bottom edge (the safe
        // area is 0 in tests).
        const sheetBox = await shell.sheet.boundingBox()
        requireBox(sheetBox, 'Records sheet is rendered')
        const viewportHeight = page.viewportSize()?.height ?? 0
        expect(viewportHeight).toBeGreaterThan(0)
        expect(sheetBox.y + sheetBox.height).toBeGreaterThanOrEqual(
            viewportHeight - 2
        )

        // Saved best + the test user's row — the real persisted values.
        // The score is asserted EXACTLY on the named row's score cell:
        // a wrong score elsewhere in the row must not pass.
        await expect(shell.recordsBestValue()).toHaveText(
            String(final?.score),
            { timeout: 15000 }
        )
        const row = shell.sheet
            .locator('.std-rows > div')
            .filter({ hasText: RECORDS_NAME })
            .first()
        await expect(row.locator('dd')).toHaveText(String(final?.score))

        await shell.recordsBack()
        await shell.expectStartSheet()
    })

    test('account bar: guest link, signed-in trigger, clamped menu, logout', async ({
        page,
    }) => {
        // Clock design (see the file header): installed before the first
        // goto at the fixed T0; the freeze happens after the signed-in
        // reload and BEFORE Start — PAUSE_AT is minutes beyond any real
        // elapsed time, so pauseAt can never fast-forward into the past,
        // and afterwards the run cannot end no matter how slowly the
        // account steps below complete. The logout reload then raises the
        // game's beforeunload guard — a real user confirms it.
        await page.clock.install({ time: T0 })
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

        await page.clock.pauseAt(PAUSE_AT)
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

/**
 * Standard game shell coverage — Mine Grid (HPA-1293, second pilot):
 * start sheet + difficulty tiers, playing layout on both viewports, real
 * reveal/flag input, the nonpausable Help/Records rule, deterministic
 * loss/win/timeout terminals, replay, records and the real reward above
 * the Start sheet. Same clock design as the Snake scenarios above: the
 * fake clock is installed BEFORE the first goto() at T0 and paused at
 * PAUSE_AT before Start, so live reads and terminal runs cannot race the
 * 180/300/600s countdowns; the timeout scenario advances the paused
 * clock across the whole Easy preset. Normal play uses REAL input
 * (mouse / touch taps / keyboard); the `window.mineGridGame` debug
 * handle is only READ — to pick the deterministic mine/hidden-safe cells
 * and to poll settled saves — never to drive gameplay.
 *
 * Deterministic mine layouts: every scenario that picks cells off the
 * materialized board (input, flag, replay, record-line and record-loss
 * scenarios) installs a small mulberry32 PRNG over `Math.random` via
 * `page.addInitScript` BEFORE navigation (see `seedMineGridRandom`); a
 * constant draw would degenerate the Fisher–Yates shuffle into clusters,
 * so MG_SEED was verified against the real placeMines flood behavior:
 * the first reveal never finishes the game and always leaves hidden safe
 * cells for the later picks (mine cells are never flood-revealed). Each
 * run also rewinds the PRNG to the seed immediately before Start (see
 * `resetMineGridSeed`) — the seed is page-wide, and page-wide consumers
 * (achievement cards draw 60 values per card) must not shift later runs'
 * offsets. Each scenario verifies its layout from fresh `getState()`
 * reads — every seeded first reveal runs the strict
 * `expectSeededFirstReveal` guard (playing state plus the seed's exact
 * hidden-safe/hidden-mine counts, simulated from the real placeMines +
 * flood logic) and the pick helpers throw a clear message if the layout
 * ever diverges.
 *
 * Known brief-vs-product divergence (Input scenario): the plan text
 * expects tapping a FLAGGED safe cell in Reveal mode to reveal it, but
 * the model deliberately rejects reveals of flagged cells (standard
 * Minesweeper protection: MineGridGame.revealCell returns false for a
 * flagged cell and the flood reveal skips them — behavior identical
 * before and after the shell migration). The scenario below asserts the
 * real protective no-op and then reveals a hidden safe cell instead.
 */

/** Preset tiers with the exact Start-sheet radio labels and HUD values. */
const MG_DIFFICULTIES = {
    easy: { label: 'Easy · 8×8', cells: 64, mines: 8, safe: 56 },
    medium: { label: 'Medium · 10×10', cells: 100, mines: 15, safe: 85 },
    hard: { label: 'Hard · 12×12', cells: 144, mines: 24, safe: 120 },
} as const

const MG_KICKER = 'N°·23 · Abyssal'
const MG_TITLE = 'Mine Grid'
/** The Help/Records sheets' nonpausable warning, verbatim. */
const MG_TIME_NOTE = 'Time keeps running while this sheet is open.'
/**
 * Seed for the mulberry32 PRNG that replaces `Math.random` in the
 * cell-picking scenarios. Verified against the real placeMines flood
 * behavior for every consuming scenario — each run draws from offset 0
 * (Medium (5,5) and (4,4) first reveals, Hard (5,5), and the Easy
 * two-run flow: run 1's win loop materializes at (0,0), run 2's
 * detonation at (5,5)): the first reveal never clears the board and 35+
 * hidden safe cells always remain for the later picks.
 */
const MG_SEED = 1

/**
 * Expected mine coordinates per (difficulty, first-reveal cell) at
 * MG_SEED drawing from offset 0 — simulated against the real
 * placeMines Fisher–Yates shuffle (sorted row-major). The counts
 * alone cannot pin the layout: a one-draw offset shift (e.g. Medium
 * (5,5)) leaves every hidden count identical while moving mines, so
 * the strict first-reveal guard compares the exact coordinates too.
 */
const MG_EXPECTED_MINES: Record<string, string[]> = {
    'easy:0,0': ['2,0', '2,6', '3,3', '3,6', '5,2', '5,4', '7,0', '7,5'],
    'easy:5,5': ['1,7', '2,5', '3,2', '3,5', '5,1', '5,3', '7,0', '7,5'],
    'medium:4,4': [
        '0,7',
        '2,0',
        '2,3',
        '2,7',
        '4,2',
        '6,5',
        '6,9',
        '7,4',
        '7,5',
        '8,0',
        '8,2',
        '8,6',
        '9,6',
        '9,8',
        '9,9',
    ],
    'medium:5,5': [
        '0,7',
        '2,0',
        '2,3',
        '2,7',
        '4,2',
        '6,5',
        '6,9',
        '7,4',
        '7,5',
        '8,0',
        '8,2',
        '8,6',
        '9,6',
        '9,8',
        '9,9',
    ],
    'hard:5,5': [
        '0,1',
        '0,10',
        '1,2',
        '1,5',
        '2,0',
        '3,1',
        '3,8',
        '3,9',
        '4,5',
        '4,6',
        '5,1',
        '6,7',
        '8,1',
        '8,4',
        '8,7',
        '9,1',
        '9,4',
        '9,6',
        '9,7',
        '10,0',
        '10,8',
        '10,11',
        '11,0',
        '11,4',
    ],
}

interface MgCell {
    row: number
    col: number
}

interface MgDebugCell {
    hasMine: boolean
    revealed: boolean
    flagged: boolean
}

interface MgDebugState {
    isActive: boolean
    isPaused: boolean
    isGameOver: boolean
    gameStarted: boolean
    minesPlaced: boolean
    difficulty: string
    result: string
    flagsPlaced: number
    revealedSafeCells: number
    timeRemaining: number
    board: MgDebugCell[][]
}

/** Read-only projection of the mine grid model via the debug handle. */
async function mineGridState(page: Page) {
    return page.evaluate(() => {
        const state = (
            window as unknown as {
                mineGridGame?: { getState?: () => MgDebugState | undefined }
            }
        ).mineGridGame?.getState?.()
        if (!state) {
            return null
        }
        return {
            isActive: state.isActive === true,
            isPaused: state.isPaused === true,
            isGameOver: state.isGameOver === true,
            gameStarted: state.gameStarted === true,
            minesPlaced: state.minesPlaced === true,
            difficulty: String(state.difficulty),
            result: String(state.result),
            flagsPlaced: Number(state.flagsPlaced),
            revealedSafeCells: Number(state.revealedSafeCells),
            timeRemaining: Number(state.timeRemaining),
        }
    })
}

/** Locator for one board cell by model coordinates (real-input target). */
function mgCell(page: Page, cell: MgCell) {
    return page.locator(
        `#mine-grid-board button[data-row="${cell.row}"][data-col="${cell.col}"]`
    )
}

/** First hidden, unflagged, non-mine cell — a read-only pick for the next
 * real click (mine layouts are otherwise nondeterministic). */
async function findHiddenSafeCell(page: Page): Promise<MgCell | null> {
    return page.evaluate(() => {
        const state = (
            window as unknown as {
                mineGridGame?: { getState?: () => MgDebugState | undefined }
            }
        ).mineGridGame?.getState?.()
        if (!state?.board) {
            return null
        }
        for (let row = 0; row < state.board.length; row += 1) {
            for (let col = 0; col < state.board[row].length; col += 1) {
                const cell = state.board[row][col]
                if (!cell.hasMine && !cell.revealed && !cell.flagged) {
                    return { row, col }
                }
            }
        }
        return null
    })
}

/** First hidden, unflagged mine cell — the deterministic loss pick. */
async function findMineCell(page: Page): Promise<MgCell | null> {
    return page.evaluate(() => {
        const state = (
            window as unknown as {
                mineGridGame?: { getState?: () => MgDebugState | undefined }
            }
        ).mineGridGame?.getState?.()
        if (!state?.board) {
            return null
        }
        for (let row = 0; row < state.board.length; row += 1) {
            for (let col = 0; col < state.board[row].length; col += 1) {
                const cell = state.board[row][col]
                if (cell.hasMine && !cell.revealed && !cell.flagged) {
                    return { row, col }
                }
            }
        }
        return null
    })
}

/**
 * Install the seeded PRNG (mulberry32) over `Math.random` — must run
 * BEFORE navigation so placeMines draws from the deterministic sequence.
 * Also exposes `window.__mgSeedReset` so each run can rewind the
 * sequence to the seed (`resetMineGridSeed`) regardless of how many
 * draws page-wide consumers made in the meantime.
 */
async function seedMineGridRandom(page: Page) {
    await page.addInitScript(seed => {
        let state = seed >>> 0
        Math.random = () => {
            state = (state + 0x6d2b79f5) | 0
            let t = Math.imul(state ^ (state >>> 15), 1 | state)
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296
        }
        const hookWindow = window as unknown as {
            __mgSeedReset?: () => void
        }
        hookWindow.__mgSeedReset = () => {
            state = seed >>> 0
        }
    }, MG_SEED)
}

/**
 * Rewind the seeded PRNG to MG_SEED immediately before a run starts, so
 * that run's placeMines always consumes the same initial sequence:
 * `Math.random` is seeded page-wide, and other consumers would otherwise
 * shift the offset — react-dom's module init draws 2 values while the
 * island hydration chunk initializes (a race when the reset fires right
 * after goto), and achievement cards draw 60 values per card. So this
 * FIRST waits until the Start sheet's session is mounted (the difficulty
 * radios enable only then — same signal as `selectDifficulty`) and only
 * then rewinds, making every run's placeMines start at offset 0.
 */
async function resetMineGridSeed(page: Page) {
    await expect(
        page.getByRole('radio', {
            name: MG_DIFFICULTIES.medium.label,
            exact: true,
        })
    ).toBeEnabled({ timeout: 15000 })
    await page.evaluate(() => {
        const reset = (window as unknown as { __mgSeedReset?: () => void })
            .__mgSeedReset
        if (typeof reset !== 'function') {
            throw new Error(
                'seeded Math.random init script missing (no window.__mgSeedReset)'
            )
        }
        reset()
    })
}

/**
 * Hold a signed-in scenario's INITIAL best lookup until the Records
 * entry refresh has superseded it, then prove the refreshed result
 * was APPLIED before Start captures its baseline (parity with the
 * Snake record-line gate): the held first response is a poisoned 999
 * the generation guard discards once the refresh starts, and with no
 * cached best row the 'No score yet' cell can only appear when the
 * refresh applied as non-loading, error-free null data. Without this,
 * a still-pending initial GET at Start captures an unknown baseline
 * and the first-run record line renders 'Previous best: —'.
 * Later best lookups continue to the real API.
 */
async function holdInitialBestLookup(page: Page) {
    let bestLookupCount = 0
    let releaseInitialBest!: () => void
    const initialBestGate = new Promise<void>(resolve => {
        releaseInitialBest = resolve
    })
    await page.route('**/api/scores/best?*', async route => {
        bestLookupCount += 1
        if (bestLookupCount === 1) {
            await initialBestGate
            await route.fulfill({ json: { bestScore: 999 } })
            return
        }
        if (bestLookupCount === 2) {
            await route.fulfill({ json: { bestScore: null } })
            return
        }
        await route.continue()
    })
    return {
        count: () => bestLookupCount,
        release: () => releaseInitialBest(),
    }
}

/** Drive the applied-best gate: hold → Records entry refresh → release → back to Start. */
async function awaitAppliedInitialBest(
    shell: GameShellPage,
    gate: Awaited<ReturnType<typeof holdInitialBestLookup>>
) {
    await expect.poll(() => gate.count(), { timeout: 15000 }).toBe(1)
    await shell.openRecordsFromSheet()
    await expect.poll(() => gate.count(), { timeout: 15000 }).toBe(2)
    gate.release()
    await expect(shell.recordsBestValue()).toHaveText('No score yet', {
        timeout: 15000,
    })
    await expect(
        shell.sheet.getByText('Could not load your best score.')
    ).toHaveCount(0)
    await shell.recordsBack()
    await shell.expectStartSheet()
}

/**
 * Isolated leaderboard fixture for Mine Grid named-row assertions:
 * the records scenarios' rows score 0, which the shared top-10 board
 * (score-descending, limit 10) may legitimately exclude once ten
 * positive Mine Grid scores exist in the E2E DB. The save itself and
 * the personal-best read stay on the real API; only the leaderboard
 * rows are isolated here so the named-row checks cannot depend on
 * unrelated DB state.
 */
async function mockMineGridLeaderboard(page: Page, name: string) {
    await page.route(
        url =>
            url.pathname === '/api/leaderboard' &&
            url.searchParams.get('gameId') === 'mine_grid',
        async route => {
            await route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify({
                    gameId: 'mine_grid',
                    gameName: 'Mine Grid',
                    leaderboard: [
                        {
                            rank: 1,
                            name,
                            username: null,
                            score: 0,
                            created_at: '2026-01-01T00:00:00.000Z',
                            image: null,
                        },
                    ],
                }),
            })
        }
    )
}

/**
 * Divergence guard for EVERY seeded run's FIRST reveal: the run must
 * still be playing (a first-reveal flood must never clear or end the
 * board) and the seed's verified layout must hold — exactly
 * `expectedSafe` hidden safe cells, `expectedMines` hidden mines AND
 * the exact mine coordinates (all simulated against the real
 * placeMines + flood logic with MG_SEED drawing from offset 0; see
 * the task report). Failures name the seed, the difficulty and the
 * revealed cell.
 */
async function expectSeededFirstReveal(
    page: Page,
    difficulty: string,
    firstCell: MgCell,
    expectedSafe: number,
    expectedMines: number
) {
    const state = await mineGridState(page)
    expect(
        state?.result,
        `seeded Mine Grid layout diverged (MG_SEED=${MG_SEED}, ${difficulty}): the first reveal at (${firstCell.row},${firstCell.col}) ended the run with result "${state?.result}"`
    ).toBe('playing')
    expect(
        state?.isGameOver,
        `seeded Mine Grid layout diverged (MG_SEED=${MG_SEED}, ${difficulty}): the first reveal at (${firstCell.row},${firstCell.col}) ended the run`
    ).toBe(false)
    const counts = await page.evaluate(() => {
        const state = (
            window as unknown as {
                mineGridGame?: { getState?: () => MgDebugState | undefined }
            }
        ).mineGridGame?.getState?.()
        if (!state?.board) {
            return null
        }
        let safe = 0
        let mines = 0
        const mineCoords: string[] = []
        for (let r = 0; r < state.board.length; r += 1) {
            for (let c = 0; c < state.board[r].length; c += 1) {
                const cell = state.board[r][c]
                if (cell.hasMine) {
                    mineCoords.push(`${r},${c}`)
                }
                if (!cell.revealed && !cell.flagged) {
                    if (cell.hasMine) {
                        mines += 1
                    } else {
                        safe += 1
                    }
                }
            }
        }
        return { safe, mines, mineCoords }
    })
    expect(
        counts,
        `seeded Mine Grid layout diverged (MG_SEED=${MG_SEED}, ${difficulty}, first reveal (${firstCell.row},${firstCell.col})): no board state after the reveal`
    ).not.toBeNull()
    expect(
        counts?.safe,
        `seeded Mine Grid layout diverged (MG_SEED=${MG_SEED}, ${difficulty}, first reveal (${firstCell.row},${firstCell.col})): hidden safe cells`
    ).toBe(expectedSafe)
    expect(
        counts?.mines,
        `seeded Mine Grid layout diverged (MG_SEED=${MG_SEED}, ${difficulty}, first reveal (${firstCell.row},${firstCell.col})): hidden mines`
    ).toBe(expectedMines)
    // Exact mine coordinates: matching counts do not pin the layout (a
    // shifted PRNG offset can move mines while keeping every count).
    const expectedMineCoords =
        MG_EXPECTED_MINES[
            `${difficulty.toLowerCase()}:${firstCell.row},${firstCell.col}`
        ]
    expect(
        expectedMineCoords,
        `no expected mine fixture for ${difficulty} first reveal (${firstCell.row},${firstCell.col})`
    ).toBeDefined()
    expect(
        counts?.mineCoords,
        `seeded Mine Grid layout diverged (MG_SEED=${MG_SEED}, ${difficulty}, first reveal (${firstCell.row},${firstCell.col})): mine coordinates`
    ).toEqual(expectedMineCoords)
}

/**
 * Deterministic loss with real clicks: the first reveal is safe by
 * construction (placeMines never mines the first-clicked cell) and
 * materializes the layout, so the handle read below finds a real mine to
 * click in Reveal mode. The caller asserts the Mine Detonated sheet.
 * `expected` carries the caller tier's exact simulated hidden-safe and
 * hidden-mine counts at the strict first-reveal guard (see
 * `expectSeededFirstReveal`) — the run must still be playing there.
 */
async function runToMineDetonation(
    page: Page,
    expected: { difficulty: string; hiddenSafe: number; hiddenMines: number }
) {
    await mgCell(page, { row: 5, col: 5 }).click()
    await expectSeededFirstReveal(
        page,
        expected.difficulty,
        { row: 5, col: 5 },
        expected.hiddenSafe,
        expected.hiddenMines
    )
    const mine = await findMineCell(page)
    expect(mine, 'a mine cell exists after the first reveal').not.toBeNull()
    await mgCell(page, mine as MgCell).click()
}

/**
 * Pick a difficulty tier on the Start sheet: the radio input rides
 * visually hidden inside its segment label, so the click goes through the
 * visible label like a real user's (enabled once the session is mounted).
 */
async function selectDifficulty(shell: GameShellPage, label: string) {
    const radio = shell.page.getByRole('radio', { name: label, exact: true })
    await expect(radio).toBeEnabled({ timeout: 15000 })
    await shell.sheet.getByText(label, { exact: true }).click()
    await expect(radio).toBeChecked()
}

/** HUD Time text as seconds (MM:SS). */
async function mgHudSeconds(page: Page) {
    const text = await page.locator('#mine-grid-time').textContent()
    const match = text?.match(/^(\d{2}):(\d{2})$/)
    expect(match, `HUD time ${text} reads MM:SS`).not.toBeNull()
    return Number(match?.[1]) * 60 + Number(match?.[2])
}

/**
 * Playing-layout gate (scenario 2): the square host inside the viewport
 * (shared expectGeometry) plus the #mine-grid-board grid itself square,
 * fully in the viewport, and containing every cell box — no clipping or
 * overflow on any tier or viewport. The dock must ALSO be fully inside
 * the viewport on every tier (the shared gate only proves it sits below
 * the board — a dock hanging below the fold would pass that), and the
 * playing page must fit without document scrolling.
 */
async function expectBoardLayout(shell: GameShellPage, expectedCells: number) {
    await shell.expectGeometry({ barHeight: BAR_HEIGHT })
    await shell.expectNoHorizontalOverflow()
    await shell.expectFullyInView(shell.dock, 'Reveal/Flag dock')
    const playingScroll = await shell.page.evaluate(() => ({
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
    }))
    expect(
        playingScroll.scrollHeight,
        'playing page has no vertical document scroll'
    ).toBeLessThanOrEqual(playingScroll.clientHeight)
    const metrics = await shell.page.evaluate(() => {
        const board = document.getElementById('mine-grid-board')
        if (!board) {
            return null
        }
        const b = board.getBoundingClientRect()
        let cells = 0
        let outside = 0
        for (const cell of board.querySelectorAll('button[data-row]')) {
            cells += 1
            const r = cell.getBoundingClientRect()
            if (
                r.left < b.left - 0.5 ||
                r.right > b.right + 0.5 ||
                r.top < b.top - 0.5 ||
                r.bottom > b.bottom + 0.5
            ) {
                outside += 1
            }
        }
        return {
            width: b.width,
            height: b.height,
            left: b.left,
            top: b.top,
            right: b.right,
            bottom: b.bottom,
            cells,
            outside,
            viewport: { width: innerWidth, height: innerHeight },
        }
    })
    if (!metrics) {
        throw new Error('#mine-grid-board is not rendered')
    }
    expect(
        Math.abs(metrics.width - metrics.height),
        'board grid is square'
    ).toBeLessThanOrEqual(1)
    expect(metrics.cells, 'every tier cell is rendered').toBe(expectedCells)
    expect(metrics.outside, 'no cell leaves the board box').toBe(0)
    expect(metrics.left).toBeGreaterThanOrEqual(0)
    expect(metrics.top).toBeGreaterThanOrEqual(BAR_HEIGHT)
    expect(metrics.right).toBeLessThanOrEqual(metrics.viewport.width)
    expect(metrics.bottom).toBeLessThanOrEqual(metrics.viewport.height)
}

test.describe('Standard game shell — Sudoku (phone 390×844 touch)', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    let shell: GameShellPage

    test.beforeEach(({ page }) => {
        shell = new GameShellPage(page, {
            path: '/sudoku',
            boardId: 'sudoku-container',
            debugHandle: 'sudokuGame',
        })
    })

    /** Read-only sudoku state via the debug handle (never drives input). */
    async function sudokuState(page: Page) {
        return page.evaluate(() => {
            const state = (
                window as unknown as {
                    sudokuGame?: {
                        getState?: () => {
                            isPaused?: boolean
                            grid?: {
                                cells?: {
                                    value: number | null
                                    isGiven?: boolean
                                }[][]
                                selectedCell?: {
                                    row: number
                                    col: number
                                } | null
                            }
                        }
                    }
                }
            ).sudokuGame?.getState?.()
            if (!state?.grid?.cells) {
                return null
            }
            return {
                isPaused: state.isPaused === true,
                selectedCell: state.grid.selectedCell ?? null,
                cells: state.grid.cells,
            }
        })
    }

    /** Coordinates of the first playable (non-given) cell, via state. */
    async function firstPlayableCell(page: Page) {
        const state = await sudokuState(page)
        if (!state) {
            throw new Error('sudoku state unavailable')
        }
        for (let row = 0; row < 9; row += 1) {
            for (let col = 0; col < 9; col += 1) {
                if (!state.cells[row][col].isGiven) {
                    return { row, col }
                }
            }
        }
        throw new Error('no playable cell found')
    }

    function cellLocator(page: Page, cell: { row: number; col: number }) {
        return page.locator(
            `.sudoku-cell[data-row="${cell.row}"][data-col="${cell.col}"]`
        )
    }

    test('the square board fits 390px and the touch pad places and clears', async ({
        page,
    }) => {
        // Island hydration + geometry under parallel workers.
        test.setTimeout(60_000)
        await shell.goto()
        await expect(shell.title).toHaveText('Sudoku')
        // The old fixed 450px container overflowed this viewport; the
        // square host must keep the document overflow-free.
        await shell.expectNoHorizontalOverflow()

        await shell.start()
        await shell.expectNoSheet()
        // Touch-only dock visible, desktop hint hidden, square board.
        await shell.expectGeometry({ barHeight: BAR_HEIGHT })
        await expect(shell.hint).toBeHidden()

        // Select a real playable cell, place a 5 through the pad, clear it
        // again — real touch input only.
        const cell = cellLocator(page, await firstPlayableCell(page))
        await cell.tap()
        await shell.dock.getByRole('button', { name: 'Enter 5' }).tap()
        await expect(cell).toHaveText('5')

        // The placement released the selection; reselect, then clear.
        await cell.tap()
        await shell.dock.getByRole('button', { name: 'Clear cell' }).tap()
        await expect(cell).toHaveText('')
    })

    test('an open Help sheet blocks P and digit keys behind it', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await shell.goto()
        await shell.start()
        await shell.expectNoSheet()

        // Arm both leak paths first: a selected cell (a stray '1' would
        // place into it) and a live run (Help auto-pauses it; a stray 'p'
        // would resume beneath the sheet).
        const cell = cellLocator(page, await firstPlayableCell(page))
        await cell.tap()
        const target = await sudokuState(page)
        const selected = target?.selectedCell
        expect(selected).toBeDefined()
        if (!selected) {
            throw new Error('no selected cell')
        }

        await shell.openHelpFromTools()
        await shell.expectSheet('How to play')

        await page.keyboard.press('1')
        await page.keyboard.press('p')

        const blocked = await sudokuState(page)
        expect(blocked?.isPaused).toBe(true)
        expect(blocked?.selectedCell).toEqual(selected)
        expect(blocked?.cells[selected.row][selected.col].value).toBeNull()

        // Back on the board (Help resumes the paused run on close) the
        // same keys reach the game again.
        await page.getByRole('button', { name: 'Got it' }).click()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await page.keyboard.press('1')
        await expect(cell).toHaveText('1')
        await page.keyboard.press('p')
        await expect
            .poll(async () => (await sudokuState(page))?.isPaused)
            .toBe(true)
    })

    test('all 81 cells stay inside the square host and are hittable at 320×568', async ({
        page,
    }) => {
        // Regression for the clipped-row report: the shell shrinks the
        // square host to ~260px here; digit rows must not force the grid
        // taller than the host (overflow:hidden would hide outer rows).
        test.setTimeout(90_000)
        await page.setViewportSize({ width: 320, height: 568 })
        for (const label of ['Medium · 30', 'Easy · 40']) {
            await shell.goto()
            const start = shell.sheet.getByRole('button', {
                name: 'Start',
                exact: true,
            })
            await expect(start).toBeEnabled({ timeout: 15000 })
            await shell.sheet.getByText(label, { exact: true }).click()
            await expect(
                shell.sheet.getByRole('radio', { name: label })
            ).toBeChecked()
            await start.click()
            await expect(shell.sheet).not.toBeVisible()

            const metrics = await page.evaluate(() => {
                const host = document.querySelector('.std-board-host')
                const cells = Array.from(
                    document.querySelectorAll('.sudoku-cell')
                )
                if (!host) {
                    return null
                }
                const hr = host.getBoundingClientRect()
                let outside = 0
                let unreachable = 0
                for (const cell of cells) {
                    const r = cell.getBoundingClientRect()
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
                    if (!(hit instanceof Element) || !cell.contains(hit)) {
                        unreachable += 1
                    }
                }
                return {
                    count: cells.length,
                    outside,
                    unreachable,
                    width: hr.width,
                    height: hr.height,
                }
            })
            expect(metrics).not.toBeNull()
            expect(metrics?.count).toBe(81)
            expect(metrics?.outside).toBe(0)
            expect(metrics?.unreachable).toBe(0)
            expect(
                Math.abs((metrics?.width ?? 0) - (metrics?.height ?? 0))
            ).toBeLessThanOrEqual(1)
            await shell.expectNoHorizontalOverflow()
        }
    })
})

test.describe('Standard game shell — Mine Grid (desktop 1280×800)', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    let shell: GameShellPage

    test.beforeEach(({ page }) => {
        shell = new GameShellPage(page, {
            path: '/mine-grid',
            boardId: 'game-board',
            debugHandle: 'mineGridGame',
        })
    })

    test('start sheet: difficulty radios, denominators, fonts, geometry, no pause tool', async ({
        page,
    }) => {
        // Fake clock from the start: the closing Hard-run check advances
        // the run's faked 1 s timer interval, which must be created under
        // the installed clock.
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.expectShell({ kicker: MG_KICKER, title: MG_TITLE })
        await shell.expectSheet(MG_TITLE, { timeout: 30_000 })

        // Escape must not dismiss a mandatory sheet.
        await page.keyboard.press('Escape')
        await shell.expectSheet(MG_TITLE)

        // The whole Start sheet fits without document scrolling.
        const scroll = await page.evaluate(() => ({
            scrollHeight: document.documentElement.scrollHeight,
            clientHeight: document.documentElement.clientHeight,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
        }))
        expect(scroll.scrollHeight).toBeLessThanOrEqual(scroll.clientHeight)
        expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth)

        // Difficulty radios: Medium is the default tier (the group stays
        // disabled until the island has mounted the session).
        const easy = page.getByRole('radio', {
            name: MG_DIFFICULTIES.easy.label,
            exact: true,
        })
        const medium = page.getByRole('radio', {
            name: MG_DIFFICULTIES.medium.label,
            exact: true,
        })
        const hard = page.getByRole('radio', {
            name: MG_DIFFICULTIES.hard.label,
            exact: true,
        })
        await expect(medium).toBeEnabled({ timeout: 15000 })
        await expect(medium).toBeChecked()
        await expect(easy).not.toBeChecked()
        await expect(hard).not.toBeChecked()

        // Medium denominators + the idle 300 s timer base.
        await expect(page.locator('#mine-grid-flags')).toHaveText('0/15')
        await expect(page.locator('#mine-grid-safe')).toHaveText('0/85')
        await expect(page.locator('#mine-grid-time')).toHaveText('05:00')
        await expect(shell.timerBar).toBeVisible()
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '100')

        // Selecting Hard swaps the denominators and the timer base to the
        // 600 s preset while the run stays idle.
        await shell.sheet
            .getByText(MG_DIFFICULTIES.hard.label, { exact: true })
            .click()
        await expect(hard).toBeChecked()
        await expect(medium).not.toBeChecked()
        await expect(page.locator('#mine-grid-flags')).toHaveText('0/24')
        await expect(page.locator('#mine-grid-safe')).toHaveText('0/120')
        await expect(page.locator('#mine-grid-time')).toHaveText('10:00')

        // Font roles: Fraunces display title, Inter UI, JetBrains Mono HUD.
        const fonts = await shell.computedFonts()
        expect(fonts.title).toContain('Fraunces')
        expect(fonts.body).toContain('Inter')
        expect(fonts.hudValue).toContain('JetBrains Mono')

        await shell.expectGeometry({ barHeight: BAR_HEIGHT })
        await shell.expectNoHorizontalOverflow()
        // Nonpausable game: no Pause tool in the title row, ever.
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toHaveCount(0)

        // The bar's fraction base is the SELECTED preset, never a hidden
        // constant: start the Hard run and advance 120 s of the 600 s
        // preset — the bar must read 80%. A base of any other duration
        // would clamp to 100% instead.
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await page.clock.runFor(120_000)
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '80')
        await expect(page.locator('#mine-grid-time')).toHaveText('08:00')
    })

    test('playing layout holds for the Easy, Medium and Hard boards', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        for (const tier of [
            MG_DIFFICULTIES.easy,
            MG_DIFFICULTIES.medium,
            MG_DIFFICULTIES.hard,
        ]) {
            await shell.goto()
            await shell.expectSheet(MG_TITLE, { timeout: 30_000 })
            await selectDifficulty(shell, tier.label)
            // The tier is visible in the idle HUD denominators before Start.
            await expect(page.locator('#mine-grid-flags')).toHaveText(
                `0/${tier.mines}`
            )
            await expect(page.locator('#mine-grid-safe')).toHaveText(
                `0/${tier.safe}`
            )
            await shell.start()
            await shell.expectNoSheet()
            await shell.expectBoardFocused()
            await expectBoardLayout(shell, tier.cells)
            // Still no Pause tool while a run is live.
            await expect(
                page.getByRole('button', { name: 'Pause', exact: true })
            ).toHaveCount(0)
        }
    })

    test('dock flag/reveal, right-click flag and keyboard focus', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await resetMineGridSeed(page)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Keyboard FIRST (while the host still holds the post-Start focus):
        // Tab reaches the first cell — cells are buttons.
        await page.keyboard.press('Tab')
        const focused = await page.evaluate(() => {
            const el = document.activeElement
            return el instanceof HTMLButtonElement &&
                el.classList.contains('mine-grid-cell')
                ? { row: el.dataset.row, col: el.dataset.col }
                : null
        })
        expect(focused).toEqual({ row: '0', col: '0' })

        // The dock is live while the run is on; Reveal is the default mode.
        const reveal = page.getByRole('button', { name: 'Reveal', exact: true })
        const flag = page.getByRole('button', { name: 'Flag', exact: true })
        await expect(reveal).toBeEnabled({ timeout: 15000 })
        await expect(reveal).toHaveAttribute('aria-pressed', 'true')

        // The safe-by-construction first reveal materializes the mines, so
        // every pick below is made against the real layout.
        const firstCell: MgCell = { row: 5, col: 5 }
        await mgCell(page, firstCell).click()
        await expect(mgCell(page, firstCell)).toHaveAttribute(
            'data-state',
            'revealed'
        )
        await expect(page.locator('#mine-grid-safe')).not.toHaveText('0/85')
        // The flag and reveal picks below both come from this layout:
        // the strict first-reveal guard asserts the seed's exact counts
        // (MG_SEED=1 Medium floods exactly 1 cell from (5,5) — 84 hidden
        // safe cells and all 15 mines must remain).
        await expectSeededFirstReveal(page, 'Medium', firstCell, 84, 15)

        // Dock Flag on a READ-PICKED hidden SAFE cell → flagged; the HUD
        // flag count follows.
        await flag.click()
        await expect(flag).toHaveAttribute('aria-pressed', 'true')
        await expect(reveal).toHaveAttribute('aria-pressed', 'false')
        const flaggedCell = await findHiddenSafeCell(page)
        if (!flaggedCell) {
            throw new Error('no hidden safe cell to flag')
        }
        await mgCell(page, flaggedCell).click()
        await expect(mgCell(page, flaggedCell)).toHaveAttribute(
            'data-state',
            'flagged'
        )
        await expect(page.locator('#mine-grid-flags')).toHaveText('1/15')

        // Back to Reveal and click the flagged-SAFE cell on the now
        // materialized board: the model's deliberate protective no-op
        // (revealCell rejects flagged cells — see the block header). The
        // cell must stay flagged — never reveal, never detonate.
        await reveal.click()
        await mgCell(page, flaggedCell).click()
        await expect(mgCell(page, flaggedCell)).toHaveAttribute(
            'data-state',
            'flagged'
        )
        await expect(page.locator('#mine-grid-flags')).toHaveText('1/15')

        // A hidden cell reveals instead; the flag survives it.
        const revealedCell = await findHiddenSafeCell(page)
        if (!revealedCell) {
            throw new Error('no hidden safe cell to reveal')
        }
        await mgCell(page, revealedCell).click()
        await expect(mgCell(page, revealedCell)).toHaveAttribute(
            'data-state',
            'revealed'
        )
        await expect(mgCell(page, flaggedCell)).toHaveAttribute(
            'data-state',
            'flagged'
        )

        // Right-click flags regardless of the selected mode (desktop); the
        // target is a read-picked hidden cell so the flood reveal above
        // cannot have touched it.
        const rightClickTarget = await findHiddenSafeCell(page)
        if (!rightClickTarget) {
            throw new Error('no hidden safe cell for the right-click flag')
        }
        await mgCell(page, rightClickTarget).click({ button: 'right' })
        await expect(mgCell(page, rightClickTarget)).toHaveAttribute(
            'data-state',
            'flagged'
        )
        await expect(page.locator('#mine-grid-flags')).toHaveText('2/15')
    })

    test('help and records never pause; the timer keeps running', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Help from the live board: the sheet opens and the run stays
        // running (nonpausable — no auto-pause).
        await shell.openHelpFromTools()
        await shell.expectSheet('How to play')
        await expect(shell.sheet.locator('.std-sheet-note')).toHaveText(
            MG_TIME_NOTE
        )
        const helpState = await mineGridState(page)
        expect(helpState?.isActive).toBe(true)
        expect(helpState?.isPaused).toBe(false)
        expect(helpState?.isGameOver).toBe(false)

        // Time decreases across a controlled clock advance (the HUD keeps
        // updating behind the modal).
        const before = await mgHudSeconds(page)
        await page.clock.runFor(5000)
        const after = await mgHudSeconds(page)
        expect(after).toBeLessThan(before)
        expect(after).toBeGreaterThanOrEqual(before - 5)

        // Back returns to the live board with the host refocused.
        await shell.helpBack()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Records behaves the same while the run is live.
        await shell.openRecordsFromTools()
        await shell.expectSheet('Records')
        await expect(shell.sheet.locator('.std-sheet-note')).toHaveText(
            MG_TIME_NOTE
        )
        const recordsState = await mineGridState(page)
        expect(recordsState?.isActive).toBe(true)
        expect(recordsState?.isPaused).toBe(false)
        const recordsBefore = await mgHudSeconds(page)
        await page.clock.runFor(3000)
        expect(await mgHudSeconds(page)).toBeLessThan(recordsBefore)
        await shell.recordsBack()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Completion overrides an open sheet: reopen Records, then push
        // the frozen clock past the 300 s preset (the controlled advances
        // above already burned 8 s) — the Results sheet REPLACES the open
        // sheet, proving the run never paused behind the modal.
        await shell.openRecordsFromTools()
        await page.clock.runFor(310_000)
        await shell.expectSheet('Timeout', { timeout: 15000 })
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'results')
    })

    test('mine detonation: results stats and the guest record lines', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        // Non-default tier ON PURPOSE: a replay that silently reset the
        // difficulty back to Medium would be invisible from the default.
        await selectDifficulty(shell, MG_DIFFICULTIES.hard.label)
        await resetMineGridSeed(page)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // The safe-by-construction first reveal materializes the mines so
        // the flag below lands on a KNOWN safe cell (a mine flag would
        // change the Correct-flags stat).
        const firstCell: MgCell = { row: 5, col: 5 }
        await mgCell(page, firstCell).click()
        // Strict first-reveal guard: MG_SEED=1 Hard floods exactly 1 cell
        // from (5,5) — 119 hidden safe cells and all 24 mines must remain
        // for the flag pick below.
        await expectSeededFirstReveal(page, 'Hard', firstCell, 119, 24)
        const safeTarget = await findHiddenSafeCell(page)
        if (!safeTarget) {
            throw new Error('no hidden safe cell to flag')
        }
        await page.getByRole('button', { name: 'Flag', exact: true }).click()
        await mgCell(page, safeTarget).click()
        await expect(mgCell(page, safeTarget)).toHaveAttribute(
            'data-state',
            'flagged'
        )
        await expect(page.locator('#mine-grid-flags')).toHaveText('1/24')

        // A detonation needs a Reveal-mode click, so this run ends in the
        // dock's default mode — proving the mode reset from THAT is
        // vacuous, which is why the Flag-reset proof has its own scenario
        // below (the run there ends with Flag actually selected).
        await page.getByRole('button', { name: 'Reveal', exact: true }).click()
        // (5,5) is already revealed — the re-click is a no-op and the
        // strict guard runs with the flagged SAFE cell still on the
        // board: 120 − 1 flooded − 1 flagged = 118 hidden safes, 24 mines.
        await runToMineDetonation(page, {
            difficulty: 'Hard',
            hiddenSafe: 118,
            hiddenMines: 24,
        })
        await shell.expectSheet('Mine Detonated', { timeout: 15000 })

        // Results shows the loss score and the three run stats. The frozen
        // clock never ticked, so Time left is exactly the preset duration
        // (Hard: 10:00). The flagged cell was SAFE, so Correct flags is 0.
        await expect(page.locator('#final-score')).toHaveText('0')
        const rows = shell.sheet.locator('.std-rows > div')
        const safeText = await rows
            .filter({ hasText: 'Safe cells' })
            .locator('dd')
            .textContent()
        expect(
            Number(safeText),
            'at least the first cell stayed revealed'
        ).toBeGreaterThanOrEqual(1)
        await expect(
            rows.filter({ hasText: 'Correct flags' }).locator('dd')
        ).toHaveText('0')
        await expect(
            rows.filter({ hasText: 'Time left' }).locator('dd')
        ).toHaveText('10:00')

        // The guest Results sheet also renders the visible record and
        // save-status lines: unknown baseline record and the sign-in
        // prompt (never a failure alert).
        await expect(shell.resultsRecordValue()).toHaveText('—')
        await expect(
            shell
                .resultsSaveStatus()
                .getByRole('link', { name: 'Sign in to save your scores' })
        ).toHaveAttribute('href', '/login')
        await expect(shell.resultsSaveStatus()).not.toContainText('not saved')

        // Play again → Start sheet: the NON-default difficulty is
        // retained (Medium must NOT come back) and the game is idle —
        // never auto-started. (Dock-mode reset: dedicated scenario below.)
        await shell.playAgain()
        await expect(
            page.getByRole('radio', {
                name: MG_DIFFICULTIES.hard.label,
                exact: true,
            })
        ).toBeChecked()
        await expect(
            page.getByRole('radio', {
                name: MG_DIFFICULTIES.medium.label,
                exact: true,
            })
        ).not.toBeChecked()
        const replayState = await mineGridState(page)
        expect(replayState?.isActive).toBe(false)
        expect(replayState?.gameStarted).toBe(false)
        expect(replayState?.isGameOver).toBe(false)
    })

    test('replay resets a selected Flag mode and keeps the non-default difficulty', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        // Non-default tier ON PURPOSE: a replay that silently reset the
        // difficulty back to Medium would be invisible from the default.
        await selectDifficulty(shell, MG_DIFFICULTIES.hard.label)
        await resetMineGridSeed(page)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // The safe-by-construction first reveal materializes the mines so
        // the flag below lands on a KNOWN safe cell (a mine flag would
        // change the Correct-flags stat).
        const firstCell: MgCell = { row: 5, col: 5 }
        await mgCell(page, firstCell).click()
        // Strict first-reveal guard: MG_SEED=1 Hard floods exactly 1 cell
        // from (5,5) — 119 hidden safe cells and all 24 mines must remain
        // for the Flag-mode flag pick below.
        await expectSeededFirstReveal(page, 'Hard', firstCell, 119, 24)
        const safeTarget = await findHiddenSafeCell(page)
        if (!safeTarget) {
            throw new Error('no hidden safe cell to flag')
        }
        const flag = page.getByRole('button', { name: 'Flag', exact: true })
        await flag.click()
        await expect(flag).toHaveAttribute('aria-pressed', 'true')
        await mgCell(page, safeTarget).click()
        await expect(mgCell(page, safeTarget)).toHaveAttribute(
            'data-state',
            'flagged'
        )
        await expect(page.locator('#mine-grid-flags')).toHaveText('1/24')

        // End the run WITHOUT leaving Flag mode: a Flag-mode click only
        // ever flags (never reveals), so no real input can detonate here —
        // the frozen clock expires the 600 s Hard preset instead.
        await page.clock.runFor(605_000)
        await shell.expectSheet('Timeout', { timeout: 15000 })
        await expect(flag).toHaveAttribute('aria-pressed', 'true')

        // Play again → Start sheet: the NON-default difficulty is retained
        // AND the dock mode resets to Reveal — provable only because the
        // run actually ended with Flag selected (Flag must NOT stay
        // pressed).
        await shell.playAgain()
        await expect(
            page.getByRole('radio', {
                name: MG_DIFFICULTIES.hard.label,
                exact: true,
            })
        ).toBeChecked()
        await expect(
            page.getByRole('radio', {
                name: MG_DIFFICULTIES.medium.label,
                exact: true,
            })
        ).not.toBeChecked()
        await expect(
            page.getByRole('button', { name: 'Reveal', exact: true })
        ).toHaveAttribute('aria-pressed', 'true')
        await expect(flag).toHaveAttribute('aria-pressed', 'false')
        const replayState = await mineGridState(page)
        expect(replayState?.isActive).toBe(false)
        expect(replayState?.gameStarted).toBe(false)
        expect(replayState?.isGameOver).toBe(false)
    })

    test('full clear (easy): cleared results with the exact frozen-clock score', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await selectDifficulty(shell, MG_DIFFICULTIES.easy.label)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Reveal every safe cell with real clicks, each next target read
        // from the board (flood reveals collapse most of the 56 cells).
        for (let step = 0; step < 64; step += 1) {
            const state = await mineGridState(page)
            if (state?.result === 'cleared') {
                break
            }
            if (!state || state.isGameOver) {
                throw new Error('run ended before every safe cell was revealed')
            }
            const target = await findHiddenSafeCell(page)
            if (!target) {
                throw new Error(
                    'no hidden safe cell left but the run has not cleared'
                )
            }
            await mgCell(page, target).click()
        }
        await shell.expectSheet('Cleared', { timeout: 15000 })

        // The frozen clock keeps the full 180 s preset: 56 safe cells × 10
        // + 0 flag points + 180 s × 5 time bonus = 1460 exactly, no flags.
        await expect(page.locator('#final-score')).toHaveText('1460')
        const rows = shell.sheet.locator('.std-rows > div')
        await expect(
            rows.filter({ hasText: 'Safe cells' }).locator('dd')
        ).toHaveText('56')
        await expect(
            rows.filter({ hasText: 'Correct flags' }).locator('dd')
        ).toHaveText('0')
        await expect(
            rows.filter({ hasText: 'Time left' }).locator('dd')
        ).toHaveText('03:00')
    })

    test('timeout (easy): the preset duration expires into the timeout results', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await selectDifficulty(shell, MG_DIFFICULTIES.easy.label)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // No input at all: advance the frozen clock past the 180 s preset;
        // the faked 1 s timer interval ticks down and fires time-up.
        await page.clock.runFor(185_000)
        await shell.expectSheet('Timeout', { timeout: 15000 })

        await expect(page.locator('#final-score')).toHaveText('0')
        const rows = shell.sheet.locator('.std-rows > div')
        await expect(
            rows.filter({ hasText: 'Safe cells' }).locator('dd')
        ).toHaveText('0')
        await expect(
            rows.filter({ hasText: 'Correct flags' }).locator('dd')
        ).toHaveText('0')
        await expect(
            rows.filter({ hasText: 'Time left' }).locator('dd')
        ).toHaveText('00:00')
    })

    test('help during a live run queues the reward until timeout; the reward close restores focus', async ({
        page,
    }) => {
        test.setTimeout(60_000)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await page.clock.pauseAt(PAUSE_AT)
        await selectDifficulty(shell, MG_DIFFICULTIES.easy.label)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Help from the live board (nonpausable — the preset keeps
        // running) and put focus on its close ("Got it") button.
        await shell.openHelpFromTools()
        await shell.expectHeadingFocused()
        await shell.sheet.getByRole('button', { name: 'Got it' }).focus()

        // Burn the preset down to its final seconds BEFORE the reward
        // arrives. Mine Grid is nonpausable even behind Help, so the
        // reward must park in its queue instead of taking input while the
        // clock is still running.
        await page.clock.runFor(177_000)

        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        await page.clock.runFor(800)
        await expect(reward).not.toBeVisible()
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'help')

        // The final tick stops the run: Results REPLACES Help first, then
        // the parked reward presents above Results without any of its
        // auto-dismiss time having burned behind the live run.
        await page.clock.runFor(2400)
        await shell.expectSheet('Timeout')
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'results')
        await expect(reward).toBeVisible()
        await page.clock.runFor(800)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        await shell.expectRewardTopLayer()

        // Continue dismisses the reward; Results stays open and its
        // heading takes focus again.
        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        await page.clock.runFor(1300)
        await expect(reward).not.toBeVisible({ timeout: 15000 })
        await shell.expectSheet('Timeout')
        await shell.expectHeadingFocused()
    })

    test('results record + save lines (signed-in): first run New best, loss rerun shows the previous best value', async ({
        page,
    }) => {
        // Two runs plus settle/refresh gates: explicit headroom under
        // parallel workers (same rationale as the Snake record scenarios).
        test.setTimeout(120_000)
        // Every signInTestUser call creates a FRESH user, so run 1's
        // baseline is a resolved "no record yet".
        await signInTestUser(page)
        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        // Applied-best gate (see holdInitialBestLookup): a still-pending
        // initial GET at Start would capture an unknown baseline and
        // run 1 could not render its First recorded run line.
        const initialBest = await holdInitialBestLookup(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await awaitAppliedInitialBest(shell, initialBest)
        // Easy: run 1 must be a WIN — a loss always scores 0, and a 0
        // could never prove the New best VALUE the rerun is compared
        // against. The frozen clock keeps the full 180 s preset: 56 safe
        // cells × 10 + 180 s × 5 time bonus = 1460 exactly.
        await selectDifficulty(shell, MG_DIFFICULTIES.easy.label)
        await resetMineGridSeed(page)
        await shell.start()
        await shell.expectNoSheet()

        // Reveal every safe cell with real clicks, each next target read
        // from the board (flood reveals collapse most of the 56 cells).
        for (let step = 0; step < 64; step += 1) {
            const state = await mineGridState(page)
            if (state?.result === 'cleared') {
                break
            }
            if (!state || state.isGameOver) {
                throw new Error('run ended before every safe cell was revealed')
            }
            const target = await findHiddenSafeCell(page)
            if (!target) {
                throw new Error(
                    'no hidden safe cell left but the run has not cleared'
                )
            }
            await mgCell(page, target).click()
            // Divergence guard on the FIRST reveal: the verified
            // MG_SEED=1 Easy layout floods 21 cells from (0,0) and must
            // leave exactly 35 hidden safe cells with all 8 mines hidden
            // — a diverged layout must fail here, never pass the win
            // loop below as an instant first-reveal clear.
            if (step === 0) {
                await expectSeededFirstReveal(page, 'Easy', target, 35, 8)
            }
        }
        await shell.expectSheet('Cleared', { timeout: 15000 })
        await expect(page.locator('#final-score')).toHaveText('1460')

        // The save settles to a CONFIRMED save BEFORE Play again, so run
        // 2's pre-run baseline includes this score.
        await shell.waitForSaveSettled('saved')
        // The fresh user's first save earns the real First Sweep
        // achievement (and Clean Scan for the flagless clear); drain the
        // reward dialogs before interacting with the sheet again.
        await shell.dismissAllRewards()

        // Baseline none + confirmed positive save: value None with
        // the VISIBLE New best badge and the saved confirmation.
        await expect(shell.resultsRecordValue()).toHaveText('None')
        await expect(shell.resultsRecord().getByText('New best')).toBeVisible()
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')

        await shell.playAgain()
        // The settle refresh surfaced the saved best before run 2 captures
        // its pre-run baseline from it.
        await expect(shell.sheet.getByText(`Best · 1460`)).toBeVisible({
            timeout: 15000,
        })

        // Run 2 — a loss (score 0 < 1460): detonate a read-picked mine
        // (MG_SEED=1 Easy floods 18 cells from (5,5): 38 hidden safes +
        // all 8 mines at the strict first-reveal guard).
        // Run 1's drained reward cards drew 60 page-wide seeded values
        // per card — rewind the PRNG so this run's placeMines starts at
        // the verified offset 0 again.
        await resetMineGridSeed(page)
        await shell.start()
        await shell.expectNoSheet()
        await runToMineDetonation(page, {
            difficulty: 'Easy',
            hiddenSafe: 38,
            hiddenMines: 8,
        })
        await shell.expectSheet('Mine Detonated', { timeout: 15000 })
        await expect(page.locator('#final-score')).toHaveText('0')

        // The second save must be confirmed BEFORE the badge assertion —
        // an unsettled run could mask a badge appearing after save — and
        // any queued reward drained before the record assertions.
        await shell.waitForSaveSettled('saved')
        await shell.dismissAllRewards()

        // The pre-run baseline (run 1's exact 1460) renders as the
        // previous-best VALUE; the lower loss never shows the New best
        // badge.
        await expect(shell.resultsRecordValue()).toHaveText('1460')
        await expect(shell.resultsRecord().getByText('New best')).toHaveCount(0)
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')
    })

    test('records: seeded best for the signed-in loss run, guest prompt + public board from Start', async ({
        page,
    }) => {
        // Two runs plus settle/refresh gates: explicit headroom under
        // parallel workers (same rationale as the Snake records scenarios).
        test.setTimeout(120_000)
        // Per-attempt unique display name, derived from the seeded
        // user's unique email (parity with the Snake records tests):
        // a constant name would let an earlier attempt's same-score
        // row satisfy the leaderboard assertions below.
        const seededEmail = await signInTestUser(page)
        const MG_RECORDS_NAME = `Mine Grid Records ${seededEmail.split('@')[0]}`
        const response = await page.request.post('/api/user/profile', {
            data: { name: MG_RECORDS_NAME },
        })
        expect(response.status()).toBe(200)

        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        // Applied-best gate (see holdInitialBestLookup): Start must
        // capture the resolved "no record yet" baseline, not an
        // unknown one from a still-pending initial GET.
        const initialBest = await holdInitialBestLookup(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await awaitAppliedInitialBest(shell, initialBest)

        // A real deterministic loss run seeds the data (score 0 — the loss
        // save still settles and feeds Records). MG_SEED=1 Medium floods
        // exactly 1 cell from (5,5): 84 hidden safes + all 15 mines at the
        // strict first-reveal guard inside the detonation helper.
        await resetMineGridSeed(page)
        await shell.start()
        await shell.expectNoSheet()
        await runToMineDetonation(page, {
            difficulty: 'Medium',
            hiddenSafe: 84,
            hiddenMines: 15,
        })
        await shell.expectSheet('Mine Detonated', { timeout: 15000 })
        // The loss save settles before any sheet interaction; drain any
        // reward a first-run challenge could have queued (the modal would
        // otherwise sit over the Results sheet).
        await shell.waitForSaveSettled('saved')
        await shell.dismissAllRewards()

        // The Results sheet renders the visible record + save-status lines
        // for the settled run: a saved 0 is the first recorded run but
        // NEVER a New best badge, and the save line reads the saved
        // confirmation.
        await expect(shell.resultsRecordValue()).toHaveText('None')
        await expect(shell.resultsRecord().getByText('New best')).toHaveCount(0)
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')

        // Results → Records: the personal best equals the saved run's 0
        // (real API) and the leaderboard carries the user's row with
        // the same value — from the isolated fixture, since a 0-score
        // row is not guaranteed a place on the shared top-10 board.
        await mockMineGridLeaderboard(page, MG_RECORDS_NAME)
        await shell.openRecordsFromSheet()
        await expect(shell.recordsBestValue()).toHaveText('0', {
            timeout: 15000,
        })
        const row = shell.sheet
            .locator('.std-rows > div')
            .filter({ hasText: MG_RECORDS_NAME })
            .first()
        await expect(row.locator('dd')).toHaveText('0')
        await shell.recordsBack()
        await shell.expectSheet('Mine Detonated')

        // Drop the seeded session cookie and reload as a guest: from the
        // Start sheet, Records shows the public leaderboard (the same
        // isolated fixture row as the signed-in view above)
        // and a sign-in prompt instead of a personal best, with NO time
        // note (nothing is running).
        await page.context().clearCookies()
        await shell.goto()
        await shell.expectSheet(MG_TITLE, { timeout: 30_000 })
        await shell.openRecordsFromSheet()
        await expect(
            shell.sheet.getByRole('link', {
                name: 'Sign in to track your personal best',
            })
        ).toHaveAttribute('href', '/login')
        await expect(
            shell.sheet.getByText('Personal best', { exact: true })
        ).toHaveCount(0)
        await expect(shell.sheet.locator('.std-sheet-note')).toHaveCount(0)
        // The saved row itself — this attempt's unique name and score,
        // not any other player's visible row.
        const guestRow = shell.sheet
            .locator('.std-rows > div')
            .filter({ hasText: MG_RECORDS_NAME })
            .first()
        await expect(guestRow.locator('dd')).toHaveText('0', {
            timeout: 15000,
        })
        await shell.recordsBack()
        await shell.expectStartSheet()
    })

    test('delayed save after replay: First Sweep appears above the Start sheet, Continue restores focus', async ({
        page,
    }) => {
        test.setTimeout(120_000)
        await signInTestUser(page)
        // Hold the run's score POST so the save is still pending when the
        // player clicks Play again — a pure ordering gate: route.continue()
        // delivers the REAL response (the real First Sweep achievement).
        let releaseSave!: () => void
        const saveGate = new Promise<void>(resolve => {
            releaseSave = resolve
        })
        await page.route('**/api/scores', async route => {
            await saveGate
            await route.continue()
        })
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await page.clock.pauseAt(PAUSE_AT)

        await selectDifficulty(shell, MG_DIFFICULTIES.easy.label)
        await shell.start()
        await shell.expectNoSheet()
        // Real clicks clear the Easy board (score 1460 > 0 → First Sweep).
        for (let step = 0; step < 64; step += 1) {
            const state = await mineGridState(page)
            if (state?.result === 'cleared') {
                break
            }
            if (!state || state.isGameOver) {
                throw new Error('run ended before every safe cell was revealed')
            }
            const target = await findHiddenSafeCell(page)
            if (!target) {
                throw new Error(
                    'no hidden safe cell left but the run has not cleared'
                )
            }
            await mgCell(page, target).click()
        }
        await shell.expectSheet('Cleared', { timeout: 15000 })

        // Play again WITHOUT waiting for the save to settle: the sheet
        // state moves straight to Start while the POST is still held.
        await shell.playAgain()
        await shell.expectStartSheet()

        // Release the save: the structured end carries the fresh user's
        // real First Sweep achievement — its reward must open ABOVE the
        // Start sheet.
        releaseSave()
        const reward = shell.rewardDialog()
        await expect(reward).toBeVisible({ timeout: 15000 })
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        await expect(reward.getByText('First Sweep')).toBeVisible()
        await shell.expectRewardTopLayer()
        await shell.expectSheet(MG_TITLE)

        // Continue dismisses this card; the flagless clear also queues
        // Clean Scan (in-game achievements follow the score ones), and any
        // follow-on card drains through the same helper — then the Start
        // sheet REMAINS open with its heading focused (the late structured
        // end for a superseded run must never reopen Results).
        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        await page.clock.runFor(1300)
        await shell.dismissAllRewards()
        await shell.expectSheet(MG_TITLE)
        await shell.expectHeadingFocused()
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'start')
    })
})

test.describe('Standard game shell — Mine Grid (phone 390×844 touch)', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    let shell: GameShellPage

    test.beforeEach(({ page }) => {
        shell = new GameShellPage(page, {
            path: '/mine-grid',
            boardId: 'game-board',
            debugHandle: 'mineGridGame',
        })
    })

    // F8 (UI-only, non-persisted): a long unbroken leaderboard name must
    // never push the score off-screen — the Records sheet itself must not
    // scroll horizontally at 390px. The leaderboard response is
    // route-mocked (allowed for non-persisted UI tests); the guest flow
    // keeps every real persistence path out of the test.
    test('records sheet with a 100-char unbroken name never scrolls horizontally', async ({
        page,
    }) => {
        const unbrokenName = 'Q'.repeat(100)
        await page.route('**/api/leaderboard*', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    gameId: 'mine-grid',
                    gameName: 'Mine Grid',
                    leaderboard: [
                        {
                            rank: 1,
                            name: unbrokenName,
                            username: null,
                            score: 12345,
                            created_at: '2026-01-01T00:00:00.000Z',
                            image: null,
                        },
                    ],
                }),
            })
        })

        await shell.goto()
        await shell.expectSheet(MG_TITLE, { timeout: 30_000 })
        await shell.openRecordsFromSheet()
        await shell.expectSheet('Records')

        // The mocked row is rendered (the mock serves the real sheet).
        const row = shell.sheet
            .locator('.std-rows > div')
            .filter({ hasText: unbrokenName })
        await expect(row).toHaveCount(1)

        // The Records sheet (the dialog itself) never scrolls sideways.
        const sheetOverflow = await shell.sheet.evaluate(
            (element: HTMLElement) => ({
                scrollWidth: element.scrollWidth,
                clientWidth: element.clientWidth,
            })
        )
        expect(sheetOverflow.scrollWidth).toBeLessThanOrEqual(
            sheetOverflow.clientWidth
        )
        // And the score column stays inside the viewport.
        const scoreBox = await row.locator('dd').boundingBox()
        requireBox(scoreBox, 'leaderboard score cell is rendered')
        expect(scoreBox.x + scoreBox.width).toBeLessThanOrEqual(390)
    })

    test('playing layout holds for the Easy, Medium and Hard boards', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        await shell.goto()
        await shell.expectShell({ kicker: MG_KICKER, title: MG_TITLE })
        // Mine Grid has no Snake D-pad anywhere — the Reveal/Flag dock is
        // the only control band, on touch too. (Checked AFTER navigation:
        // before goto() this would only scan the blank page.)
        await expect(
            page.getByRole('group', { name: 'Direction pad' })
        ).toHaveCount(0)
        // Desktop-only keyboard hint: hidden on the touch viewport.
        await expect(shell.hint).toBeHidden()

        for (const tier of [
            MG_DIFFICULTIES.easy,
            MG_DIFFICULTIES.medium,
            MG_DIFFICULTIES.hard,
        ]) {
            await shell.goto()
            await shell.expectSheet(MG_TITLE, { timeout: 30_000 })
            await selectDifficulty(shell, tier.label)
            await shell.start()
            await shell.expectNoSheet()
            await shell.expectBoardFocused()
            // The board fits and every cell stays inside it; the shared
            // gate also asserts the dock sits BELOW the board without
            // overlap (board bottom ≤ dock top), the dock fully inside
            // the viewport, and no document scroll — for EVERY tier.
            await expectBoardLayout(shell, tier.cells)
        }
    })

    test('dock flag/reveal via touch taps', async ({ page }) => {
        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await resetMineGridSeed(page)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Touch path end-to-end: dock segments and cells respond to taps.
        const reveal = page.getByRole('button', { name: 'Reveal', exact: true })
        const flag = page.getByRole('button', { name: 'Flag', exact: true })
        await expect(reveal).toBeEnabled({ timeout: 15000 })

        // The safe-by-construction first reveal materializes the mines so
        // the flagged cell below is a KNOWN SAFE cell on a real board.
        const firstCell: MgCell = { row: 4, col: 4 }
        await mgCell(page, firstCell).tap()
        await expect(mgCell(page, firstCell)).toHaveAttribute(
            'data-state',
            'revealed'
        )
        // The flag and reveal picks below both come from this layout:
        // the strict first-reveal guard asserts the seed's exact counts
        // (MG_SEED=1 Medium floods 50 cells from (4,4) — 35 hidden safe
        // cells and all 15 mines must remain).
        await expectSeededFirstReveal(page, 'Medium', firstCell, 35, 15)

        // Dock Flag + tap a READ-PICKED hidden safe cell → flagged; the
        // HUD flag count follows.
        await flag.tap()
        await expect(flag).toHaveAttribute('aria-pressed', 'true')
        const flaggedCell = await findHiddenSafeCell(page)
        if (!flaggedCell) {
            throw new Error('no hidden safe cell to flag')
        }
        await mgCell(page, flaggedCell).tap()
        await expect(mgCell(page, flaggedCell)).toHaveAttribute(
            'data-state',
            'flagged'
        )
        await expect(page.locator('#mine-grid-flags')).toHaveText('1/15')

        // Reveal mode + tap the flagged-SAFE cell on the materialized
        // board: the model's deliberate protective no-op (revealCell
        // rejects flagged cells — see the block header). The cell stays
        // flagged — never revealed, never detonated — on touch too.
        await reveal.tap()
        await expect(reveal).toHaveAttribute('aria-pressed', 'true')
        await mgCell(page, flaggedCell).tap()
        await expect(mgCell(page, flaggedCell)).toHaveAttribute(
            'data-state',
            'flagged'
        )
        await expect(page.locator('#mine-grid-flags')).toHaveText('1/15')

        // A hidden cell reveals instead; the flag survives it.
        const revealedCell = await findHiddenSafeCell(page)
        if (!revealedCell) {
            throw new Error('no hidden safe cell to reveal')
        }
        await mgCell(page, revealedCell).tap()
        await expect(mgCell(page, revealedCell)).toHaveAttribute(
            'data-state',
            'revealed'
        )
        await expect(mgCell(page, flaggedCell)).toHaveAttribute(
            'data-state',
            'flagged'
        )
    })

    test('records bottom sheet shows the saved loss run', async ({ page }) => {
        test.setTimeout(120_000)
        // Per-attempt unique display name from the seeded user's
        // email (parity with the desktop records scenario + Snake).
        const seededEmail = await signInTestUser(page)
        const MG_RECORDS_NAME = `Mine Grid Records Phone ${seededEmail.split('@')[0]}`
        const response = await page.request.post('/api/user/profile', {
            data: { name: MG_RECORDS_NAME },
        })
        expect(response.status()).toBe(200)

        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // MG_SEED=1 Medium floods exactly 1 cell from (5,5): 84 hidden
        // safes + all 15 mines at the strict first-reveal guard.
        await resetMineGridSeed(page)
        await shell.start()
        await shell.expectNoSheet()
        await runToMineDetonation(page, {
            difficulty: 'Medium',
            hiddenSafe: 84,
            hiddenMines: 15,
        })
        await shell.expectSheet('Mine Detonated', { timeout: 15000 })

        // Settle the save and drain any first-run challenge reward BEFORE
        // the Records click (parity with the desktop records scenario).
        await shell.waitForSaveSettled('saved')
        await shell.dismissAllRewards()

        // Results → Records: the phone bottom sheet pinned to the viewport
        // bottom edge, with the saved best (real API) and the user's row
        // (isolated fixture — a 0-score row may not make the shared
        // top-10 board; see mockMineGridLeaderboard).
        await mockMineGridLeaderboard(page, MG_RECORDS_NAME)
        await shell.openRecordsFromSheet()
        const sheetBox = await shell.sheet.boundingBox()
        requireBox(sheetBox, 'Records sheet is rendered')
        const viewportHeight = page.viewportSize()?.height ?? 0
        expect(viewportHeight).toBeGreaterThan(0)
        // Pinned means BOTH bounds: the sheet's bottom line sits ON the
        // viewport bottom (±2px tolerance) — never detached above it and
        // never extending below the fold.
        expect(sheetBox.y + sheetBox.height).toBeGreaterThanOrEqual(
            viewportHeight - 2
        )
        expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(
            viewportHeight + 2
        )
        await expect(shell.recordsBestValue()).toHaveText('0', {
            timeout: 15000,
        })
        const row = shell.sheet
            .locator('.std-rows > div')
            .filter({ hasText: MG_RECORDS_NAME })
            .first()
        await expect(row.locator('dd')).toHaveText('0')

        await shell.recordsBack()
        await shell.expectSheet('Mine Detonated')
    })
})

/**
 * Standard game shell coverage — Circuit Hacker (HPA-1293, third pilot):
 * tier radios + idle timer projection, real pointer/touch input on the
 * CSS-scaled Pixi canvas, the nonpausable Help/Records rule, manual End
 * run vs timeout terminals, records and the reward above the Start sheet.
 * Same clock design as the Snake/Mine Grid scenarios above: the fake
 * clock is installed BEFORE the first goto() at T0 and paused at PAUSE_AT
 * before Start, so live reads and terminal runs cannot race the 120–300 s
 * countdowns; the timeout scenario advances the paused clock across the
 * whole preset. Normal play uses REAL input (mouse click / touch tap);
 * the `window.circuitHackerGame` debug handle is only READ — to pick
 * deterministic unlocked tiles and to diff the grid around a click —
 * never to drive gameplay.
 *
 * Pointer mapping (the key real-browser risk): the Pixi canvas is scaled
 * by CSS to the square shell host and paints a 2px border, so a click at
 * a tile's VISIBLE position must map back through the border-aware scale
 * to THAT logical tile. Each input scenario computes the target from the
 * canvas bounding rect, the tier's grid dimensions and the 48px logical
 * grid (minus the border, mirroring the product's own mapping math) and
 * asserts via a full-grid diff that exactly the clicked tile rotated —
 * never via the Rotations counter alone.
 *
 * No seeded Math.random is needed: the puzzle layout is read live from
 * getState() and the input picks are made against the real board, so any
 * layout works (unlike Mine Grid, there are no flood/mine semantics to
 * predict ahead of the first input).
 */

/** Tier radios with the exact Start-sheet labels and HUD timer bases
 * (DIFFICULTY_CONFIGS durations 120/180/240/300 for easy→expert). */
const CH_DIFFICULTIES = {
    easy: { label: '5 × 5', duration: '120s' },
    medium: { label: '7 × 7', duration: '180s' },
    hard: { label: '9 × 9', duration: '240s' },
    expert: { label: '11 × 11', duration: '300s' },
} as const

const CH_KICKER = 'N°·15 · Mid-water'
const CH_TITLE = 'Circuit Hacker'
/** The Help/Records sheets' nonpausable warning, verbatim. */
const CH_TIME_NOTE = 'Time keeps running while this sheet is open.'
interface ChCell {
    row: number
    col: number
}

type ChState = CircuitBoardState

/** Last unlocked (rotatable) cell scanning bottom-up — a deterministic
 * real-input target read off the live board. */
function lastUnlockedCell(state: ChState): ChCell {
    for (let row = state.rows - 1; row >= 0; row -= 1) {
        for (let col = state.cols - 1; col >= 0; col -= 1) {
            if (!state.locked[row][col]) {
                return { row, col }
            }
        }
    }
    throw new Error('no unlocked circuit tile on the board')
}

/** First unlocked cell (row-major) other than `exclude` — the second
 * real-input target, proving the mapping is not pinned to one cell. */
function otherUnlockedCell(state: ChState, exclude: ChCell): ChCell {
    for (let row = 0; row < state.rows; row += 1) {
        for (let col = 0; col < state.cols; col += 1) {
            if (
                !state.locked[row][col] &&
                !(row === exclude.row && col === exclude.col)
            ) {
                return { row, col }
            }
        }
    }
    throw new Error('no second unlocked circuit tile on the board')
}

/**
 * The pointer-mapping proof: after ONE real click/tap at a tile's visible
 * centre, EXACTLY that tile must have rotated one step clockwise — every
 * other tile of the grid keeps its orientation and the model's rotation
 * counter advanced by exactly one. Failing here means the visible
 * position mapped to a different cell (or fanned out), not merely that a
 * counter lagged behind.
 */
function expectExactlyOneRotation(
    before: ChState,
    after: ChState,
    cell: ChCell,
    what: string
) {
    const changed: string[] = []
    for (let row = 0; row < before.rows; row += 1) {
        for (let col = 0; col < before.cols; col += 1) {
            if (
                before.orientations[row][col] !== after.orientations[row][col]
            ) {
                changed.push(`${row},${col}`)
            }
        }
    }
    expect(changed, `${what}: exactly one tile changed`).toEqual([
        `${cell.row},${cell.col}`,
    ])
    expect(
        after.orientations[cell.row][cell.col],
        `${what}: the clicked tile rotated one step clockwise`
    ).toBe((before.orientations[cell.row][cell.col] + 1) % 4)
    expect(after.rotationsUsed, `${what}: rotation counter`).toBe(
        before.rotationsUsed + 1
    )
}

/** HUD Time text as seconds (P4: seconds with a unit, e.g. 177s). */
async function chHudSeconds(page: Page) {
    const text = await page.locator('#circuit-hacker-time').textContent()
    const match = text?.match(/^(\d+)s$/)
    expect(match, `HUD time ${text} reads seconds + 's'`).not.toBeNull()
    return Number(match?.[1])
}

/**
 * Pick a difficulty tier on the Start sheet: the radio input rides
 * visually hidden inside its segment label, so the click goes through the
 * visible label like a real user's (enabled once the session is mounted).
 */
async function selectCircuitTier(shell: GameShellPage, label: string) {
    const radio = shell.page.getByRole('radio', { name: label, exact: true })
    await expect(radio).toBeEnabled({ timeout: 15000 })
    await shell.sheet.getByText(label, { exact: true }).click()
    await expect(radio).toBeChecked()
}

/**
 * Playing-layout gate: the square host inside the viewport (shared
 * expectGeometry — Circuit Hacker has no dock) plus the Pixi canvas
 * itself square and fully inside the viewport, and the playing page
 * fitting without document scrolling.
 */
async function expectCircuitPlayingLayout(shell: GameShellPage) {
    await shell.expectGeometry({ barHeight: BAR_HEIGHT, requireDock: false })
    await shell.expectNoHorizontalOverflow()
    const scroll = await shell.page.evaluate(() => ({
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
    }))
    expect(
        scroll.scrollHeight,
        'playing page has no vertical document scroll'
    ).toBeLessThanOrEqual(scroll.clientHeight)
    const metrics = await shell.page.evaluate(() => {
        const canvas = document.querySelector('#game-canvas-container canvas')
        if (!(canvas instanceof HTMLElement)) {
            return null
        }
        const r = canvas.getBoundingClientRect()
        return {
            width: r.width,
            height: r.height,
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            viewport: { width: innerWidth, height: innerHeight },
        }
    })
    if (!metrics) {
        throw new Error('#game-canvas-container canvas is not rendered')
    }
    expect(
        Math.abs(metrics.width - metrics.height),
        'circuit canvas is square'
    ).toBeLessThanOrEqual(1)
    expect(metrics.left).toBeGreaterThanOrEqual(0)
    expect(metrics.top).toBeGreaterThanOrEqual(BAR_HEIGHT)
    expect(metrics.right).toBeLessThanOrEqual(metrics.viewport.width)
    expect(metrics.bottom).toBeLessThanOrEqual(metrics.viewport.height)
}

/**
 * Collect every POST /api/scores request URL so the no-save outcomes
 * (manual End run, timeout) can assert NOTHING was ever submitted — a
 * request listener sees the attempt even if the response never lands.
 */
function trackScorePosts(page: Page): string[] {
    const posts: string[] = []
    page.on('request', request => {
        if (
            request.method() === 'POST' &&
            request.url().includes('/api/scores')
        ) {
            posts.push(request.url())
        }
    })
    return posts
}

/**
 * Post-result observation barrier for the no-save outcomes: hold the
 * finished state for a controlled interval (several fake seconds fire
 * any delayed timer callbacks) and then keep OBSERVING in real time
 * BEFORE the no-POST verdict. An assertion made the moment the sheet
 * appears could miss a save attempt that lands after it.
 *
 * The real-time window is a test-side sleep, NOT waitForLoadState
 * ('networkidle'): that resolves immediately when the document is
 * already idle — whenever that idle began — so it proves nothing about
 * a submission that resumes from asynchronous work after the fake
 * advance. While this sleep runs the page's request listener (the
 * `posts` array) stays attached, so a delayed POST lands in it.
 */
async function expectNoScorePostAfterDrain(
    page: Page,
    posts: string[],
    why: string
) {
    await advanceGameTime(page, 5000)
    await new Promise(resolve => setTimeout(resolve, 1000))
    expect(posts, why).toEqual([])
}

/**
 * Phone bottom-sheet gate (Start AND Records variants): fully inside the
 * viewport and pinned to its bottom edge (±2px) — document scroll bounds
 * alone never prove a sheet's geometry.
 */
async function expectSheetPinnedToBottom(shell: GameShellPage, what: string) {
    const sheetBox = await shell.sheet.boundingBox()
    requireBox(sheetBox, `${what} is rendered`)
    const viewportHeight = shell.page.viewportSize()?.height ?? 0
    const viewportWidth = shell.page.viewportSize()?.width ?? 0
    expect(viewportHeight, 'phone viewport height').toBeGreaterThan(0)
    expect(sheetBox.x, `${what} left edge`).toBeGreaterThanOrEqual(0)
    expect(sheetBox.y, `${what} top edge`).toBeGreaterThanOrEqual(0)
    expect(
        sheetBox.x + sheetBox.width,
        `${what} right edge`
    ).toBeLessThanOrEqual(viewportWidth)
    expect(
        sheetBox.y + sheetBox.height,
        `${what} is pinned to the viewport bottom`
    ).toBeGreaterThanOrEqual(viewportHeight - 2)
    expect(
        sheetBox.y + sheetBox.height,
        `${what} never extends below the fold`
    ).toBeLessThanOrEqual(viewportHeight + 2)
}

interface E2EAppTicker {
    started: boolean
    start(): void
    stop(): void
    add(listener: () => void): void
    remove(listener: () => void): void
}

/**
 * Count frames delivered by the Circuit Pixi APPLICATION ticker over a
 * 96 fake-ms window (frames fire every 16 ticks, so a live ticker
 * delivers ~6). This is the render-loop probe: it listens on the app
 * ticker itself — the ticker whose listener calls render — NOT on
 * arbitrary rAF callbacks, which Pixi's separate shared/system ticker
 * also produces and which would keep firing even if the application
 * ticker (and thus rendering) had stopped. Returns null when no app
 * ticker is reachable (no renderer mounted).
 */
async function probeAppFrames(page: Page): Promise<number | null> {
    const started = await page.evaluate(() => {
        const w = window as unknown as {
            circuitHackerGame?: {
                getAppTicker?: () => E2EAppTicker | null
            }
            __e2eAppFrameProbe?: {
                ticker: E2EAppTicker
                listener: () => void
                holder: { count: number }
            }
        }
        const ticker = w.circuitHackerGame?.getAppTicker?.() ?? null
        if (!ticker) {
            return false
        }
        const holder = { count: 0 }
        const listener = () => {
            holder.count += 1
        }
        ticker.add(listener)
        w.__e2eAppFrameProbe = { ticker, listener, holder }
        return true
    })
    if (!started) {
        return null
    }
    await page.clock.runFor(96)
    return page.evaluate(() => {
        const w = window as unknown as {
            __e2eAppFrameProbe?: {
                ticker: E2EAppTicker
                listener: () => void
                holder: { count: number }
            }
        }
        const probe = w.__e2eAppFrameProbe
        if (!probe) {
            return null
        }
        probe.ticker.remove(probe.listener)
        delete w.__e2eAppFrameProbe
        return probe.holder.count
    })
}

/**
 * Advance the PAUSED fake clock across a long game-timer stretch (see
 * helpers/clock-advance for the QUEUED rAF stub semantics: every frame
 * scheduled during the advance is preserved and flushed back through the
 * restored rAF, so the advance can neither kill a render loop nor drop a
 * frame-chained callback's work). The 96ms flush window stays < 1000 so
 * the game's 1s countdown interval cannot add a tick inside an exact-HUD
 * window (e.g. 240s / 80% HUD assertions after an advance).
 *
 * The shell additionally REQUIRES the Circuit Pixi APPLICATION ticker to
 * resume: probeAppFrames counts ≥3 frames over the 96ms window, so a dead
 * app ticker fails here even if Pixi's shared/system ticker keeps producing
 * rAF callbacks. The probe supplies the flush window — passing a non-zero
 * flush to the helper as well would advance the clock twice inside exact-HUD
 * scenarios.
 */
async function advanceGameTime(page: Page, ms: number) {
    await advanceGameTimeQueueingRAF(page, ms, 0)
    const appFrames = await probeAppFrames(page)
    expect(
        appFrames ?? 0,
        `render loop resumed after the clock advance: the Pixi application ticker must deliver ≥3 frames in the 96ms probe window (seen: ${appFrames ?? 'no app ticker reachable'})`
    ).toBeGreaterThanOrEqual(3)
}

test.describe('Standard game shell — Circuit Hacker (desktop 1280×800)', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    let shell: GameShellPage

    test.beforeEach(({ page }) => {
        shell = new GameShellPage(page, {
            path: '/circuit-hacker',
            boardId: 'game-board',
            debugHandle: 'circuitHackerGame',
        })
    })

    test('start sheet: tier radios, guest best, fonts, geometry, no pause/end-run tools', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.expectShell({ kicker: CH_KICKER, title: CH_TITLE })
        // Mandatory Start sheet; hydration-gated under parallel workers.
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })

        // Escape must not dismiss a mandatory sheet.
        await page.keyboard.press('Escape')
        await shell.expectSheet(CH_TITLE)

        // The whole Start sheet fits without document scrolling.
        const scroll = await page.evaluate(() => ({
            scrollHeight: document.documentElement.scrollHeight,
            clientHeight: document.documentElement.clientHeight,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
        }))
        expect(scroll.scrollHeight).toBeLessThanOrEqual(scroll.clientHeight)
        expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth)

        // Difficulty radios: 7×7 (Medium) is the default tier; the group
        // stays disabled until the island has mounted the session.
        const medium = page.getByRole('radio', {
            name: CH_DIFFICULTIES.medium.label,
            exact: true,
        })
        await expect(medium).toBeEnabled({ timeout: 15000 })
        await expect(medium).toBeChecked()
        for (const other of [
            CH_DIFFICULTIES.easy.label,
            CH_DIFFICULTIES.hard.label,
            CH_DIFFICULTIES.expert.label,
        ]) {
            await expect(
                page.getByRole('radio', { name: other, exact: true })
            ).not.toBeChecked()
        }

        // Guest: the Start sheet's best line is the neutral em-dash.
        await expect(
            shell.sheet.getByText('Best · —', { exact: true })
        ).toBeVisible()

        // HUD: Score / Time / Rotations + timer bar, idle values.
        await expect(shell.hud).toBeVisible()
        for (const label of ['Score', 'Time', 'Rotations']) {
            await expect(
                shell.hud.locator('.std-stat-label', { hasText: label })
            ).toBeVisible()
        }
        await expect(page.locator('#circuit-hacker-score')).toHaveText('0')
        await expect(page.locator('#circuit-hacker-time')).toHaveText(
            CH_DIFFICULTIES.medium.duration
        )
        await expect(page.locator('#circuit-hacker-rotations')).toHaveText('0')
        await expect(shell.timerBar).toBeVisible()
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '100')

        // Font roles: Fraunces display title, Inter UI, JetBrains Mono HUD.
        const fonts = await shell.computedFonts()
        expect(fonts.title).toContain('Fraunces')
        expect(fonts.body).toContain('Inter')
        expect(fonts.hudValue).toContain('JetBrains Mono')

        await shell.expectGeometry({
            barHeight: BAR_HEIGHT,
            requireDock: false,
        })
        await shell.expectNoHorizontalOverflow()
        // Document scroll bounds don't prove the CTA itself is visible:
        // the Start button's own box must sit inside the 1280×800 viewport
        // (a modal with internal scroll could hide it below the fold).
        await shell.expectFullyInView(shell.startButton, 'Start button')
        // No Circuit dock; the desktop-only hint is present.
        await expect(shell.dock).toHaveCount(0)
        await expect(shell.hint).toBeVisible()
        await expect(shell.hint).toHaveText(
            'Click a tile to rotate · Power every core before time runs out'
        )

        // Nonpausable game: no Pause tool, ever. The manual stop exists
        // ONLY while a run is live — never on the idle Start sheet.
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toHaveCount(0)
        await expect(
            page.getByRole('button', { name: 'End run', exact: true })
        ).toHaveCount(0)
    })

    test('tier selection drives the idle projection; the running timer follows the tier preset', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })
        await page.clock.pauseAt(PAUSE_AT)

        // Idle projection: the timer base follows the SELECTED tier while
        // the run stays idle (Medium 180 default → Easy 120 → Expert
        // 300); score/rotations stay at their idle zeros and the bar
        // stays full — the denominator moves with the tier.
        await selectCircuitTier(shell, CH_DIFFICULTIES.easy.label)
        await expect(page.locator('#circuit-hacker-time')).toHaveText(
            CH_DIFFICULTIES.easy.duration
        )
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '100')
        await selectCircuitTier(shell, CH_DIFFICULTIES.expert.label)
        await expect(page.locator('#circuit-hacker-time')).toHaveText(
            CH_DIFFICULTIES.expert.duration
        )
        await expect(page.locator('#circuit-hacker-score')).toHaveText('0')
        await expect(page.locator('#circuit-hacker-rotations')).toHaveText('0')
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '100')

        // Start the Expert run and advance 60 s of the 300 s preset: the
        // bar must read 80% — a hidden constant base would clamp to 100%.
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await advanceGameTime(page, 60_000)
        await expect(page.locator('#circuit-hacker-time')).toHaveText('240s')
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '80')
    })

    test('frame probe counts app-ticker frames: stopping only the app ticker fails it, restarting resumes it', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()

        const appTicker = (stop: boolean) =>
            page.evaluate(stop => {
                const w = window as unknown as {
                    circuitHackerGame?: {
                        getAppTicker?: () => E2EAppTicker | null
                    }
                }
                const ticker = w.circuitHackerGame?.getAppTicker?.()
                if (!ticker) {
                    throw new Error('app ticker unreachable')
                }
                if (stop) {
                    ticker.stop()
                } else {
                    ticker.start()
                }
                return ticker.started
            }, stop)

        // Positive control: the live app ticker delivers frames.
        expect(await probeAppFrames(page)).toBeGreaterThanOrEqual(3)

        // Negative control: stop ONLY the application ticker — the probe
        // that gates every clock advance must now see zero app frames,
        // even though generic rAF callbacks may keep flowing from Pixi's
        // separate shared/system ticker (the false-pass source the old
        // any-lineage probe had).
        await expect(appTicker(true)).resolves.toBe(false)
        try {
            // Count RAW rAF executions over the same window: the shared
            // ticker keeps its own loop alive independent of the app
            // ticker, which is exactly what the old probe mistook for a
            // live render loop.
            await page.evaluate(() => {
                const w = window as unknown as {
                    __e2eRawFrameCount?: number
                    __e2eOrigRAF?: (cb: FrameRequestCallback) => number
                }
                const orig = window.requestAnimationFrame.bind(window)
                w.__e2eOrigRAF = orig
                w.__e2eRawFrameCount = 0
                window.requestAnimationFrame = cb =>
                    orig(t => {
                        w.__e2eRawFrameCount = (w.__e2eRawFrameCount ?? 0) + 1
                        cb(t)
                    })
            })
            await page.clock.runFor(96)
            const rawFrames = await page.evaluate(() => {
                const w = window as unknown as {
                    __e2eRawFrameCount?: number
                    __e2eOrigRAF?: (cb: FrameRequestCallback) => number
                }
                if (w.__e2eOrigRAF) {
                    window.requestAnimationFrame = w.__e2eOrigRAF
                    delete w.__e2eOrigRAF
                }
                const count = w.__e2eRawFrameCount ?? null
                delete w.__e2eRawFrameCount
                return count
            })
            expect(
                rawFrames ?? 0,
                'raw rAF callbacks keep flowing from the shared/system ticker while the app ticker is stopped'
            ).toBeGreaterThanOrEqual(3)
            expect(
                await probeAppFrames(page),
                'a stopped application ticker delivers no frames to the probe'
            ).toBe(0)
        } finally {
            await expect(appTicker(false)).resolves.toBe(true)
        }

        // Restarting the app ticker resumes its frames.
        expect(await probeAppFrames(page)).toBeGreaterThanOrEqual(3)
    })

    test('pointer mapping: a real click rotates exactly the clicked tile; board focus after Start', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        // Easy per the scenario matrix (5×5: the canvas is UP-scaled to the
        // square host — the phone scenario covers the down-scaled extreme).
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })
        await selectCircuitTier(shell, CH_DIFFICULTIES.easy.label)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        await expect(page.locator('#game-canvas-container canvas')).toBeVisible(
            { timeout: 15000 }
        )
        await expectCircuitPlayingLayout(shell)

        const before = await circuitState(page)
        if (!before) {
            throw new Error('circuit board state unavailable after Start')
        }
        // Easy IS 5×5: every click coordinate below is derived from the
        // live grid, so the tier's dimensions must be asserted, not
        // inherited from whatever board the game happened to provide.
        expect(before.rows).toBe(5)
        expect(before.cols).toBe(5)
        const first = lastUnlockedCell(before)
        const firstCenter = await circuitTileCenter(
            page,
            first,
            before.rows,
            before.cols
        )
        await page.mouse.click(firstCenter.x, firstCenter.y)

        const afterFirst = await circuitState(page)
        if (!afterFirst) {
            throw new Error('circuit board state unavailable after click 1')
        }
        expectExactlyOneRotation(before, afterFirst, first, 'first click')

        // A second click on a DIFFERENT tile proves the mapping is not
        // pinned to one cell: exactly that tile moves this time.
        const second = otherUnlockedCell(afterFirst, first)
        const secondCenter = await circuitTileCenter(
            page,
            second,
            afterFirst.rows,
            afterFirst.cols
        )
        await page.mouse.click(secondCenter.x, secondCenter.y)
        const afterSecond = await circuitState(page)
        if (!afterSecond) {
            throw new Error('circuit board state unavailable after click 2')
        }
        expectExactlyOneRotation(
            afterFirst,
            afterSecond,
            second,
            'second click'
        )

        // The Rotations HUD tracks the model exactly (two real clicks).
        await expect(page.locator('#circuit-hacker-rotations')).toHaveText(
            String(afterSecond.rotationsUsed)
        )
    })

    test('solved run: real clicks power every core; the score saves exactly once', async ({
        page,
    }) => {
        // Seeded solve (several real clicks) + save settle + reward drain:
        // explicit headroom on a loaded machine.
        test.setTimeout(120_000)
        // The binding solved-submission proof: EXACTLY one POST /api/scores
        // request for the run — never zero, never a duplicate.
        const scorePosts = trackScorePosts(page)
        // Route gate: hold the run's score POST in flight so the PENDING
        // save phase is deterministically observable (an unheld localhost
        // save can settle before any poll looks). Released after the
        // pending assertions below.
        let releaseSave!: () => void
        const saveHeld = new Promise<void>(resolve => (releaseSave = resolve))
        await page.route('**/api/scores', async route => {
            if (route.request().method() !== 'POST') {
                await route.continue()
                return
            }
            await saveHeld
            await route.continue()
        })
        // Fresh user: the pre-run baseline is none → value None.
        await signInTestUser(page)
        await page.clock.install({ time: T0 })
        // Identical constant-draw PRNG in page and Node
        // (helpers/circuit-puzzle): both compute the same Easy puzzle no
        // matter how many draws the hydrated page consumed before
        // startGame().
        await seedCircuitRandom(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })
        await selectCircuitTier(shell, CH_DIFFICULTIES.easy.label)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()
        await expect(page.locator('#game-canvas-container canvas')).toBeVisible(
            { timeout: 15000 }
        )
        await expectCircuitPlayingLayout(shell)

        // Node twin of the page's puzzle (same seeded Math.random); the
        // solve helper fails clearly if the live board ever diverges from
        // it, then drives (target − current) mod 4 REAL clicks per tile at
        // each recomputed visible centre — pointer mapping across the
        // whole 5×5 board, not just one cell.
        const puzzle = computeCircuitPuzzle('easy')
        const { totalClicks } = await solveCircuitPuzzle(
            page,
            puzzle,
            (x, y) => page.mouse.click(x, y),
            'seeded easy solve'
        )

        // Solved result overrides everything while time remains: the
        // frozen clock never ticked, so the full 120 s preset is left.
        await shell.expectSheet('Circuit powered!', { timeout: 15000 })
        const final = await circuitState(page)
        expect(final?.isGameOver).toBe(true)
        expect(final?.isGameActive).toBe(false)
        // Exact model score (the real computeFinalScore inputs).
        await expect(page.locator('#final-score')).toHaveText(
            String(circuitFinalScore(puzzle, 120, totalClicks, 'easy'))
        )
        const rows = shell.sheet.locator('.std-rows > div')
        await expect(
            rows.filter({ hasText: 'Time left' }).locator('dd')
        ).toHaveText('120s')
        await expect(
            rows.filter({ hasText: 'Rotations' }).locator('dd')
        ).toHaveText(String(totalClicks))
        await expect(
            rows.filter({ hasText: 'Difficulty' }).locator('dd')
        ).toHaveText(CH_DIFFICULTIES.easy.label)

        // The save is IN FLIGHT here (the route gate holds the POST), so
        // the session must expose the PENDING save status and the save
        // line must say so BEFORE settlement — the required pending →
        // saved transition, observed explicitly.
        await page.waitForFunction(
            () =>
                (
                    window as unknown as {
                        circuitHackerGame?: {
                            getResult?: () => { saveStatus?: string } | null
                        }
                    }
                ).circuitHackerGame?.getResult?.()?.saveStatus === 'pending',
            undefined,
            { polling: 250, timeout: 15000 }
        )
        await expect(shell.resultsSaveStatus()).toHaveText('Saving score…')
        // Release the held POST and wait for the CONFIRMED settlement
        // (an absent status is not settled; pending proves nothing).
        releaseSave()
        await shell.waitForSaveSettled('saved')
        // EXACTLY one score POST left the page: settlement proves the
        // request completed; the length proves no retry/duplicate.
        expect(
            scorePosts,
            'a solved run submits the score exactly once'
        ).toHaveLength(1)
        // Observation interval AFTER settlement: hold the finished state
        // for several fake seconds, then keep observing in REAL time
        // (networkidle would resolve instantly on an already-idle
        // document and prove nothing) — the count must STILL be exactly
        // one, so a delayed duplicate would fail here.
        await advanceGameTime(page, 5000)
        await new Promise(resolve => setTimeout(resolve, 1000))
        expect(
            scorePosts,
            'no delayed duplicate save after settlement'
        ).toHaveLength(1)

        // The fresh user's first save earns the real first-save
        // achievement; drain its modal before the sheet assertions (the
        // paused fake clock never auto-dismisses it).
        await shell.dismissAllRewards()
        await expect(shell.resultsRecordValue()).toHaveText('None')
        await expect(shell.resultsRecord()).toContainText('New best')
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')
    })

    test('help and records never pause; timeout overrides an open sheet without a save', async ({
        page,
    }) => {
        // Manual outcome + timeout: neither may POST a score.
        const scorePosts = trackScorePosts(page)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Help from the live board: the sheet opens and the run stays
        // running (nonpausable — no auto-pause).
        await shell.openHelpFromTools()
        await shell.expectSheet('How to play')
        await expect(shell.sheet.locator('.std-sheet-note')).toHaveText(
            CH_TIME_NOTE
        )
        const helpState = await circuitState(page)
        expect(helpState?.isGameActive).toBe(true)
        expect(helpState?.isGameOver).toBe(false)

        // Time decreases across a controlled clock advance (the HUD keeps
        // updating behind the modal).
        const before = await chHudSeconds(page)
        await advanceGameTime(page, 5000)
        const after = await chHudSeconds(page)
        expect(after).toBeLessThan(before)
        expect(after).toBeGreaterThanOrEqual(before - 5)

        // Back returns to the live board with the host refocused.
        await shell.helpBack()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Real-time countdown proof: with the fake clock RESUMED, ~1.5 s
        // of true wall time alone must tick the HUD down — time flows
        // with no runFor advance at all. Then jump a little forward into
        // pauseAt (it never moves backwards) so the deterministic
        // advances below run against a paused clock again.
        const realtimeBefore = await chHudSeconds(page)
        await page.clock.resume()
        await new Promise(resolve => setTimeout(resolve, 1500))
        const realtimeAfter = await chHudSeconds(page)
        expect(realtimeAfter).toBeLessThan(realtimeBefore)
        expect(realtimeAfter).toBeGreaterThanOrEqual(realtimeBefore - 2)
        await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)

        // Records behaves the same while the run is live.
        await shell.openRecordsFromTools()
        await shell.expectSheet('Records')
        await expect(shell.sheet.locator('.std-sheet-note')).toHaveText(
            CH_TIME_NOTE
        )
        const recordsBefore = await chHudSeconds(page)
        await advanceGameTime(page, 3000)
        expect(await chHudSeconds(page)).toBeLessThan(recordsBefore)
        await shell.recordsBack()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // Completion overrides an open sheet: reopen Help, then push the
        // frozen clock past the 180 s preset (the controlled advances
        // above already burned 8 s) — the Results sheet REPLACES the open
        // sheet, proving the run never paused behind the modal.
        await shell.openHelpFromTools()
        await advanceGameTime(page, 310_000)
        await shell.expectSheet("Time's up", { timeout: 15000 })
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'results')

        // Timeout results: zero score, Time left 0, the guest record
        // line, and NO save-status line (a failed run never acquires a
        // score save) — and no POST ever left the page for this run.
        await expect(page.locator('#final-score')).toHaveText('0')
        const rows = shell.sheet.locator('.std-rows > div')
        await expect(
            rows.filter({ hasText: 'Time left' }).locator('dd')
        ).toHaveText('0s')
        await expect(
            rows.filter({ hasText: 'Rotations' }).locator('dd')
        ).toHaveText('0')
        await expect(
            rows.filter({ hasText: 'Difficulty' }).locator('dd')
        ).toHaveText(CH_DIFFICULTIES.medium.label)
        // NO save line: the polite live region renders EMPTY for a failed
        // run (an absent status renders nothing — never an error).
        await expect(shell.resultsSaveStatus()).toHaveText('')
        await expect(shell.resultsRecordValue()).toHaveText('—')
        // Observation barrier before the no-POST verdict: hold the result
        // open for several fake seconds + a real-time observation window — a DELAYED save
        // attempt would surface here.
        await expectNoScorePostAfterDrain(
            page,
            scorePosts,
            'a timeout run never submits a score'
        )
    })

    test('signed-in timeout: the clock runs out, nothing saves, Records shows No score yet', async ({
        page,
    }) => {
        const scorePosts = trackScorePosts(page)
        // Fresh user: nothing was ever saved for this account.
        await signInTestUser(page)
        await page.clock.install({ time: T0 })
        // Applied-best gate (see holdInitialBestLookup): the Records-entry
        // refresh below must be proven APPLIED, not merely settled — a
        // waitForResponse can return on headers before the app applies
        // it, and the stale 'No score yet' cell would then pass over a
        // failed refresh's error.
        const initialBest = await holdInitialBestLookup(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })
        // Easy on purpose: a DIFFERENT preset (120 s) than the guest
        // timeout run above (default 180 s) — the tier must reach the run.
        await selectCircuitTier(shell, CH_DIFFICULTIES.easy.label)
        await shell.start()
        await shell.expectNoSheet()

        // Push the frozen clock past the 120 s Easy preset.
        await advanceGameTime(page, 310_000)
        await shell.expectSheet("Time's up", { timeout: 15000 })
        await expect(page.locator('#final-score')).toHaveText('0')
        const rows = shell.sheet.locator('.std-rows > div')
        await expect(
            rows.filter({ hasText: 'Time left' }).locator('dd')
        ).toHaveText('0s')
        await expect(
            rows.filter({ hasText: 'Difficulty' }).locator('dd')
        ).toHaveText(CH_DIFFICULTIES.easy.label)
        // A signed-in timeout outcome has NO save line either (the polite
        // live region renders empty — an absent status renders nothing).
        await expect(shell.resultsSaveStatus()).toHaveText('')
        // Observation barrier before the no-POST verdict: hold the result
        // open for several fake seconds + a real-time observation window — a DELAYED save
        // attempt would surface here.
        await expectNoScorePostAfterDrain(
            page,
            scorePosts,
            'a timeout run never submits a score'
        )

        // Records afterwards: the fresh user's best is a resolved null —
        // 'No score yet', proof the timed-out run saved nothing — above
        // the public leaderboard's resolved state (the solved-run scenario
        // may already have saved entries; a failed fetch would render
        // error + Retry instead). Applied-refresh gate: the held initial
        // GET (poisoned 999) is discarded by the generation guard once
        // the Records-entry refresh starts, so the cell can only become
        // 'No score yet' when that refresh APPLIED as error-free null —
        // a headers-only settle or a stale cached cell cannot pass it,
        // and a failed refresh leaves loading/error visible instead.
        await expect.poll(() => initialBest.count(), { timeout: 15000 }).toBe(1)
        await shell.openRecordsFromSheet()
        await expect.poll(() => initialBest.count(), { timeout: 15000 }).toBe(2)
        initialBest.release()
        await expect(shell.recordsBestValue()).toHaveText('No score yet', {
            timeout: 15000,
        })
        await expect(shell.sheet.locator('.std-sheet-note')).toHaveCount(0)
        await expect(
            shell.sheet
                // Visible paragraph ONLY: the sr-only live region renders
                // the same words, so an unscoped text locator strict-mode
                // fails on the empty board.
                .locator('p.std-help-content', { hasText: 'No scores yet' })
                .or(shell.sheet.getByRole('term').first())
        ).toBeVisible({ timeout: 15000 })
        // No retryable error in either block: Records errors render as
        // role="status" + a Retry button (never role="alert"), asserted
        // here on the surface the sheet actually renders — after the
        // best refresh applied above.
        await expect(
            shell.sheet.getByRole('button', { name: 'Retry', exact: true })
        ).toHaveCount(0)
        await expect(
            shell.sheet.getByText('Could not load your best score.')
        ).toHaveCount(0)
        await expect(
            shell.sheet.getByText('Could not load the leaderboard.')
        ).toHaveCount(0)
        await shell.recordsBack()
        await shell.expectSheet("Time's up")
    })

    test('End run: manual outcome never saves; play again keeps the tier and stays idle', async ({
        page,
    }) => {
        const scorePosts = trackScorePosts(page)
        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        // NON-default tier on purpose (Hard 9×9): the replay assertions
        // below would also pass on a shell that silently reset to the
        // 7×7 default if the run started from the default.
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })
        await selectCircuitTier(shell, CH_DIFFICULTIES.hard.label)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        // The running-only tool appears with the live run (and no Pause
        // tool beside it — the game is nonpausable).
        const endRun = page.getByRole('button', {
            name: 'End run',
            exact: true,
        })
        await expect(endRun).toBeVisible()
        await expect(
            page.getByRole('button', { name: 'Pause', exact: true })
        ).toHaveCount(0)

        // End run is a failed/manual outcome — never a pause: the sheet
        // moves straight to Results while time remains on the clock.
        await endRun.click()
        await shell.expectSheet('Game over', { timeout: 15000 })
        await expect(page.locator('#final-score')).toHaveText('0')
        const rows = shell.sheet.locator('.std-rows > div')
        // The frozen clock never ticked: the full 240 s Hard preset remains.
        await expect(
            rows.filter({ hasText: 'Time left' }).locator('dd')
        ).toHaveText('240s')
        await expect(
            rows.filter({ hasText: 'Rotations' }).locator('dd')
        ).toHaveText('0')
        await expect(
            rows.filter({ hasText: 'Difficulty' }).locator('dd')
        ).toHaveText(CH_DIFFICULTIES.hard.label)
        // Manual outcome: NO save line (the polite live region renders
        // empty) — and no POST: the verdict waits for the observation
        // barrier, so a delayed save attempt cannot slip past it.
        await expect(shell.resultsSaveStatus()).toHaveText('')
        await expect(shell.resultsRecordValue()).toHaveText('—')
        await expectNoScorePostAfterDrain(
            page,
            scorePosts,
            'a manual run never submits a score'
        )

        // The tool is running-only: gone as soon as the run ended.
        await expect(endRun).toHaveCount(0)

        // Play again → the idle Start sheet with the tier RETAINED (Hard
        // 9×9 — resetting to the 7×7 default must fail here), Score 0 and
        // a full bar projected from the SAME tier — never a silent
        // auto-start, and the End run tool stays gone while idle.
        await shell.playAgain()
        await expect(
            page.getByRole('radio', {
                name: CH_DIFFICULTIES.hard.label,
                exact: true,
            })
        ).toBeChecked()
        await expect(page.locator('#circuit-hacker-score')).toHaveText('0')
        await expect(page.locator('#circuit-hacker-time')).toHaveText(
            CH_DIFFICULTIES.hard.duration
        )
        await expect(shell.timerBar).toHaveAttribute('aria-valuenow', '100')
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'start')
        await expect(
            page.getByRole('button', { name: 'End run', exact: true })
        ).toHaveCount(0)
        // Retention proof beyond the radio state: starting the retained
        // tier really builds a 9×9 board — and the freshly started replay
        // run has nothing to submit (the log stays empty).
        await shell.start()
        await shell.expectNoSheet()
        const replay = await circuitState(page)
        expect(replay?.rows, 'replay keeps the Hard 9×9 board').toBe(9)
        expect(replay?.cols, 'replay keeps the Hard 9×9 board').toBe(9)
        expect(scorePosts, 'the replay run has nothing to submit').toEqual([])
    })

    test('records sheet (guest) from Start: sign-in prompt + public leaderboard', async () => {
        await shell.goto()
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })

        await shell.openRecordsFromSheet()
        // Guest: sign-in prompt to /login and NO personal-best block. The
        // public leaderboard's SUCCESS state is resolved either way: the
        // solved-run scenario in this file may already have saved a real
        // circuit score (entries), or the board is still empty ('No
        // scores yet') — a failed fetch renders a role="status" error +
        // Retry instead, asserted absent below.
        await expect(
            shell.sheet.getByRole('link', {
                name: 'Sign in to track your personal best',
            })
        ).toHaveAttribute('href', '/login')
        await expect(
            shell.sheet.getByText('Personal best', { exact: true })
        ).toHaveCount(0)
        // Idle origin: nothing is running, so no time note.
        await expect(shell.sheet.locator('.std-sheet-note')).toHaveCount(0)
        await expect(
            shell.sheet
                // Visible paragraph ONLY: the sr-only live region renders
                // the same words, so an unscoped text locator strict-mode
                // fails on the empty board.
                .locator('p.std-help-content', { hasText: 'No scores yet' })
                .or(shell.sheet.getByRole('term').first())
        ).toBeVisible({ timeout: 15000 })
        // No retryable leaderboard error: it renders as role="status" +
        // a Retry button (never role="alert") — assert that surface (the
        // resolved-branch visibility above is the settle wait).
        await expect(
            shell.sheet.getByRole('button', { name: 'Retry', exact: true })
        ).toHaveCount(0)
        await expect(
            shell.sheet.getByText('Could not load the leaderboard.')
        ).toHaveCount(0)
        await shell.recordsBack()
        await shell.expectStartSheet()
    })

    test('records sheet (signed-in) after a manual end: No score yet — nothing was saved', async ({
        page,
    }) => {
        const scorePosts = trackScorePosts(page)
        await signInTestUser(page)
        await page.clock.install({ time: T0 })
        // Applied-best gate (see holdInitialBestLookup + the signed-in
        // timeout scenario): the Records-entry refresh must be proven
        // APPLIED, not merely settled on headers.
        const initialBest = await holdInitialBestLookup(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()

        // Manual end: the run fails without any save attempt.
        await page.getByRole('button', { name: 'End run', exact: true }).click()
        await shell.expectSheet('Game over', { timeout: 15000 })
        // NO save line: the polite live region renders EMPTY for a manual
        // outcome (an absent status renders nothing — never an error).
        await expect(shell.resultsSaveStatus()).toHaveText('')
        // Observation barrier BEFORE the Records check: the "No score
        // yet" read below must happen only after a controlled post-result
        // interval, so a late save can neither POST (the log stays empty)
        // nor race the best-value read.
        await expectNoScorePostAfterDrain(
            page,
            scorePosts,
            'a manual run never submits a score'
        )

        // Records from the Results sheet: the fresh user's best is a
        // resolved null — 'No score yet', proof the manual run saved
        // nothing — above the public leaderboard's success state. As in
        // the signed-in timeout scenario, the applied-refresh gate: the
        // held initial GET (poisoned 999) is discarded once the
        // Records-entry refresh starts, so the cell only becomes
        // 'No score yet' when that refresh applied as error-free null.
        await expect.poll(() => initialBest.count(), { timeout: 15000 }).toBe(1)
        await shell.openRecordsFromSheet()
        await expect.poll(() => initialBest.count(), { timeout: 15000 }).toBe(2)
        initialBest.release()
        await expect(shell.recordsBestValue()).toHaveText('No score yet', {
            timeout: 15000,
        })
        await expect(shell.sheet.locator('.std-sheet-note')).toHaveCount(0)
        // Public leaderboard resolved either way (the solved-run scenario
        // may already have saved entries); a failed fetch would render
        // error + Retry instead.
        await expect(
            shell.sheet
                // Visible paragraph ONLY: the sr-only live region renders
                // the same words, so an unscoped text locator strict-mode
                // fails on the empty board.
                .locator('p.std-help-content', { hasText: 'No scores yet' })
                .or(shell.sheet.getByRole('term').first())
        ).toBeVisible({ timeout: 15000 })
        // No retryable error in either block (role="status" + Retry,
        // never role="alert") — asserted after the best refresh applied.
        await expect(
            shell.sheet.getByRole('button', { name: 'Retry', exact: true })
        ).toHaveCount(0)
        await expect(
            shell.sheet.getByText('Could not load your best score.')
        ).toHaveCount(0)
        await expect(
            shell.sheet.getByText('Could not load the leaderboard.')
        ).toHaveCount(0)
        await shell.recordsBack()
        await shell.expectSheet('Game over')
    })

    test('reward modal opens above the Start sheet; dismissal returns focus to the sheet heading', async ({
        page,
    }) => {
        // Hydration gate + two animation rounds: explicit headroom so a
        // busy machine cannot turn this into a test-level timeout.
        test.setTimeout(60_000)
        // Fake clock so the reward's own auto-dismiss/animation timers are
        // deterministic (the Start sheet has no game timers yet).
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })
        await shell.expectHeadingFocused()

        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        await expect(reward).toBeVisible()
        // Entrance ramp under the paused clock — advance deterministically.
        await page.clock.runFor(1000)
        await expect(
            reward.locator('#achievement-award-container')
        ).toBeVisible()
        await expect(reward.getByText('Signal in the Deep')).toBeVisible()
        // Legacy DIV overlays are unmounted on this modal-presentation
        // route (F7: the reward dialog itself carries the active overlay
        // id — only the legacy div form must be absent).
        await expect(page.locator('div#achievement-award-overlay')).toHaveCount(
            0
        )

        // The reward is the top-layer modal: the Start sheet stays open
        // underneath but its controls are inert.
        await shell.expectSheet(CH_TITLE)
        await shell.expectRewardTopLayer()

        await reward
            .getByRole('button', { name: 'Continue', exact: true })
            .click()
        // Exit ramp, then the dialog closes and native focus restoration
        // hands focus back to the sheet heading.
        await page.clock.runFor(1000)
        await expect(reward).not.toBeVisible({ timeout: 15000 })
        // Drain any follow-on card before the final assertions (the sheet
        // stays inert until the reward queue is empty).
        await shell.dismissAllRewards()
        await shell.expectSheet(CH_TITLE)
        await shell.expectHeadingFocused()
    })
})

test.describe('Standard game shell — Circuit Hacker (phone 390×844 touch)', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    let shell: GameShellPage

    test.beforeEach(({ page }) => {
        shell = new GameShellPage(page, {
            path: '/circuit-hacker',
            boardId: 'game-board',
            debugHandle: 'circuitHackerGame',
        })
    })

    test('expert board: touch taps map through the scaled canvas; playing layout holds', async ({
        page,
    }) => {
        await page.clock.install({ time: T0 })
        await shell.goto()
        await shell.expectShell({ kicker: CH_KICKER, title: CH_TITLE })
        // Click-driven game: no Snake D-pad and no dock on touch either;
        // the desktop hint stays hidden. (Checked AFTER navigation: before
        // goto() this would only scan the blank page.)
        await expect(
            page.getByRole('group', { name: 'Direction pad' })
        ).toHaveCount(0)
        await expect(shell.dock).toHaveCount(0)
        await expect(shell.hint).toBeHidden()

        // Non-default tier ON PURPOSE: pointer mapping must hold at the
        // largest grid (11×11), where the canvas is scaled DOWN the most
        // inside the 390px viewport.
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })
        await page.clock.pauseAt(PAUSE_AT)
        // The Start sheet is the phone bottom-sheet variant here too:
        // pinned to the viewport's bottom edge and fully inside it (the
        // CTA box inside the sheet is checked by start() below).
        await expectSheetPinnedToBottom(shell, 'Start sheet')
        await selectCircuitTier(shell, CH_DIFFICULTIES.expert.label)
        await shell.start()
        await shell.expectNoSheet()
        await shell.expectBoardFocused()

        await expect(page.locator('#game-canvas-container canvas')).toBeVisible(
            { timeout: 15000 }
        )
        await expectCircuitPlayingLayout(shell)

        const before = await circuitState(page)
        if (!before) {
            throw new Error('circuit board state unavailable after Start')
        }
        // The tier selection reached the game: the live grid IS 11×11.
        expect(before.rows).toBe(11)
        expect(before.cols).toBe(11)

        const first = lastUnlockedCell(before)
        const firstCenter = await circuitTileCenter(
            page,
            first,
            before.rows,
            before.cols
        )
        await page.touchscreen.tap(firstCenter.x, firstCenter.y)

        const afterFirst = await circuitState(page)
        if (!afterFirst) {
            throw new Error('circuit board state unavailable after tap 1')
        }
        expectExactlyOneRotation(before, afterFirst, first, 'first tap')

        // A second tap on a DIFFERENT tile proves the touch mapping is not
        // pinned to one cell.
        const second = otherUnlockedCell(afterFirst, first)
        const secondCenter = await circuitTileCenter(
            page,
            second,
            afterFirst.rows,
            afterFirst.cols
        )
        await page.touchscreen.tap(secondCenter.x, secondCenter.y)
        const afterSecond = await circuitState(page)
        if (!afterSecond) {
            throw new Error('circuit board state unavailable after tap 2')
        }
        expectExactlyOneRotation(afterFirst, afterSecond, second, 'second tap')

        // The Rotations HUD tracks the model exactly (two real taps).
        await expect(page.locator('#circuit-hacker-rotations')).toHaveText(
            String(afterSecond.rotationsUsed)
        )
    })

    test('records bottom sheet (guest): pinned to the viewport bottom, Back returns to Start', async () => {
        await shell.goto()
        await shell.expectSheet(CH_TITLE, { timeout: 30_000 })

        await shell.openRecordsFromSheet()
        // Bottom sheet: fully inside the viewport and pinned to its
        // bottom edge (±2px tolerance).
        await expectSheetPinnedToBottom(shell, 'Records sheet')
        // Guest: sign-in prompt, no personal-best block.
        await expect(
            shell.sheet.getByRole('link', {
                name: 'Sign in to track your personal best',
            })
        ).toHaveAttribute('href', '/login')
        await expect(
            shell.sheet.getByText('Personal best', { exact: true })
        ).toHaveCount(0)
        await shell.recordsBack()
        await shell.expectStartSheet()
    })
})
