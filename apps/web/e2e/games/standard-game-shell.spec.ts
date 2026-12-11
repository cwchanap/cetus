import { test, expect, type Page, type Request } from '@playwright/test'
import { signInTestUser } from '../helpers/test-auth'
import { GameShellPage, requireBox } from '../pages/GameShellPage'

/**
 * Standard game shell coverage (HPA-1293) with Snake as the first pilot:
 * chrome, geometry, fonts, sheet flow (Start / Pause / Results), real
 * keyboard + touch input and the session-bar account affordances. Mine
 * Grid and Circuit Hacker scenarios are appended by later tasks.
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
 * Steer the live snake onto the seeded food cell with real arrow keys,
 * reading the head/food cells from the debug handle to decide each turn
 * (greedy, never reversing): the loop exits once the run's score has
 * reached SEEDED_RUN_SCORE (exactly one food under the seeded layout —
 * the New-best precondition). The score is checked BEFORE the game-over
 * state: the food and a wall can be reached within one control window,
 * and an already-eaten score is the intended outcome even then. A death
 * WITHOUT the score means the deterministic layout diverged.
 */
async function eatOneFood(page: Page) {
    for (let step = 0; step < 60; step += 1) {
        const state = await snakeState(page)
        // Score FIRST (see the doc comment): eating and a wall hit can
        // land inside one 200ms control window.
        if (state && state.score >= SEEDED_RUN_SCORE) {
            return
        }
        if (!state || state.isGameOver) {
            throw new Error(
                `run ended with score ${state?.score ?? 'unknown'} (< ${SEEDED_RUN_SCORE}): the deterministic seeded food layout diverged — re-verify the fixture`
            )
        }
        if (!state.head || !state.food) {
            throw new Error('snake head/food state unavailable')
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
    throw new Error('steering did not reach the food within 60 ticks')
}

/**
 * Kill the finished-eating run deterministically: steer DOWN into the
 * bottom wall. Under the seeded layout the head sits at (1,1) (or (0,1)
 * after an in-window overshoot) heading left, and the only live food
 * (respawned at the (0,0) fallback) is never on the descending path —
 * so the run dies with EXACTLY SEEDED_RUN_SCORE. The caller asserts the
 * Run complete sheet.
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
        await shell.expectGeometry({ barHeight: BAR_HEIGHT })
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
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // Precondition gate: the fresh user's first best-score lookup
        // must RESOLVE before the first Start captures its baseline —
        // creating the user does not guarantee the browser finished the
        // request, and a still-loading Start would capture 'unknown'
        // (Results would then correctly omit First recorded run / New
        // best). Viewing Records proves the resolution: its entry
        // refresh re-runs the best fetch, and the personal-best cell
        // only reads 'No score yet' from resolved data. But the cell
        // also renders that text from CACHED data while the entry
        // refresh is still in flight (loading), and a response listener
        // registered before the click can match the INITIAL lookup
        // instead of the entry refresh — so the gate identifies the
        // refresh as the first best request STARTED AFTER the Records
        // click (an in-flight initial lookup finishing after the click
        // cannot satisfy it), waits for its body to finish, and only
        // then idles the network (React applies the result in a
        // microtask once the body lands — long before the 500ms idle
        // window elapses), and asserts the applied best is ERROR-FREE:
        // a failed refresh keeps the cached 'No score yet' cell but
        // renders the best-score error row (and captureBestBaseline
        // then sees an error -> 'unknown'), so it must fail loudly
        // here instead of silently capturing an unknown baseline.
        // Test-only synchronization; production Start never waits.
        const bestRequests: Request[] = []
        page.on('request', request => {
            if (request.url().includes('/api/scores/best')) {
                bestRequests.push(request)
            }
        })
        const requestsBeforeRecords = bestRequests.length
        await shell.openRecordsFromSheet()
        await expect
            .poll(() => bestRequests.length, { timeout: 15000 })
            .toBeGreaterThan(requestsBeforeRecords)
        const entryResponse =
            await bestRequests[requestsBeforeRecords].response()
        expect(entryResponse?.ok(), 'Records entry best refresh').toBe(true)
        await entryResponse?.finished()
        await page.waitForLoadState('networkidle')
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
            await eatOneFood(page)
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

        // Baseline none + confirmed positive save: First recorded run,
        // the New best badge, and the saved confirmation — never an error.
        await expect(shell.resultsRecord()).toContainText('First recorded run')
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

        await expect(shell.resultsRecord()).toContainText(
            `Previous best: ${SEEDED_RUN_SCORE}`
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
        // Unknown baseline renders the neutral em-dash line.
        await expect(shell.resultsRecord()).toHaveText('Previous best: —')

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
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.start()
        await shell.expectNoSheet()
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(4000)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)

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
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // Deterministic terminal run (same shape as the results scenario).
        await shell.start()
        await shell.expectNoSheet()
        await page.keyboard.press('ArrowUp')
        await page.clock.runFor(4000)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)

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
        // Legacy div overlays are unmounted on this modal-presentation
        // route.
        await expect(page.locator('#achievement-award-overlay')).toHaveCount(0)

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
        await eatOneFood(page)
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
        await expect(reward).not.toBeVisible()
        await shell.expectSheet('Run complete')
        await shell.expectHeadingFocused()
        // Any follow-on card from the same save (e.g. a challenge) drains
        // through the same path; Results is still the open sheet.
        await shell.dismissAllRewards()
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

    test('legacy route (sudoku) keeps the div overlay reward presentation', async ({
        page,
    }) => {
        // Island hydration gate under parallel workers.
        test.setTimeout(60_000)
        await page.goto('/sudoku')
        await shell.waitForNotificationBridge()
        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)

        // Legacy presentation: the fixed overlay flips to display:flex and
        // no reward dialog exists.
        const overlay = page.locator('#achievement-award-overlay')
        await expect(overlay).toHaveCSS('display', 'flex')
        await expect(
            page.locator('dialog[data-cetus-reward-dialog]')
        ).toHaveCount(0)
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
        const RECORDS_NAME = 'Records Phone E2E'
        await signInTestUser(page)
        // Deterministic display name for the leaderboard-row assertion
        // (GameBar and the leaderboard render SSR/query-side).
        const response = await page.request.post('/api/user/profile', {
            data: { name: RECORDS_NAME },
        })
        expect(response.status()).toBe(200)

        await page.clock.install({ time: T0 })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)

        // A real deterministic run seeds the data: parity with desktop —
        // Records must show the SAVED best and a matching row, not just
        // any signed-in content.
        await shell.start()
        await shell.expectNoSheet()
        await page.keyboard.press('ArrowUp')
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
        await page.clock.runFor(4000)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)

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
