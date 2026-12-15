import { test, expect, type Page } from '@playwright/test'
import type { TetrisInitResult } from '@/lib/games/tetris/initFramework'
import { ICE_SLIDE_DAILY_2026_08_12_DIRECTIONS } from '@cetus/games/ice-slide/test-fixtures'
import {
    circuitFinalScore,
    computeCircuitPuzzle,
    seedCircuitRandom,
    solveCircuitPuzzle,
} from '../helpers/circuit-puzzle'
import { advanceGameTimeQueueingRAF } from '../helpers/clock-advance'
import { signInTestUser } from '../helpers/test-auth'
import { GameShellPage } from '../pages/GameShellPage'

/**
 * HPA-447 Stage 2 exit smoke: one authenticated score submit for a BaseGame
 * game (Tetris — injected `submitScore` config transport) and one
 * handle-based game (Ice Slide daily — explicit `saveGameScore` flow),
 * against the isolated file-based E2E DB. No /api/scores route mocks: the
 * real POST must land and the best score must be readable afterwards.
 *
 * HPA-1293 extension: the same real-API proof for the three standard-shell
 * pilots (Snake, Mine Grid, Circuit Hacker). Each qualifying run submits
 * EXACTLY one POST /api/scores (counted from request to settled save, plus
 * a post-result observation barrier so a delayed duplicate would fail),
 * the persisted best reads back, and the Records sheet's game-filtered
 * leaderboard request carries no mode/competitionKey scoping. A
 * non-qualifying Circuit Hacker failure submits nothing. Route
 * interception below is limited to two HOLDs that keep REAL responses
 * in flight (the held save POST and the held initial best GET, whose
 * delayed response is released as poisoned data the client's
 * generation guard discards once the Records refresh — a real API
 * call — has superseded it; see holdInitialBestLookup): never a mock
 * of a save or readback outcome.
 */

const DIRECTION_TO_KEY = {
    N: 'ArrowUp',
    E: 'ArrowRight',
    S: 'ArrowDown',
    W: 'ArrowLeft',
} as const

/* ------------------------------------------------------------------ *
 * Standard-shell smoke setup (HPA-1293)
 *
 * Same fake-clock design as games/standard-game-shell.spec.ts: the clock
 * is installed at T0 BEFORE the first goto() and paused at PAUSE_AT
 * (minutes beyond any real runtime) before Start, so live reads and
 * terminal runs cannot race the countdowns. Gameplay advances via
 * controlled `page.clock.runFor` ticks and REAL input only — the
 * `window.<game>Game` debug handles are read for state/determinism
 * (steering targets, safe-cell picks, settled saves), never to drive
 * input.
 * ------------------------------------------------------------------ */

/** Fixed fake-clock epoch T0 for page.clock.install. */
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0)
/** pauseAt target: ten minutes past T0 — beyond any real runtime budget. */
const PAUSE_AT = T0 + 600_000
/** One controlled snake move tick (a 150ms move fires within 200ms). */
const TICK = 200
/** Wall-death → Run complete sheet budget. */
const DEATH_TIMEOUT = 15000
/**
 * Constant seeded Math.random value for the Snake run: with the 20×20
 * grid every draw computes food cell (1,1) — floor(0.09 × 20) = 1 on both
 * axes — regardless of draw counts. Greedy real-key steering eats exactly
 * one food (score 10), then a downward kill hits the bottom wall: the
 * run scores EXACTLY SEEDED_RUN_SCORE.
 */
const SEEDED_RANDOM_VALUE = 0.09
/** Exact score of the seeded Snake run under that layout. */
const SEEDED_RUN_SCORE = 10

interface SnakeDebugState {
    direction: string
    gameStarted: boolean
    isGameOver: boolean
    score: number
    head: { x: number; y: number } | null
    food: { x: number; y: number } | null
}

/** Read-only projection of the snake model via the debug handle. */
async function snakeState(page: Page) {
    return page.evaluate(() => {
        const state = (
            window as unknown as {
                snakeGame?: {
                    getState?: () => Record<string, unknown> | undefined
                }
            }
        ).snakeGame?.getState?.()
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
            score: Number(state.score),
            head: segments[0] ?? null,
            food: food ? { x: Number(food.x), y: Number(food.y) } : null,
        } satisfies SnakeDebugState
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
 * reading head/food from the debug handle to decide each turn (greedy,
 * never reversing). Exits once the score reaches SEEDED_RUN_SCORE —
 * checked BEFORE the game-over state, since a food and a wall can land in
 * one control window. A death WITHOUT the score means the deterministic
 * layout diverged.
 */
async function eatOneFood(page: Page) {
    for (let step = 0; step < 60; step += 1) {
        const state = await snakeState(page)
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
 * bottom wall. Under the seeded layout the descending path never reaches
 * the respawned food, so the run dies with EXACTLY SEEDED_RUN_SCORE.
 */
async function steerToWallDeath(page: Page) {
    await page.keyboard.press('ArrowDown')
    await page.clock.runFor(4000)
}

/* ------------------------------------------------------------------ *
 * Mine Grid deterministic runs (seeded layouts from
 * standard-game-shell.spec.ts): a mulberry32 PRNG replaces Math.random
 * BEFORE navigation (MG_SEED verified against the real placeMines flood
 * behavior), and every run rewinds the page-wide PRNG to the seed right
 * before Start (achievement cards draw 60 values per card), so placeMines
 * always draws from offset 0. The strict first-reveal guard fails loudly
 * if the layout ever diverges.
 * ------------------------------------------------------------------ */

const MG_TITLE = 'Mine Grid'
/** Seed for the mulberry32 PRNG replacing Math.random (see above). */
const MG_SEED = 1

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
    isGameOver: boolean
    gameStarted: boolean
    result: string
    revealedSafeCells: number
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
            isGameOver: state.isGameOver === true,
            gameStarted: state.gameStarted === true,
            result: String(state.result),
            revealedSafeCells: Number(state.revealedSafeCells),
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

/** Install the seeded PRNG (mulberry32) over Math.random BEFORE
 * navigation; exposes window.__mgSeedReset for the per-run rewind. */
async function seedMineGridRandom(page: Page) {
    await page.addInitScript(seed => {
        let state = seed >>> 0
        Math.random = () => {
            state = (state + 0x6d2b79f5) | 0
            let t = Math.imul(state ^ (state >>> 15), 1 | state)
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296
        }
        ;(window as unknown as { __mgSeedReset?: () => void }).__mgSeedReset =
            () => {
                state = seed >>> 0
            }
    }, MG_SEED)
}

/** Rewind the seeded PRNG to MG_SEED right before a run starts, once the
 * session is mounted (the difficulty radios enable only then), so that
 * run's placeMines always consumes the same initial sequence. */
async function resetMineGridSeed(page: Page) {
    await expect(
        page.getByRole('radio', { name: 'Medium · 10×10', exact: true })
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
 * Divergence guard for a seeded run's FIRST reveal: the run must still be
 * playing and the verified layout must hold — exactly `expectedSafe`
 * hidden safe cells and `expectedMines` hidden mines (MG_SEED drawing
 * from offset 0; counts from the real placeMines + flood logic).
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
        for (const row of state.board) {
            for (const cell of row) {
                if (!cell.revealed && !cell.flagged) {
                    if (cell.hasMine) {
                        mines += 1
                    } else {
                        safe += 1
                    }
                }
            }
        }
        return { safe, mines }
    })
    expect(counts, 'board state after the first reveal').not.toBeNull()
    expect(
        counts?.safe,
        `seeded Mine Grid layout diverged (MG_SEED=${MG_SEED}, ${difficulty}): hidden safe cells`
    ).toBe(expectedSafe)
    expect(
        counts?.mines,
        `seeded Mine Grid layout diverged (MG_SEED=${MG_SEED}, ${difficulty}): hidden mines`
    ).toBe(expectedMines)
}

/**
 * Deterministic loss with real clicks: the first reveal (safe by
 * construction) materializes the layout, so the handle read finds a real
 * mine to click in Reveal mode. The caller asserts the Mine Detonated
 * sheet; `expected` carries the tier's exact simulated counts at the
 * strict first-reveal guard.
 */
async function runToMineDetonation(
    page: Page,
    expected: { difficulty: string; hiddenSafe: number; hiddenMines: number }
) {
    const firstCell: MgCell = { row: 5, col: 5 }
    await mgCell(page, firstCell).click()
    await expectSeededFirstReveal(
        page,
        expected.difficulty,
        firstCell,
        expected.hiddenSafe,
        expected.hiddenMines
    )
    const mine = await findMineCell(page)
    expect(mine, 'a mine cell exists after the first reveal').not.toBeNull()
    await mgCell(page, mine as MgCell).click()
}

/**
 * Collect every POST /api/scores request URL: a request listener sees the
 * attempt even if the response never lands, so no-save outcomes can
 * assert NOTHING was ever submitted and qualifying runs can assert the
 * exact submission count.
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

/** Collect every /api/leaderboard request URL for the Records-sheet
 * query-parameter proof (no mode/competitionKey scoping). */
function trackLeaderboardRequests(page: Page): string[] {
    const urls: string[] = []
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/leaderboard') {
            urls.push(request.url())
        }
    })
    return urls
}

/**
 * Post-result observation barrier: hold the finished state through a
 * real-time window and drain the network to idle BEFORE a submission-count
 * verdict, so a DELAYED duplicate save attempt would surface in the count.
 *
 * Every caller runs under the installed-and-PAUSED fake page clock, so a
 * save scheduled after the result could never fire during a real-time-only
 * window and the count would falsely stay clean. Advancing the fake clock
 * first (60 simulated seconds — far beyond any save-retry budget) fires
 * any such scheduled submission before the count is read; the real-time
 * window then drains its network activity.
 *
 * The advance uses the shell spec's QUEUED rAF stub
 * (helpers/clock-advance): frames scheduled during the advance are
 * preserved and replayed on restore instead of dropped, so a save armed by
 * a frame chain (frame → next frame → save timer) still gets its
 * opportunity to run — discarding the frames would leave that save
 * un-fired and the count falsely clean. The 1000ms flush window lets such
 * a chain arm and fire its timer; the run is already terminal, so no
 * exact-HUD window can drift during the flush.
 */
async function observeNoLateSave(page: Page) {
    await advanceGameTimeQueueingRAF(page, 60_000, 1000)
    await page.waitForTimeout(2500)
    await page.waitForLoadState('networkidle', { timeout: 10_000 })
}

/** Same-origin best readback through the page (session cookie included). */
async function readBestScore(page: Page, gameId: string) {
    return page.evaluate(async id => {
        const response = await fetch(`/api/scores/best?gameId=${id}`)
        return (await response.json()) as { bestScore: number | null }
    }, gameId)
}

/**
 * Hold a signed-in scenario's INITIAL best lookup until the Records
 * entry refresh has superseded it, then prove the refreshed result was
 * APPLIED before Start captures its baseline (pilot parity with
 * standard-game-shell.spec.ts `holdInitialBestLookup`, except the
 * refresh here uses the REAL API): the held first response is a
 * poisoned 999 the generation guard discards once the refresh starts,
 * and with no cached best row the 'No score yet' cell can only appear
 * when the real refresh applied as non-loading, error-free null data.
 * Without this, a still-pending initial GET at Start captures an
 * unknown baseline and a correct run can fail the later
 * 'No previous best' assertions. Later best lookups continue to the
 * real API.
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
        await route.continue()
    })
    return {
        count: () => bestLookupCount,
        release: () => releaseInitialBest(),
    }
}

/** Drive the applied-best gate: hold → Records entry refresh (real API) → release → back to Start. */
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

/** Escape a display name for interpolation into a RegExp (the name
 * carries the email local part, which may contain metacharacters). */
function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Give the fresh smoke user a deterministic display name so the
 * leaderboard-row assertions can filter by it. */
async function setDisplayName(page: Page, name: string) {
    const response = await page.request.post('/api/user/profile', {
        data: { name },
    })
    expect(response.status()).toBe(200)
}

/** The leaderboard requests the Records sheet sent must be EXACTLY the
 * game-filtered public query: the complete parameter set { gameId, limit }
 * with no extras and no mode/competitionKey scoping. */
function expectGameScopedLeaderboard(urls: string[], gameId: string) {
    expect(
        urls,
        'the Records sheet fetched the public leaderboard'
    ).not.toHaveLength(0)
    for (const url of urls) {
        const params = new URL(url).searchParams
        expect(
            [...params.keys()].sort(),
            'the leaderboard query carries exactly { gameId, limit }'
        ).toEqual(['gameId', 'limit'])
        expect(params.get('gameId')).toBe(gameId)
        expect(params.get('limit')).toBe('10')
        expect(params.get('mode')).toBeNull()
        expect(params.get('competitionKey')).toBeNull()
    }
}

test.describe('Authenticated score submit smoke', () => {
    test('BaseGame (Tetris) submits via the injected transport', async ({
        page,
    }) => {
        await signInTestUser(page)
        const shell = new GameShellPage(page, {
            path: '/tetris',
            boardId: 'tetris-board',
            debugHandle: 'tetrisGame',
        })
        await shell.goto()
        await expect(shell.startButton).toBeEnabled({
            timeout: 10_000,
        })

        const submitted = page.waitForResponse(
            response =>
                new URL(response.url()).pathname === '/api/scores' &&
                response.request().method() === 'POST',
            { timeout: 15_000 }
        )

        await page.evaluate(() => {
            const handle = (
                window as unknown as { tetrisGame: TetrisInitResult }
            ).tetrisGame
            handle.game.start()
            handle.game.addScore(120)
            void handle.endGame()
        })

        // Waiting for the response (not just the request) proves the save
        // completed server-side before the readback below.
        const response = await submitted
        expect(response.status()).toBe(200)
        expect(response.request().postDataJSON()).toMatchObject({
            gameId: 'tetris',
            score: 120,
        })

        // Read the persisted best back through the page (same-origin fetch,
        // session cookie included) rather than the API request context.
        const best = await page.evaluate(async () => {
            const response = await fetch('/api/scores/best?gameId=tetris')
            return (await response.json()) as { bestScore: number | null }
        })
        expect(best.bestScore).toBe(120)
    })

    test('handle-based (Ice Slide daily) submits via the explicit save flow', async ({
        page,
    }) => {
        await signInTestUser(page)
        // Pin the daily to the run captured by the deterministic fixture.
        await page.clock.setFixedTime(new Date('2026-08-12T20:00:00Z'))
        await page.goto('/ice-slide?mode=daily')

        await expect(async () => {
            await page.locator('#start-btn').click()
            await expect(page.locator('#start-btn')).toHaveCSS(
                'display',
                'none',
                { timeout: 500 }
            )
        }).toPass({ timeout: 10_000 })
        await expect(
            page.locator('#game-canvas-container canvas')
        ).toBeVisible()

        const submitted = page.waitForResponse(
            response =>
                new URL(response.url()).pathname === '/api/scores' &&
                response.request().method() === 'POST',
            { timeout: 30_000 }
        )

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
        await expect(page.locator('#game-over-overlay')).toBeVisible()

        const response = await submitted
        expect(response.status()).toBe(200)
        const body = response.request().postDataJSON()
        expect(body).toMatchObject({
            gameId: 'ice_slide',
            context: {
                mode: 'daily',
                competitionKey: 'ice-slide:daily:2026-08-12:g1:r1',
                rulesetVersion: 1,
            },
        })
        expect((body.gameData as { solved?: boolean }).solved).toBe(true)

        // Daily runs are scoped (mode/competitionKey set), so they are
        // intentionally excluded from the generic best-score route; the 200
        // above already proves the real route persisted the run (the payload
        // carries the achievements evaluation, which requires the save).
        const result = (await response.json()) as {
            success: boolean
            newAchievements: unknown[]
        }
        expect(result.success).toBe(true)
        expect(Array.isArray(result.newAchievements)).toBe(true)
    })

    test('Snake (standard shell) qualifying seeded run submits exactly once and reads back everywhere', async ({
        page,
    }) => {
        // Deterministic run + settle + records: explicit headroom under
        // parallel workers (same rationale as the pilot shell scenarios).
        test.setTimeout(120_000)
        const scorePosts = trackScorePosts(page)
        const leaderboardRequests = trackLeaderboardRequests(page)
        // Fresh user → resolved "no record yet" baseline; the display name
        // is pinned so the leaderboard row is assertable. Anchored on the
        // seeded user's UNIQUE email local-part — never Date.now() alone,
        // or two repetitions started in the same millisecond could collide
        // on one name — so no other user can carry the name the row match
        // anchors on.
        const email = await signInTestUser(page)
        const RECORDS_NAME = `Snake Smoke E2E ${email.split('@')[0]}`
        await setDisplayName(page, RECORDS_NAME)

        await page.clock.install({ time: T0 })
        // Deterministic food layout: seeded Math.random installed BEFORE
        // navigation (constant draw → food always at (1,1)).
        await page.addInitScript(value => {
            Math.random = () => value
        }, SEEDED_RANDOM_VALUE)
        const shell = new GameShellPage(page, {
            path: '/snake',
            boardId: 'snake-container',
            debugHandle: 'snakeGame',
        })
        // Applied-best gate (see holdInitialBestLookup): Start must
        // capture the resolved "no record yet" baseline, not an unknown
        // one from a still-pending initial GET.
        const initialBest = await holdInitialBestLookup(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet('Snake', { timeout: 30_000 })
        await awaitAppliedInitialBest(shell, initialBest)
        await shell.start()
        await shell.expectNoSheet()

        await eatOneFood(page)
        // Waiting for the RESPONSE (not just the request) proves the save
        // completed server-side before the readbacks below.
        const submitted = page.waitForResponse(
            response =>
                new URL(response.url()).pathname === '/api/scores' &&
                response.request().method() === 'POST',
            { timeout: 30_000 }
        )
        await steerToWallDeath(page)
        await shell.expectSheet('Run complete', { timeout: DEATH_TIMEOUT })
        const final = await snakeState(page)
        expect(final?.isGameOver).toBe(true)
        // Exact seeded score: one food, no drift.
        expect(final?.score).toBe(SEEDED_RUN_SCORE)

        const response = await submitted
        expect(response.status()).toBe(200)
        expect(response.request().postDataJSON()).toMatchObject({
            gameId: 'snake',
            score: SEEDED_RUN_SCORE,
        })

        // Settled CONFIRMED save before the sheet assertions; the fresh
        // user's first save earns the real First Bite reward, which opens
        // above Results and must be drained first.
        await shell.waitForSaveSettled('saved')
        await shell.dismissAllRewards()
        await expect(shell.resultsRecordValue()).toHaveText('None')
        await expect(shell.resultsRecord()).toContainText('New best')
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')

        // Exactly ONE submission for the qualifying run: settlement proves
        // the request completed, and the post-result observation barrier
        // gives any delayed duplicate the chance to surface.
        await observeNoLateSave(page)
        expect(
            scorePosts,
            'a qualifying run submits the score exactly once'
        ).toHaveLength(1)

        // Persisted best reads back through the real API.
        const best = await readBestScore(page, 'snake')
        expect(best.bestScore).toBe(SEEDED_RUN_SCORE)

        // Records: the sheet's leaderboard fetch is the plain game-filtered
        // public query (no mode/competitionKey scoping) and renders the
        // user's row with the saved score.
        await shell.openRecordsFromSheet()
        await expect(shell.recordsBestValue()).toHaveText(
            String(SEEDED_RUN_SCORE),
            { timeout: 15000 }
        )
        // The EXACT user row: the <dt> renders `{rank}. {name}` and the
        // name is run-unique, so the anchored dt match cannot hit another
        // user's row — no substring, no .first(); the row (the dt's parent
        // div) must occur exactly once. Its <dd> carries the score alone,
        // so the score assert cannot pass on a substring (10 in 100).
        const row = shell.sheet
            .locator('.std-rows dt')
            .filter({
                hasText: new RegExp(`^\\d+\\. ${escapeRegExp(RECORDS_NAME)}$`),
            })
            .locator('..')
        await expect(
            row,
            'exactly one leaderboard row for the run-unique user'
        ).toHaveCount(1)
        await expect(row.locator('dd')).toHaveText(String(SEEDED_RUN_SCORE))
        expectGameScopedLeaderboard(leaderboardRequests, 'snake')
        await shell.recordsBack()
        await shell.expectSheet('Run complete')
    })

    test('Circuit Hacker solved seeded run submits exactly once (pending → saved) and reads back', async ({
        page,
    }) => {
        test.setTimeout(150_000)
        const scorePosts = trackScorePosts(page)
        const leaderboardRequests = trackLeaderboardRequests(page)
        const email = await signInTestUser(page)
        const RECORDS_NAME = `Circuit Smoke E2E ${email.split('@')[0]}`
        await setDisplayName(page, RECORDS_NAME)

        await page.clock.install({ time: T0 })
        // Constant-draw PRNG on both sides (helpers/circuit-puzzle): page
        // and Node twin compute the SAME Easy puzzle regardless of draw
        // counts consumed before startGame().
        await seedCircuitRandom(page)
        const shell = new GameShellPage(page, {
            path: '/circuit-hacker',
            boardId: 'game-board',
            debugHandle: 'circuitHackerGame',
        })
        // Pass-through HOLD (route.continue delivers the REAL response):
        // keeps the save in flight so the pending phase is deterministically
        // observable. Never a mock.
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

        // Applied-best gate (see holdInitialBestLookup): the onStart
        // baseline capture must see the resolved "no record yet", not
        // an unknown from a still-pending initial GET.
        const initialBest = await holdInitialBestLookup(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet('Circuit Hacker', { timeout: 30_000 })
        await awaitAppliedInitialBest(shell, initialBest)
        // Seeded Easy solve via real clicks (the radio rides visually
        // hidden inside its segment label, so the click goes through the
        // visible label like a real user's).
        const easyRadio = page.getByRole('radio', {
            name: '5 × 5',
            exact: true,
        })
        await expect(easyRadio).toBeEnabled({ timeout: 15000 })
        await shell.sheet.getByText('5 × 5', { exact: true }).click()
        await expect(easyRadio).toBeChecked()
        await shell.start()
        await shell.expectNoSheet()
        await expect(page.locator('#game-canvas-container canvas')).toBeVisible(
            { timeout: 15000 }
        )

        const puzzle = computeCircuitPuzzle('easy')
        const { totalClicks } = await solveCircuitPuzzle(
            page,
            puzzle,
            (x, y) => page.mouse.click(x, y),
            'smoke seeded easy solve'
        )
        // The model's own final-score formula (frozen clock: the full
        // 120s Easy preset remains) — always > 0 for a solve.
        const expectedScore = circuitFinalScore(
            puzzle,
            120,
            totalClicks,
            'easy'
        )
        expect(expectedScore).toBeGreaterThan(0)

        await shell.expectSheet('Circuit powered!', { timeout: 15000 })
        await expect(page.locator('#final-score')).toHaveText(
            String(expectedScore)
        )

        // While the POST is held, the result must expose the PENDING save
        // status and the save line must say so — the required pending →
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

        // The response wait starts immediately before releasing the held
        // POST, so its 30s budget covers only the released response — the
        // held route guarantees it cannot arrive before this listener.
        const submitted = page.waitForResponse(
            response =>
                new URL(response.url()).pathname === '/api/scores' &&
                response.request().method() === 'POST',
            { timeout: 30_000 }
        )
        // Release the held POST; waiting for the response proves the real
        // save completed server-side.
        releaseSave()
        const response = await submitted
        expect(response.status()).toBe(200)
        const body = response.request().postDataJSON()
        expect(body).toMatchObject({
            gameId: 'circuit_hacker',
            score: expectedScore,
        })
        // The explicit-save gameData contract, asserted verbatim.
        expect(body.gameData).toEqual({
            difficulty: 'easy',
            secondsRemaining: 120,
            rotationsUsed: totalClicks,
            solved: true,
        })

        await shell.waitForSaveSettled('saved')
        // Drain the first-save reward BEFORE the observation barrier: the
        // barrier advances the fake clock and flushes the queued frames, so
        // a pending reward-card animation would get its timers fired while
        // the frames replay (see observeNoLateSave) — leaving the dialog
        // stuck.
        await shell.dismissAllRewards()
        expect(
            scorePosts,
            'a solved run submits the score exactly once'
        ).toHaveLength(1)
        await observeNoLateSave(page)
        expect(scorePosts, 'no delayed duplicate save').toHaveLength(1)

        // Sheet assertions: the first-save achievement was drained above.
        await expect(shell.resultsRecordValue()).toHaveText('None')
        await expect(shell.resultsRecord()).toContainText('New best')
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')

        const best = await readBestScore(page, 'circuit_hacker')
        expect(best.bestScore).toBe(expectedScore)

        await shell.openRecordsFromSheet()
        await expect(shell.recordsBestValue()).toHaveText(
            String(expectedScore),
            { timeout: 15000 }
        )
        // The EXACT user row (run-unique name; see the Snake test): the
        // anchored dt match cannot hit another user's row — no substring,
        // no .first(); the row (the dt's parent div) must occur exactly
        // once. Its <dd> carries the score alone, so the score assert
        // cannot pass on a substring.
        const row = shell.sheet
            .locator('.std-rows dt')
            .filter({
                hasText: new RegExp(`^\\d+\\. ${escapeRegExp(RECORDS_NAME)}$`),
            })
            .locator('..')
        await expect(
            row,
            'exactly one leaderboard row for the run-unique user'
        ).toHaveCount(1)
        await expect(row.locator('dd')).toHaveText(String(expectedScore))
        expectGameScopedLeaderboard(leaderboardRequests, 'circuit_hacker')
        await shell.recordsBack()
        await shell.expectSheet('Circuit powered!')
    })

    test('Circuit Hacker manual End run (non-qualifying failure) submits nothing', async ({
        page,
    }) => {
        const scorePosts = trackScorePosts(page)
        // Fresh user: nothing was ever saved, so the readback below proves
        // the failed run persisted nothing.
        await signInTestUser(page)
        await page.clock.install({ time: T0 })
        const shell = new GameShellPage(page, {
            path: '/circuit-hacker',
            boardId: 'game-board',
            debugHandle: 'circuitHackerGame',
        })
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet('Circuit Hacker', { timeout: 30_000 })
        await shell.start()
        await shell.expectNoSheet()

        // The manual stop exists ONLY while a run is live.
        const endRun = page.getByRole('button', {
            name: 'End run',
            exact: true,
        })
        await expect(endRun).toBeVisible()
        await endRun.click()
        await shell.expectSheet('Game over', { timeout: 15000 })
        await expect(page.locator('#final-score')).toHaveText('0')
        // Manual outcome: NO save line at all.
        await expect(shell.resultsSaveStatus()).toHaveText('')

        // Observation barrier before the no-POST verdict: a delayed save
        // attempt would surface in the request count.
        await observeNoLateSave(page)
        expect(scorePosts, 'a manual failure never submits a score').toEqual([])

        const best = await readBestScore(page, 'circuit_hacker')
        expect(best.bestScore).toBeNull()
    })

    test('Mine Grid cleared run keeps the legacy payload verbatim and submits once', async ({
        page,
    }) => {
        test.setTimeout(150_000)
        const scorePosts = trackScorePosts(page)
        const leaderboardRequests = trackLeaderboardRequests(page)
        const email = await signInTestUser(page)
        const RECORDS_NAME = `Mine Grid Smoke E2E ${email.split('@')[0]}`
        await setDisplayName(page, RECORDS_NAME)

        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        const shell = new GameShellPage(page, {
            path: '/mine-grid',
            boardId: 'game-board',
            debugHandle: 'mineGridGame',
        })
        // Applied-best gate (see holdInitialBestLookup): Start must
        // capture the resolved "no record yet" baseline, not an unknown
        // one from a still-pending initial GET.
        const initialBest = await holdInitialBestLookup(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(MG_TITLE, { timeout: 30_000 })
        await awaitAppliedInitialBest(shell, initialBest)
        // Easy tier (radio rides visually hidden inside its segment label).
        const easyRadio = page.getByRole('radio', {
            name: 'Easy · 8×8',
            exact: true,
        })
        await expect(easyRadio).toBeEnabled({ timeout: 15000 })
        await shell.sheet.getByText('Easy · 8×8', { exact: true }).click()
        await expect(easyRadio).toBeChecked()
        await resetMineGridSeed(page)
        const submitted = page.waitForResponse(
            response =>
                new URL(response.url()).pathname === '/api/scores' &&
                response.request().method() === 'POST',
            { timeout: 120_000 }
        )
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
            // Divergence guard on the FIRST reveal: MG_SEED=1 Easy floods
            // 21 cells from (0,0) — exactly 35 hidden safe cells and all 8
            // mines must remain, else the seeded layout diverged.
            if (step === 0) {
                await expectSeededFirstReveal(page, 'Easy', target, 35, 8)
            }
        }
        await shell.expectSheet('Cleared', { timeout: 15000 })
        // The frozen clock keeps the full 180s preset: 56 safe cells × 10
        // + 0 flag points + 180s × 5 time bonus = 1460 exactly.
        await expect(page.locator('#final-score')).toHaveText('1460')

        const response = await submitted
        expect(response.status()).toBe(200)
        const body = response.request().postDataJSON()
        expect(body).toMatchObject({ gameId: 'mine_grid', score: 1460 })
        // The SAME gameData keys the pre-migration initializer sent —
        // MineGridGame.getGameData() verbatim (unchanged by the shell
        // migration: same BaseGame/ScoreManager save path).
        expect(body.gameData).toEqual({
            difficulty: 'easy',
            cleared: true,
            revealedSafeCells: 56,
            incorrectFlagActions: 0,
            elapsedSeconds: 0,
        })

        await shell.waitForSaveSettled('saved')
        await shell.dismissAllRewards()
        await expect(shell.resultsRecordValue()).toHaveText('None')
        await expect(shell.resultsRecord()).toContainText('New best')
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')
        await observeNoLateSave(page)
        expect(
            scorePosts,
            'a cleared run submits the score exactly once'
        ).toHaveLength(1)

        const best = await readBestScore(page, 'mine_grid')
        expect(best.bestScore).toBe(1460)

        // Records readback (see the Snake test): the exact user row under
        // the run-unique display name, plus the game-scoped leaderboard
        // query proof.
        await shell.openRecordsFromSheet()
        await expect(shell.recordsBestValue()).toHaveText('1460', {
            timeout: 15000,
        })
        const row = shell.sheet
            .locator('.std-rows dt')
            .filter({
                hasText: new RegExp(`^\\d+\\. ${escapeRegExp(RECORDS_NAME)}$`),
            })
            .locator('..')
        await expect(
            row,
            'exactly one leaderboard row for the run-unique user'
        ).toHaveCount(1)
        await expect(row.locator('dd')).toHaveText('1460')
        expectGameScopedLeaderboard(leaderboardRequests, 'mine_grid')
        await shell.recordsBack()
        await shell.expectSheet('Cleared')
    })

    test('Mine Grid lost run submits its zero score with unchanged eligibility', async ({
        page,
    }) => {
        test.setTimeout(120_000)
        const scorePosts = trackScorePosts(page)
        await signInTestUser(page)

        await page.clock.install({ time: T0 })
        await seedMineGridRandom(page)
        const shell = new GameShellPage(page, {
            path: '/mine-grid',
            boardId: 'game-board',
            debugHandle: 'mineGridGame',
        })
        // Applied-best gate (see holdInitialBestLookup): Start must
        // capture the resolved "no record yet" baseline, not an unknown
        // one from a still-pending initial GET.
        const initialBest = await holdInitialBestLookup(page)
        await shell.goto()
        await page.clock.pauseAt(PAUSE_AT)
        await shell.expectSheet(MG_TITLE, { timeout: 30_000 })
        await awaitAppliedInitialBest(shell, initialBest)
        // Default Medium tier; the seed rewind makes the layout the
        // verified one (MG_SEED=1 Medium floods exactly 1 cell from (5,5)).
        await resetMineGridSeed(page)
        const submitted = page.waitForResponse(
            response =>
                new URL(response.url()).pathname === '/api/scores' &&
                response.request().method() === 'POST',
            { timeout: 60_000 }
        )
        await shell.start()
        await shell.expectNoSheet()

        // Deterministic loss after ≥1 revealed safe cell (real clicks).
        await runToMineDetonation(page, {
            difficulty: 'Medium',
            hiddenSafe: 84,
            hiddenMines: 15,
        })
        await shell.expectSheet('Mine Detonated', { timeout: 15000 })
        const final = await mineGridState(page)
        expect(final?.result).toBe('mine')
        // The scoring model returns 0 for ANY non-cleared result — the
        // revealed safe cell never counts on a loss.
        await expect(page.locator('#final-score')).toHaveText('0')

        // VERIFIED RULE: Mine Grid submits for EVERY finished run — there
        // is no score>0 gate (BaseGame.end → saveFinalScore is
        // unconditional, identical pre- and post-migration), and the
        // model's score for a detonated run is always 0. So the loss DOES
        // submit — carrying that 0 with the legacy payload keys.
        const response = await submitted
        expect(response.status()).toBe(200)
        const body = response.request().postDataJSON()
        expect(body).toMatchObject({ gameId: 'mine_grid', score: 0 })
        expect(body.gameData).toEqual({
            difficulty: 'medium',
            cleared: false,
            revealedSafeCells: 1,
            incorrectFlagActions: 0,
            elapsedSeconds: 0,
        })

        await shell.waitForSaveSettled('saved')
        // A saved 0 is the first recorded run but NEVER a New best badge.
        await shell.dismissAllRewards()
        await expect(shell.resultsRecordValue()).toHaveText('None')
        await expect(shell.resultsRecord().getByText('New best')).toHaveCount(0)
        await expect(shell.resultsSaveStatus()).toHaveText('Score saved')
        await observeNoLateSave(page)
        expect(scorePosts, 'the loss submits exactly once').toHaveLength(1)

        // The persisted best is the saved 0.
        const best = await readBestScore(page, 'mine_grid')
        expect(best.bestScore).toBe(0)
    })
})
