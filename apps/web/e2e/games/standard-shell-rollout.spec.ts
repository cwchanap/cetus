import { test, expect, type Page } from '@playwright/test'
import { signInTestUser } from '../helpers/test-auth'
import {
    expectPlayingLayout,
    expectShellReady,
    GameShellPage,
    requireBox,
    startRun,
    type ShellRoute,
} from '../pages/GameShellPage'
import { GAMES, GameID } from '@cetus/shared/games'
import {
    DEPTH_LABELS,
    getCatalogNumber,
    getDepth,
} from '@cetus/shared/organisms'
import { polarToWorld, ringRadius } from '@cetus/games/satellite-sync/geometry'

/**
 * Task 14 (HPA-1292): the 16-route StandardGameShell rollout acceptance
 * spec. For every migrated route at 1280×800 and 390×844 it verifies the
 * plan gates: Start fully in view without scrolling, zero horizontal
 * overflow, board + active dock inside the viewport during play, only
 * shell chrome rendered (no legacy breadcrumb, uppercase title, or
 * info-card sidebar), HUD ≤ 4 stats with Score first, and real
 * keyboard/pointer/touch playability (Sudoku number pad, Path Navigator
 * D-pad tap + hold, Evader/Asteroid Drift DirectionPad press/release,
 * the dock buttons on Signal Switch, Rhythm Reactor, Gravity Flip,
 * Chromatic Tide and Potion Sorter, Ice Slide swipe, Satellite Sync
 * pointer aim).
 *
 * Route data mirrors the field-plate table; kickers derive from the same
 * shared catalog data the shell's `gameKicker` reads. Handle save and
 * settlement policy lives in the describes further below; the
 * modal-blocked-input checks live in their own describe.
 */

/** Mirrors StandardGameShell.gameKicker without importing the shell
 * module (React + CSS side effects): the same shared catalog numbers. */
function kickerOf(id: GameID): string {
    const zone = DEPTH_LABELS[getDepth(id)].label
    const catalogNumber = getCatalogNumber(id, GAMES)
    if (catalogNumber === undefined) {
        return zone
    }
    return `N°·${String(catalogNumber).padStart(2, '0')} · ${zone}`
}

type PlayMode = 'keyboard' | 'pointer' | 'touch'

interface RolloutRoute extends ShellRoute {
    /** Desktop-leg input: keyboard where the game has real key play,
     * pointer for click-only boards (Reflex, Pattern Pulse, Memory
     * Matrix, Potion Sorter). */
    desktopMode: PlayMode
    /** False when the game's only input is the touch-only dock, which no
     * fine-pointer viewport can drive (the 390px resize leg then asserts
     * layout only). */
    finePointerPlay: boolean
    /** The run's focus lands in the board's text input (Quick Math,
     * Word Scramble), not the board host: Start skips the board-focus
     * gate. */
    inputOnStart?: boolean
    play(page: Page, shell: GameShellPage, mode: PlayMode): Promise<void>
}

/** Per-leg view of a route: touch-only docks are only rendered (and only
 * required by the geometry gate) on the coarse-pointer phone leg. */
const legRoute = (route: RolloutRoute, touch: boolean): ShellRoute => ({
    ...route,
    requireDock: route.touchOnlyDock ? touch : route.requireDock,
})

/* ------------------------------------------------------------------ */
/* Input helpers (real keyboard/pointer/touch only — debug handles are
 * read for state assertions and set up deterministic pre-aim states). */
/* ------------------------------------------------------------------ */

/**
 * Whole-page chrome gate. Retired GameScreen chrome (breadcrumb, aside
 * sidebar, info-card containers) stays gone; the page's ONE h1 is the
 * shell's sentence-case title (the GameBar wordmark is a <span>, never a
 * second h1, and no uppercase banner node); the whole VISIBLE page
 * outside <dialog> must sit inside AppLayout's shell-route regions —
 * the one GameBar header (the header slot), the .std-shell island
 * inside the single main landmark, or the Astro dev toolbar (dev
 * tooling, not app content) — Footer ABSENT (includeFooter={false}).
 * The sweep is display:contents-safe: it descends through wrappers with
 * no client rects of their own (the astro-island islands are exactly
 * that), so a visible non-dialog element inside the AppNotifications
 * island FAILS the gate instead of being skipped; and within .std-shell
 * the VISIBLE direct children are EXACTLY the title row, the HUD row
 * and the stage row in the shell's render order (dock and hint live
 * INSIDE the stage row: the stage's visible rows are exactly the
 * BOARD-HOST row FIRST, then the optional dock/hint rows in the shell's
 * own order — hintLast → dock, hint; else hint, dock — visibility
 * varies via touch-only docks and the coarse pointer). The sheet dialog
 * is the one allowed modal and is excluded from the sweep, so the gate
 * holds while a sheet is open (idle) AND in the playing state after
 * Start — where the test calls it again.
 */
async function expectNoLegacyChrome(page: Page, hintLast = true) {
    // Retired GameScreen chrome must stay gone on every shell route.
    await expect(page.locator('.std-breadcrumb')).toHaveCount(0)
    await expect(page.locator('aside')).toHaveCount(0)
    await expect(page.locator('[class*="info-card"]')).toHaveCount(0)
    await expect(page.locator('.std-sidebar')).toHaveCount(0)
    // Exactly one h1 IN THE APP'S LIGHT DOM, and it is the shell title
    // in sentence case (no all-uppercase text node — the retired
    // uppercase HUD banners). querySelectorAll cannot see the Astro dev
    // toolbar's shadow-DOM h1s (Playwright locators pierce open roots,
    // so a bare locator('h1') would count dev-only tooling), which is
    // exactly the app-markup scope this gate means.
    const titles = await page.evaluate(() =>
        [...document.querySelectorAll('h1')].map(h => ({
            class: h.className,
            text: (h.textContent ?? '').trim(),
        }))
    )
    expect(titles, 'the app renders exactly one h1').toHaveLength(1)
    expect(titles[0].class).toContain('std-title')
    expect(titles[0].text.length, 'h1 has a text node').toBeGreaterThan(0)
    expect(titles[0].text, 'title is sentence case').not.toBe(
        titles[0].text.toUpperCase()
    )
    // WHOLE-PAGE VISIBLE CONTENT — display:contents-safe sweep: starting
    // at the body children, every VISIBLE element outside <dialog> must
    // sit inside one of AppLayout's shell-route regions — the GameBar
    // header, the one located main .std-shell or the Astro dev toolbar.
    // Visibility is judged PER ELEMENT: an element is visible content
    // iff it has no `hidden` attribute, computed display is neither
    // `none` nor `contents` (contents wrappers recurse only), computed
    // visibility is exactly `visible`, and it has a non-empty client
    // rect. The walk NEVER prunes on visibility — it recurses into
    // children regardless of the element's own visibility/hidden state,
    // because CSS lets a child override an ancestor's `visibility:
    // hidden` back to `visible` (a `display: none` ancestor yields
    // empty rects for every descendant, so the per-element rect test
    // already covers that case) — aria-hidden is an a11y-tree removal,
    // never a pass. The walk descends through display:contents wrappers
    // (elements with no client rects of their own — the astro-island
    // islands, including the AppNotifications island, are exactly
    // that), so a visible non-dialog element inside them FAILS the gate
    // instead of being skipped; body > main is recursed through as the
    // conduit to .std-shell; and a boxed element inside an allowed
    // region prunes its whole subtree.
    const whole = await page.evaluate(() => {
        const rogue: string[] = []
        // The ONE real shell, identified by LOCATION: the first .std-shell
        // inside the main landmark. Only THAT element (identity comparison,
        // not the class) prunes its subtree — any other .std-shell-classed
        // element elsewhere is just content and fails the gate if visible.
        const realShell = document.querySelector('main .std-shell')
        const visit = (el: Element) => {
            // Allowed-region prunes (dialog, GameBar header, the ONE real
            // shell by identity, dev toolbar) are the ONLY prunes: the
            // walk never stops because an element is hidden.
            if (
                el.closest('dialog') !== null ||
                el.closest('body > header') !== null ||
                el === realShell ||
                el.closest('astro-dev-toolbar') !== null
            ) {
                return
            }
            const style = getComputedStyle(el)
            if (style.display === 'contents') {
                // No box of its own — recurse only.
                for (const child of el.children) {
                    visit(child)
                }
                return
            }
            // aria-hidden removes content from the accessibility tree; it
            // does NOT hide it visually — a visible aria-hidden notification
            // must fail this gate, so it is deliberately not checked here.
            const visible =
                el.getClientRects().length > 0 &&
                !(el as HTMLElement).hidden &&
                style.display !== 'none' &&
                style.visibility === 'visible'
            if (visible && !el.matches('body > main')) {
                rogue.push(el.tagName.toLowerCase())
            }
            // NEVER prune on visibility: a `visibility: hidden` parent may
            // have a child that flips back to `visible`, and that child is
            // judged on its own computed visibility + rect.
            for (const child of el.children) {
                visit(child)
            }
        }
        for (const child of document.body.children) {
            visit(child)
        }
        return {
            rogue,
            headers: document.querySelectorAll('body > header').length,
            mains: document.querySelectorAll('body > main').length,
            footerCount: document.querySelectorAll('footer').length,
        }
    })
    expect(
        whole.rogue,
        "no visible page content outside AppLayout's shell-route regions " +
            '(GameBar header, the main .std-shell, dev toolbar)'
    ).toEqual([])
    expect(whole.headers, 'exactly one body-level header').toBe(1)
    expect(whole.mains, 'exactly one body-level main').toBe(1)
    // The one header is the GameBar (its nav is aria-label="Game"; the
    // retired Navigation header's nav is "Primary").
    await expect(
        page.locator('body > header > nav[aria-label="Game"]')
    ).toHaveCount(1)
    // includeFooter={false} on every shell route — Footer must be absent.
    expect(whole.footerCount, 'footer absent on shell routes').toBe(0)
    // SHELL ROWS: StandardGameShell renders .std-shell's direct children
    // as the title row, the HUD row and the stage row, in that order,
    // with the dock and hint rows INSIDE the stage row (hintLast decides
    // their order) and the persistent sheet dialog as the last child —
    // excluded here as the one allowed modal. The VISIBLE direct children
    // must be EXACTLY those three rows with those exact class signatures,
    // in that order (an extra visible row, or a reordered title/HUD, is a
    // regression the whole-page sweep cannot see — .std-shell prunes its
    // subtree as an allowed region).
    const rows = await page.evaluate(() => {
        const visible = (el: Element) =>
            el.getClientRects().length > 0 && !(el as HTMLElement).hidden
        const shell = document.querySelector('.std-shell')
        const stage = document.querySelector('.std-stage')
        if (!shell || !stage) {
            return null
        }
        return {
            shellRows: [...shell.children]
                .filter(
                    row =>
                        visible(row) && row.tagName.toLowerCase() !== 'dialog'
                )
                .map(row => [...row.classList]),
            hostInsideStage: stage.querySelector('.std-board-host') !== null,
            stageRows: [...stage.children]
                .filter(visible)
                .map(row => [...row.classList]),
        }
    })
    expect(rows, 'the shell and stage render').not.toBeNull()
    if (!rows) {
        return
    }
    expect(
        rows.shellRows,
        'the visible .std-shell children are exactly the title, HUD and ' +
            'stage rows in the shell render order'
    ).toEqual([['std-trow'], ['std-hud'], ['std-stage']])
    // Dock and hint live inside the stage row: the stage's visible rows
    // are EXACTLY the board-host row first, then the optional dock/hint
    // rows in the shell's own order.
    expect(rows.hostInsideStage, 'the board host is inside the stage row').toBe(
        true
    )
    expect(
        rows.stageRows[0] ?? [],
        'the FIRST visible stage row is the board-host row'
    ).toContain('std-board-host')
    const canonical = hintLast
        ? ['std-dock', 'std-hint']
        : ['std-hint', 'std-dock']
    const tail = rows.stageRows.slice(1).map(classes => {
        const name = classes.find(c => c === 'std-dock' || c === 'std-hint')
        expect(
            name,
            `stage row is the optional dock/hint row, got: ${classes.join(' ')}`
        ).toBeDefined()
        return name as string
    })
    expect(new Set(tail).size, 'no duplicated optional stage rows').toBe(
        tail.length
    )
    let i = 0
    for (const name of tail) {
        i = canonical.indexOf(name, i) + 1
        expect(
            i,
            `optional rows follow the shell's own order (${canonical.join(', ')})`
        ).toBeGreaterThan(0)
    }
    // The one banner is the GameBar (the dev toolbar injects its own
    // generic <header> without a banner role).
    await expect(page.getByRole('banner')).toHaveCount(1)
}

/** Raw CDP touch drag: the coarse-pointer path for swipes the locator
 * tap cannot express. */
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

type TouchSession = Awaited<
    ReturnType<ReturnType<Page['context']>['newCDPSession']>
>

/** Press a point through a real touch; the caller polls WHILE held and
 * releases through the returned session (the proven DirectionPad-hold
 * structure — a released hold cannot accumulate thrust/repeats). */
async function touchPress(
    page: Page,
    point: { x: number; y: number }
): Promise<TouchSession> {
    const client = await page.context().newCDPSession(page)
    await client.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [point],
    })
    return client
}

async function touchRelease(client: TouchSession) {
    await client.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
    })
    await client.detach()
}

/** Press-and-hold a dock button, run `whileHeld` during the hold, then
 * release. */
async function holdButtonTouch(
    page: Page,
    button: ReturnType<Page['getByRole']>,
    whileHeld: () => Promise<void>
) {
    const box = await button.boundingBox()
    requireBox(box, 'dock button is rendered')
    const client = await touchPress(page, {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
    })
    try {
        await whileHeld()
    } finally {
        await touchRelease(client)
    }
}

const evaluateState = <T>(page: Page, read: () => T): Promise<T> =>
    page.evaluate(read)

async function readQuickMathProblem(page: Page): Promise<number> {
    const text = (await page.locator('#question').textContent()) ?? ''
    const op = text.includes('+') ? '+' : '-'
    const [a, b] = text.split(op).map(n => parseInt(n.trim(), 10))
    expect(Number.isFinite(a) && Number.isFinite(b), 'problem parsed').toBe(
        true
    )
    return op === '+' ? a + b : a - b
}

async function playQuickMath(
    page: Page,
    _shell: GameShellPage,
    mode: PlayMode
) {
    const answer = await readQuickMathProblem(page)
    const before = Number(await page.locator('#quick-math-score').innerText())
    const input = page.getByRole('textbox', { name: 'Enter answer' })
    if (mode === 'keyboard') {
        await page.keyboard.type(String(answer))
        await page.keyboard.press('Enter')
    } else {
        await input.fill(String(answer))
        await input.press('Enter')
    }
    await expect(page.locator('#quick-math-score')).toHaveText(
        String(before + 20)
    )
}

async function playWordScramble(
    page: Page,
    _shell: GameShellPage,
    mode: PlayMode
) {
    const word = await evaluateState(page, () => {
        const handle = (
            window as Window & {
                wordScrambleGame?: {
                    getState: () => {
                        currentChallenge: { originalWord: string } | null
                    }
                }
            }
        ).wordScrambleGame
        if (!handle) {
            throw new Error('Word Scramble debug handle not ready')
        }
        return handle.getState().currentChallenge?.originalWord ?? null
    })
    expect(word, 'a challenge is live').toBeTruthy()
    const input = page.locator('#answer-input')
    const before = Number(
        await page.locator('#word-scramble-correct').innerText()
    )
    if (mode === 'keyboard') {
        // The shell refocuses the answer input on Start-sheet close.
        await page.keyboard.type(word as string)
        await page.keyboard.press('Enter')
    } else {
        await input.fill(word as string)
        await input.press('Enter')
    }
    await expect(page.locator('#word-scramble-correct')).toHaveText(
        String(before + 1)
    )
}

/** Active coin's grid cell, read-only via the debug handle. */
async function readReflexCoin(
    page: Page
): Promise<{ row: number; col: number; cols: number } | null> {
    return evaluateState(page, () => {
        const handle = (
            window as Window & {
                reflexGame?: {
                    getState: () => {
                        isActive: boolean
                        grid: { id: string }[][]
                        objects: {
                            type: string
                            isActive: boolean
                            cell: { row: number; col: number }
                        }[]
                    }
                }
            }
        ).reflexGame
        if (!handle) {
            throw new Error('Reflex debug handle not ready')
        }
        const state = handle.getState()
        if (!state.isActive) {
            return null
        }
        const coin = state.objects.find(
            object => object.type === 'coin' && object.isActive
        )
        if (!coin) {
            return null
        }
        return {
            row: coin.cell.row,
            col: coin.cell.col,
            cols: state.grid[0].length,
        }
    })
}

async function playReflex(page: Page, _shell: GameShellPage, mode: PlayMode) {
    const canvas = page.locator('#game-canvas-container canvas')
    // Coins expire: retry taps until one lands (bounded, ~5s total).
    for (let attempt = 0; attempt < 8; attempt += 1) {
        const coin = await readReflexCoin(page)
        if (coin) {
            const box = await canvas.boundingBox()
            requireBox(box, 'Reflex canvas')
            const x = box.x + (box.width * (coin.col + 0.5)) / coin.cols
            const y = box.y + (box.height * (coin.row + 0.5)) / coin.cols
            if (mode === 'touch') {
                await page.touchscreen.tap(x, y)
            } else {
                await page.mouse.click(x, y)
            }
            const correct = await evaluateState(
                page,
                () =>
                    (
                        window as Window & {
                            reflexGame?: {
                                getState: () => { correctClicks: number }
                            }
                        }
                    ).reflexGame?.getState().correctClicks
            )
            if ((correct ?? 0) > 0) {
                break
            }
        }
        await page.waitForTimeout(400)
    }
    await expect
        .poll(() =>
            evaluateState(
                page,
                () =>
                    (
                        window as Window & {
                            reflexGame?: {
                                getState: () => { coinsCollected: number }
                            }
                        }
                    ).reflexGame?.getState().coinsCollected
            )
        )
        .toBeGreaterThanOrEqual(1)
    // The HUD score can clamp back to 0 when a retry tap lands on a
    // bomb that spawned on an expired coin's cell — the collected-coin
    // count above is the touch observable.
}

async function patternPulseState(page: Page) {
    return evaluateState(page, () => {
        const handle = (
            window as Window & {
                patternPulseGame?: {
                    getState: () => {
                        phase: string
                        sequence: number[]
                    }
                }
            }
        ).patternPulseGame
        if (!handle) {
            throw new Error('Pattern Pulse debug handle not ready')
        }
        return handle.getState()
    })
}

async function playPatternPulse(
    page: Page,
    _shell: GameShellPage,
    mode: PlayMode
) {
    await expect
        .poll(async () => (await patternPulseState(page)).phase)
        .toBe('input')
    const sequence = (await patternPulseState(page)).sequence
    for (const pad of sequence) {
        const padButton = page.locator(`[data-pattern-pad="${pad}"]`)
        if (mode === 'touch') {
            await padButton.tap()
        } else {
            await padButton.click()
        }
    }
    await expect(page.locator('#pattern-pulse-score')).not.toHaveText('0')
    await expect(page.locator('#pattern-pulse-length')).toHaveText(
        String(sequence.length + 1)
    )
}

async function playSignalSwitch(
    page: Page,
    shell: GameShellPage,
    mode: PlayMode
) {
    const gate = shell.dock.locator('[data-signal-lane]').nth(0)
    await expect(gate).toBeEnabled()
    const before = await gate.getAttribute('aria-label')
    expect(before, 'gate carries a state label').toBeTruthy()
    if (mode === 'keyboard') {
        await page.keyboard.press('1')
    } else if (mode === 'touch') {
        await gate.tap()
    } else {
        await gate.click()
    }
    await expect(gate).not.toHaveAttribute('aria-label', before as string)
}

async function rhythmInputCount(page: Page): Promise<number> {
    return (
        (await evaluateState(page, () => {
            const game = (
                window as Window & {
                    rhythmReactorGame?: {
                        game: {
                            getState: () => {
                                perfectHits: number
                                goodHits: number
                                strayPresses: number
                            }
                        }
                    }
                }
            ).rhythmReactorGame?.game
            if (!game) {
                throw new Error('Rhythm Reactor debug handle not ready')
            }
            const state = game.getState()
            return state.perfectHits + state.goodHits + state.strayPresses
        })) ?? 0
    )
}

async function playRhythmReactor(
    page: Page,
    shell: GameShellPage,
    mode: PlayMode
) {
    const before = await rhythmInputCount(page)
    // Stability drains on expired notes, and CI's slow runner made the old
    // cross-process press lose the race against the ±0.16s window (or the
    // note's expiry → "Miss." layout shift). So the window poll now fires
    // the hit SYNCHRONOUSLY in-page — through the real document keydown
    // listener / the lane button's own click() — the moment the first note
    // enters the window; no runner-speed gap exists in-page. The follow-up
    // real Playwright input is deliberately timing-free: an active,
    // unpaused game counts every hitLane as a hit OR a stray press, so it
    // only has to prove the transport (CDP keyboard/touch) still works.
    const lane = (await (
        await page.waitForFunction(
            (playMode: PlayMode) => {
                const game = (
                    window as Window & {
                        rhythmReactorGame?: {
                            game: {
                                getState: () => {
                                    elapsedSeconds: number
                                    pendingNotes: Array<{
                                        laneIndex: number
                                        hitTimeSeconds: number
                                    }>
                                }
                            }
                        }
                    }
                ).rhythmReactorGame?.game
                if (!game) {
                    return null
                }
                const state = game.getState()
                const note = state.pendingNotes[0]
                if (!note) {
                    return null
                }
                const remaining = note.hitTimeSeconds - state.elapsedSeconds
                if (!(remaining > 0 && remaining <= 0.1)) {
                    return null
                }
                if (playMode === 'keyboard') {
                    // Mirror isGameKeyBlocked (lib/keyboard.ts): the
                    // keydown must bubble to the document listener
                    // (initFramework) from a non-dialog, non-editable,
                    // non-button target — move focus off any such element
                    // so document.activeElement is the dispatch target.
                    const active =
                        document.activeElement instanceof HTMLElement
                            ? document.activeElement
                            : null
                    if (
                        active &&
                        (active.isContentEditable ||
                            active.closest(
                                'button, a, input, textarea, select'
                            ))
                    ) {
                        active.blur()
                    }
                    ;(document.activeElement ?? document.body).dispatchEvent(
                        new KeyboardEvent('keydown', {
                            key: 'dfjk'[note.laneIndex],
                            bubbles: true,
                            cancelable: true,
                        })
                    )
                } else {
                    // React onClick on the lane button → game.hitLane.
                    document
                        .querySelector<HTMLElement>(
                            `[data-rhythm-lane="${note.laneIndex}"]`
                        )
                        ?.click()
                }
                // Wrapped (lane 0 alone is falsy) — waitForFunction gates
                // on a truthy return.
                return { lane: note.laneIndex }
            },
            mode,
            { polling: 20, timeout: 15_000 }
        )
    ).jsonValue()) as { lane: number }
    const laneButton = shell.dock.locator(`[data-rhythm-lane="${lane.lane}"]`)
    await expect
        .poll(() => rhythmInputCount(page))
        .toBeGreaterThanOrEqual(before + 1)
    // Timing-free real Playwright input on the same lane: hit or stray
    // both advance the count, so this only verifies the real transport.
    if (mode === 'keyboard') {
        await page.keyboard.press('dfjk'[lane.lane])
    } else if (mode === 'touch') {
        await laneButton.tap()
    } else {
        await laneButton.click()
    }
    await expect
        .poll(() => rhythmInputCount(page))
        .toBeGreaterThanOrEqual(before + 2)
}

async function readAsteroidPlayerX(page: Page): Promise<number> {
    return (
        (await evaluateState(
            page,
            () =>
                (
                    window as Window & {
                        asteroidDriftGame?: {
                            getState: () => {
                                isActive: boolean
                                player: { x: number }
                            }
                        }
                    }
                ).asteroidDriftGame?.getState().player.x
        )) ?? 0
    )
}

async function playAsteroidDrift(
    page: Page,
    shell: GameShellPage,
    mode: PlayMode
) {
    const originX = await readAsteroidPlayerX(page)
    if (mode === 'touch') {
        // Hold WHILE polling: the released hold cannot accumulate thrust.
        await holdButtonTouch(
            page,
            shell.dpad().locator.getByRole('button', { name: 'Thrust right' }),
            async () => {
                await expect
                    .poll(() => readAsteroidPlayerX(page), { timeout: 5000 })
                    .toBeGreaterThan(originX)
            }
        )
    } else if (mode === 'keyboard') {
        await page.keyboard.down('d')
        await expect
            .poll(() => readAsteroidPlayerX(page), { timeout: 5000 })
            .toBeGreaterThan(originX)
        await page.keyboard.up('d')
    } else {
        // No fine-pointer input exists (the D-pad is touch-only).
        throw new Error('Asteroid Drift has no pointer-mode play')
    }
}

async function readPathNavigatorCursor(page: Page) {
    return evaluateState(page, () => {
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

async function playPathNavigator(
    page: Page,
    shell: GameShellPage,
    mode: PlayMode
) {
    const origin = await readPathNavigatorCursor(page)
    if (mode === 'touch') {
        // Tap = one 25px step; hold ≥200ms = immediate step + repeats
        // (≥3 steps) — the proven D-pad cadence.
        await shell.dpad().press('right')
        await expect
            .poll(() => readPathNavigatorCursor(page))
            .toEqual({ x: origin.x + 25, y: origin.y })
        const right = shell.dpad().locator.getByRole('button', {
            name: 'Right',
            exact: true,
        })
        await holdButtonTouch(page, right, async () => {
            await expect
                .poll(async () => (await readPathNavigatorCursor(page)).x, {
                    timeout: 5000,
                })
                .toBeGreaterThanOrEqual(origin.x + 75)
        })
        return
    }
    if (mode === 'keyboard') {
        await page.keyboard.press('ArrowRight')
        await expect
            .poll(() => readPathNavigatorCursor(page))
            .toEqual({ x: origin.x + 25, y: origin.y })
        return
    }
    throw new Error('Path Navigator has no pointer-mode play')
}

// Bottom→top liquid colors per tube (renderer order; proven read).
const readPotionTubes = (page: Page) =>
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

async function playPotionSorter(
    page: Page,
    shell: GameShellPage,
    mode: PlayMode
) {
    // Default difficulty is Medium — pick a VALID pour from the live
    // board (a tube with liquid into a tube with room for it).
    const tubes = await readPotionTubes(page)
    let sourceIndex = -1
    let destIndex = -1
    for (let index = 0; index < tubes.length; index += 1) {
        if (tubes[index].length === 0) {
            continue
        }
        const top = tubes[index][tubes[index].length - 1]
        const dest = tubes.findIndex(
            (tube, other) =>
                other !== index && tube.length < 4 && tube.every(l => l === top)
        )
        if (dest >= 0) {
            sourceIndex = index
            destIndex = dest
            break
        }
    }
    expect(sourceIndex, 'a valid pour exists').toBeGreaterThanOrEqual(0)
    const movesBefore = Number(
        await page.locator('#potion-sorter-moves').innerText()
    )
    const undosBefore = Number(
        await page.locator('#potion-sorter-undos').innerText()
    )
    const tube = (index: number) => page.locator(`[data-tube-index="${index}"]`)
    if (mode === 'touch') {
        await tube(sourceIndex).tap()
        await tube(destIndex).tap()
    } else {
        await tube(sourceIndex).click()
        await tube(destIndex).click()
    }
    await expect(page.locator('#potion-sorter-moves')).toHaveText(
        String(movesBefore + 1)
    )
    const undo = shell.dock.getByRole('button', { name: 'Undo last pour' })
    if (mode === 'touch') {
        await undo.tap()
    } else {
        await undo.click()
    }
    await expect(page.locator('#potion-sorter-undos')).toHaveText(
        String(undosBefore + 1)
    )
    expect(await readPotionTubes(page)).toEqual(tubes)
}

async function readGravityFlips(page: Page): Promise<number> {
    return (
        (await evaluateState(
            page,
            () =>
                (
                    window as Window & {
                        gravityFlipGame?: {
                            getGame: () => { getState: () => { flips: number } }
                        }
                    }
                ).gravityFlipGame
                    ?.getGame()
                    .getState().flips
        )) ?? 0
    )
}

async function playGravityFlip(
    page: Page,
    shell: GameShellPage,
    mode: PlayMode
) {
    // The authored spike ends the run within seconds: when a leg lands
    // on a finished run, take the generic shell restart path (Results →
    // Play again → Start) before flipping.
    if ((await shell.sheet.getAttribute('data-sheet')) === 'results') {
        await shell.playAgain()
        await shell.start()
    }
    const before = await readGravityFlips(page)
    if (mode === 'keyboard') {
        await page.keyboard.press(' ')
    } else {
        const flip = shell.dock.getByRole('button', { name: /Flip gravity/ })
        if (mode === 'touch') {
            await flip.tap()
        } else {
            await flip.click()
        }
    }
    await expect
        .poll(() => readGravityFlips(page))
        .toBeGreaterThanOrEqual(before + 1)
}

async function readChromaticTideCurrent(page: Page): Promise<string> {
    return evaluateState(page, () => {
        const handle = (
            window as Window & {
                chromaticTideGame?: {
                    getState: () => { territoryColor: string }
                }
            }
        ).chromaticTideGame
        if (!handle) {
            throw new Error('Chromatic Tide debug handle not ready')
        }
        return handle.getState().territoryColor
    })
}

async function playChromaticTide(
    page: Page,
    _shell: GameShellPage,
    mode: PlayMode
) {
    const current = await readChromaticTideCurrent(page)
    const buttons = page.locator('[data-tide-color]')
    const count = await buttons.count()
    expect(count, 'colour dock buttons rendered').toBeGreaterThanOrEqual(2)
    let target: string | null = null
    for (let index = 0; index < count; index += 1) {
        const id = await buttons.nth(index).getAttribute('data-tide-color')
        if (id && id !== current) {
            target = id
            break
        }
    }
    expect(target, 'a non-current colour exists').toBeTruthy()
    const movesBefore = Number(
        await page.locator('#chromatic-tide-moves').innerText()
    )
    const button = page.locator(`[data-tide-color="${target}"]`)
    if (mode === 'touch') {
        await button.tap()
    } else {
        await button.click()
    }
    await expect(page.locator('#chromatic-tide-moves')).toHaveText(
        String(movesBefore + 1)
    )
}

async function playMemoryMatrix(
    page: Page,
    _shell: GameShellPage,
    mode: PlayMode
) {
    const faceDown = page.locator('#memory-board .memory-card[role="button"]')
    await expect(faceDown.first()).toBeVisible()
    // Pin the card by its grid position: flipping releases role="button",
    // so a `.first()` re-query would resolve to a DIFFERENT card.
    const target = faceDown.first()
    const row = await target.getAttribute('data-row')
    const col = await target.getAttribute('data-col')
    const card = page.locator(
        `#memory-board .memory-card[data-row="${row}"][data-col="${col}"]`
    )
    if (mode === 'touch') {
        await card.tap()
    } else {
        await card.click()
    }
    await expect(card).toHaveAttribute('aria-label', /face up/)
    await expect(card).not.toHaveText('?')
}

/** First playable (non-given) cell, read-only via the debug handle. */
async function firstPlayableSudokuCell(
    page: Page
): Promise<{ row: number; col: number }> {
    const cell = await evaluateState(page, () => {
        const state = (
            window as Window & {
                sudokuGame?: {
                    getState?: () => {
                        grid?: {
                            cells?: { isGiven?: boolean }[][]
                        }
                    }
                }
            }
        ).sudokuGame?.getState?.()
        const cells = state?.grid?.cells
        if (!cells) {
            throw new Error('Sudoku debug handle not ready')
        }
        for (let row = 0; row < cells.length; row += 1) {
            for (let col = 0; col < cells[row].length; col += 1) {
                if (!cells[row][col].isGiven) {
                    return { row, col }
                }
            }
        }
        return null
    })
    expect(cell, 'a playable cell exists').toBeTruthy()
    return cell as { row: number; col: number }
}

const sudokuCell = (page: Page, cell: { row: number; col: number }) =>
    page.locator(`.sudoku-cell[data-row="${cell.row}"][data-col="${cell.col}"]`)

async function playSudoku(page: Page, shell: GameShellPage, mode: PlayMode) {
    const cell = sudokuCell(page, await firstPlayableSudokuCell(page))
    if (mode === 'touch') {
        // EVERY pad button maps to its own digit: select, place 1-9 one
        // at a time (each placement releases the selection), asserting
        // the exact button→digit mapping per tap.
        for (let digit = 1; digit <= 9; digit += 1) {
            await cell.tap()
            await shell.dock
                .getByRole('button', { name: `Enter ${digit}` })
                .tap()
            await expect(cell).toHaveText(String(digit))
        }
        // The placement released the selection — reselect, then clear.
        await cell.tap()
        await shell.dock.getByRole('button', { name: 'Clear cell' }).tap()
        await expect(cell).toHaveText('')
    } else {
        await cell.click()
        // Keyboard play: digits reach the guarded document handler.
        await page.keyboard.press('5')
        await expect(cell).toHaveText('5')
    }
}

async function playIceSlide(page: Page, _shell: GameShellPage, mode: PlayMode) {
    // A stage clear opens #stage-clear-overlay and LOCKS input until
    // Continue — dismiss a leftover overlay before input and after.
    const dismissStageClear = async () => {
        const overlay = page.locator('#stage-clear-overlay')
        if (await overlay.isVisible()) {
            await page.locator('#stage-clear-continue-btn').click()
            await expect(overlay).toBeHidden()
        }
    }
    await dismissStageClear()
    const canvas = page.locator('#game-canvas-container canvas')
    const levelBefore = Number(
        await page.locator('#ice-slide-level').innerText()
    )
    if (mode === 'touch') {
        const box = await canvas.boundingBox()
        requireBox(box, 'Ice Slide canvas')
        const y = box.y + box.height / 2
        await touchDrag(
            page,
            { x: box.x + box.width / 2, y },
            { x: box.x + box.width / 2, y: y + 120 }
        )
    } else if (mode === 'keyboard') {
        await page.keyboard.press('ArrowDown')
    } else {
        // Pointer swipe: level 2's solution may need several slides in
        // an unknown direction — the observable is an ACCEPTED slide
        // (the total moves counter); noop slides change nothing.
        const box = await canvas.boundingBox()
        requireBox(box, 'Ice Slide canvas')
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        const movesBefore = Number(
            await page.locator('#ice-slide-moves').innerText()
        )
        const targets = [
            { x: x, y: y + 120 },
            { x: x - 120, y: y },
            { x: x + 120, y: y },
            { x: x, y: y - 120 },
        ]
        for (const to of targets) {
            await page.mouse.move(x, y)
            await page.mouse.down()
            await page.mouse.move(to.x, to.y, { steps: 4 })
            await page.mouse.up()
            const moves = Number(
                await page.locator('#ice-slide-moves').innerText()
            )
            if (moves > movesBefore) {
                break
            }
        }
        await expect(page.locator('#ice-slide-moves')).toHaveText(
            String(movesBefore + 1),
            { timeout: 5000 }
        )
        await expect(page.locator('#ice-slide-score')).not.toHaveText('0')
        await dismissStageClear()
        return
    }
    await expect(page.locator('#ice-slide-level')).toHaveText(
        String(levelBefore + 1),
        { timeout: 5000 }
    )
    await expect(page.locator('#ice-slide-score')).not.toHaveText('0')
    await dismissStageClear()
}

/** Screen-space point of satellite 0 (rebuilds the renderer layout
 * arithmetic from the pure geometry module + the canvas box). */
async function satelliteScreenPoint(page: Page) {
    const sat = await evaluateState(page, () => {
        const game = (
            window as Window & {
                satelliteSyncGame?: {
                    getGame: () => {
                        update: (dt: number) => void
                        getState: () => {
                            satellites: { ring: number; angle: number }[]
                            targets: { ring: number }[]
                        }
                    }
                }
            }
        ).satelliteSyncGame?.getGame()
        if (!game) {
            throw new Error('Satellite Sync debug handle not ready')
        }
        game.update(0)
        const state = game.getState()
        return {
            ring: state.satellites[0].ring,
            angle: state.satellites[0].angle,
            rings:
                Math.max(
                    ...state.satellites.map(s => s.ring),
                    ...state.targets.map(t => t.ring)
                ) + 1,
        }
    })
    const canvas = page.locator('#game-canvas-container canvas')
    const box = await canvas.boundingBox()
    requireBox(box, 'Satellite Sync canvas')
    const scale =
        (Math.min(box.width, box.height) * 0.42) / ringRadius(sat.rings - 1)
    const world = polarToWorld(sat.ring, sat.angle)
    return {
        x: box.x + box.width / 2 + world.x * scale,
        y: box.y + box.height / 2 + world.y * scale,
    }
}

async function readSatelliteAim(page: Page): Promise<number> {
    return (
        (await evaluateState(
            page,
            () =>
                (
                    window as Window & {
                        satelliteSyncGame?: {
                            getGame: () => {
                                getState: () => {
                                    satellites: { aimAngle: number }[]
                                }
                            }
                        }
                    }
                ).satelliteSyncGame
                    ?.getGame()
                    .getState().satellites[0].aimAngle
        )) ?? 0
    )
}

async function playSatelliteSync(
    page: Page,
    _shell: GameShellPage,
    mode: PlayMode
) {
    if (mode === 'keyboard') {
        // Keyboard play: pre-aim a live snap candidate through the debug
        // handle, then the real q + Enter lock scores the hit.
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
                        }
                    }
                }
            ).satelliteSyncGame?.getGame()
            game?.update(0)
            game?.aimAtTarget('sat-0', 'target-0')
        })
        await page.keyboard.press('q')
        await page.keyboard.press('Enter')
        await expect(page.locator('#satellite-sync-score')).toHaveText('100')
        return
    }
    // Pointer/touch aim: drag FROM satellite 0 — the pointerdown grabs
    // it (world-space grab radius), the drag re-aims, the release keeps
    // the last bearing.
    const from = await satelliteScreenPoint(page)
    const to = { x: from.x + 70, y: from.y + 10 }
    const aimBefore = await readSatelliteAim(page)
    if (mode === 'touch') {
        await touchDrag(page, from, to)
    } else {
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(to.x, to.y, { steps: 5 })
        await page.mouse.up()
    }
    await expect
        .poll(
            async () => {
                const aim = await readSatelliteAim(page)
                return Math.abs(aim - aimBefore) > 5
            },
            { timeout: 5000 }
        )
        .toBe(true)
}

/* ------------------------------------------------------------------ */
/* The 16-route table — hud arrays, aspects and docks from the plan's
 * spec table (verbatim). */
/* ------------------------------------------------------------------ */

const ROUTES: RolloutRoute[] = [
    {
        id: 'quick-math',
        gameId: GameID.QUICK_MATH,
        path: '/quick-math',
        title: 'Quick Math',
        kicker: kickerOf(GameID.QUICK_MATH),
        boardId: 'quick-math-container',
        // boardFit="auto" (host height follows content) — the ONLY
        // explicit aspect-gate opt-out; omitted would default to square.
        boardAspect: null,
        hud: ['Score', 'Time', 'Correct', 'Questions'],
        requireDock: false,
        inputOnStart: true,
        desktopMode: 'keyboard',
        finePointerPlay: true,
        play: playQuickMath,
    },
    {
        id: 'word-scramble',
        gameId: GameID.WORD_SCRAMBLE,
        path: '/word-scramble',
        title: 'Word Scramble',
        kicker: kickerOf(GameID.WORD_SCRAMBLE),
        boardId: 'game-board',
        // No boardFit prop: the default square aspect-ratio host — the
        // square gate stays ON (never silently skipped).
        boardAspect: 1,
        hud: ['Score', 'Time', 'Correct', 'Words'],
        requireDock: false,
        inputOnStart: true,
        desktopMode: 'keyboard',
        finePointerPlay: true,
        play: playWordScramble,
    },
    {
        id: 'reflex',
        gameId: GameID.REFLEX,
        path: '/reflex',
        title: 'Reflex Coin Collection',
        kicker: kickerOf(GameID.REFLEX),
        boardId: 'game-canvas-container',
        boardAspect: 1,
        canvasSelector: '#game-canvas-container canvas',
        canvasAspect: 1,
        hud: ['Score', 'Time', 'Coins', 'Accuracy'],
        requireDock: false,
        desktopMode: 'pointer',
        finePointerPlay: true,
        play: playReflex,
    },
    {
        id: 'evader',
        gameId: GameID.EVADER,
        path: '/evader',
        title: 'Evader',
        kicker: kickerOf(GameID.EVADER),
        boardId: 'game-canvas-container',
        boardAspect: 8 / 3,
        canvasSelector: '#game-canvas-container canvas',
        canvasSlackPx: 4,
        hud: ['Score', 'Time', 'Coins', 'Bombs'],
        requireDock: true,
        touchOnlyDock: true,
        hintLast: false,
        desktopMode: 'keyboard',
        finePointerPlay: false,
        play: (page, shell, mode) => playEvader(page, shell, mode),
    },
    {
        id: 'pattern-pulse',
        gameId: GameID.PATTERN_PULSE,
        path: '/pattern-pulse',
        title: 'Pattern Pulse',
        kicker: kickerOf(GameID.PATTERN_PULSE),
        boardId: 'pattern-pulse-container',
        boardAspect: 1,
        hud: ['Score', 'Time', 'Length', 'Mistakes'],
        requireDock: false,
        desktopMode: 'pointer',
        finePointerPlay: true,
        play: playPatternPulse,
    },
    {
        id: 'signal-switch',
        gameId: GameID.SIGNAL_SWITCH,
        path: '/signal-switch',
        title: 'Signal Switch',
        kicker: kickerOf(GameID.SIGNAL_SWITCH),
        boardId: 'signal-switch-container',
        boardAspect: 20 / 9,
        canvasSelector: '#signal-switch-canvas canvas',
        canvasAspect: 20 / 9,
        hud: ['Score', 'Time', 'Integrity', 'Combo'],
        requireDock: true,
        hintLast: true,
        desktopMode: 'keyboard',
        finePointerPlay: true,
        play: playSignalSwitch,
    },
    {
        id: 'rhythm-reactor',
        gameId: GameID.RHYTHM_REACTOR,
        path: '/rhythm-reactor',
        title: 'Rhythm Reactor',
        kicker: kickerOf(GameID.RHYTHM_REACTOR),
        boardId: 'rhythm-reactor-container',
        boardAspect: 40 / 21,
        canvasSelector: '#rhythm-reactor-canvas canvas',
        canvasAspect: 40 / 21,
        hud: ['Score', 'Time', 'Combo', 'Stability'],
        requireDock: true,
        hintLast: true,
        desktopMode: 'keyboard',
        finePointerPlay: true,
        play: playRhythmReactor,
    },
    {
        id: 'asteroid-drift',
        gameId: GameID.ASTEROID_DRIFT,
        path: '/asteroid-drift',
        title: 'Asteroid Drift',
        kicker: kickerOf(GameID.ASTEROID_DRIFT),
        boardId: 'asteroid-drift-container',
        boardAspect: 5 / 3,
        canvasSelector: '#asteroid-drift-canvas canvas',
        canvasAspect: 5 / 3,
        hud: ['Score', 'Time', 'Orbs', 'Speed'],
        requireDock: true,
        touchOnlyDock: true,
        hintLast: false,
        desktopMode: 'keyboard',
        finePointerPlay: false,
        play: playAsteroidDrift,
    },
    {
        id: 'path-navigator',
        gameId: GameID.PATH_NAVIGATOR,
        path: '/path-navigator',
        title: 'Path Navigator',
        kicker: kickerOf(GameID.PATH_NAVIGATOR),
        boardId: 'path-navigator-container',
        boardAspect: 4 / 3,
        canvasSelector: '#path-navigator-container canvas',
        canvasAspect: 4 / 3,
        hud: ['Score', 'Time', 'Level'],
        requireDock: true,
        touchOnlyDock: true,
        hintLast: false,
        desktopMode: 'keyboard',
        finePointerPlay: false,
        play: playPathNavigator,
    },
    {
        id: 'potion-sorter',
        gameId: GameID.POTION_SORTER,
        path: '/potion-sorter',
        title: 'Potion Sorter',
        kicker: kickerOf(GameID.POTION_SORTER),
        boardId: 'potion-sorter-container',
        // boardFit="auto" (wrapping tube grid) — explicit opt-out.
        boardAspect: null,
        hud: ['Score', 'Time', 'Moves', 'Undos'],
        requireDock: true,
        hintLast: true,
        desktopMode: 'pointer',
        finePointerPlay: true,
        play: playPotionSorter,
    },
    {
        id: 'gravity-flip',
        gameId: GameID.GRAVITY_FLIP,
        path: '/gravity-flip',
        title: 'Gravity Flip',
        kicker: kickerOf(GameID.GRAVITY_FLIP),
        boardId: 'gravity-flip-container',
        boardAspect: 5 / 2,
        canvasSelector: '#gravity-flip-canvas canvas',
        canvasAspect: 5 / 2,
        hud: ['Score', 'Time', 'Stars', 'Distance'],
        requireDock: true,
        hintLast: true,
        desktopMode: 'keyboard',
        finePointerPlay: true,
        play: playGravityFlip,
    },
    {
        id: 'chromatic-tide',
        gameId: GameID.CHROMATIC_TIDE,
        path: '/chromatic-tide',
        title: 'Chromatic Tide',
        kicker: kickerOf(GameID.CHROMATIC_TIDE),
        boardId: 'chromatic-tide-container',
        boardAspect: 1,
        hud: ['Score', 'Time', 'Moves', 'Captured'],
        requireDock: true,
        hintLast: true,
        desktopMode: 'keyboard',
        finePointerPlay: true,
        play: playChromaticTide,
    },
    {
        id: 'memory-matrix',
        gameId: GameID.MEMORY_MATRIX,
        path: '/memory-matrix',
        title: 'Memory Matrix',
        kicker: kickerOf(GameID.MEMORY_MATRIX),
        boardId: 'memory-matrix-container',
        boardAspect: 4 / 3,
        hud: ['Score', 'Time', 'Pairs', 'Accuracy'],
        requireDock: false,
        desktopMode: 'pointer',
        finePointerPlay: true,
        play: playMemoryMatrix,
    },
    {
        id: 'sudoku',
        gameId: GameID.SUDOKU,
        path: '/sudoku',
        title: 'Sudoku',
        kicker: kickerOf(GameID.SUDOKU),
        boardId: 'sudoku-container',
        boardAspect: 1,
        hud: ['Score', 'Time', 'Filled'],
        requireDock: true,
        touchOnlyDock: true,
        hintLast: false,
        desktopMode: 'keyboard',
        finePointerPlay: false,
        play: playSudoku,
    },
    {
        id: 'ice-slide',
        gameId: GameID.ICE_SLIDE,
        path: '/ice-slide',
        title: 'Ice Slide',
        kicker: kickerOf(GameID.ICE_SLIDE),
        boardId: 'game-board',
        // boardFit="auto" — explicit opt-out (the only omitted-aspect
        // canvas route; the host height follows the canvas).
        boardAspect: null,
        canvasSelector: '#game-canvas-container canvas',
        canvasAfterStart: true,
        hud: ['Score', 'Level', 'Moves', 'Crystals'],
        requireDock: false,
        desktopMode: 'keyboard',
        finePointerPlay: true,
        play: playIceSlide,
    },
    {
        id: 'satellite-sync',
        gameId: GameID.SATELLITE_SYNC,
        path: '/satellite-sync',
        title: 'Satellite Sync',
        kicker: kickerOf(GameID.SATELLITE_SYNC),
        boardId: 'game-board',
        boardAspect: 1,
        canvasSelector: '#game-canvas-container canvas',
        canvasAspect: 1,
        canvasAfterStart: true,
        hud: ['Score', 'Time', 'Level', 'Combo'],
        requireDock: false,
        desktopMode: 'keyboard',
        finePointerPlay: true,
        play: playSatelliteSync,
    },
]

/* ------------------------------------------------------------------ */
/* Evader play (keyboard hold / touch DirectionPad hold). */
/* ------------------------------------------------------------------ */

async function readEvaderPlayerX(page: Page): Promise<number> {
    return (
        (await evaluateState(
            page,
            () =>
                (
                    window as Window & {
                        evaderGame?: {
                            getState: () => {
                                isActive: boolean
                                player: { x: number }
                            }
                        }
                    }
                ).evaderGame?.getState().player.x
        )) ?? 0
    )
}

async function playEvader(page: Page, shell: GameShellPage, mode: PlayMode) {
    const originX = await readEvaderPlayerX(page)
    if (mode === 'touch') {
        // Hold WHILE polling (the released hold cannot accumulate speed).
        await holdButtonTouch(
            page,
            shell.dpad().locator.getByRole('button', { name: 'Right' }),
            async () => {
                await expect
                    .poll(() => readEvaderPlayerX(page), { timeout: 5000 })
                    .toBeGreaterThan(originX)
            }
        )
    } else if (mode === 'keyboard') {
        await page.keyboard.down('d')
        await expect
            .poll(() => readEvaderPlayerX(page), { timeout: 5000 })
            .toBeGreaterThan(originX)
        await page.keyboard.up('d')
    } else {
        throw new Error('Evader has no pointer-mode play')
    }
}

/* ------------------------------------------------------------------ */
/* Desktop 1280×800: fit, keyboard (or click) play, 390px resize. */
/* ------------------------------------------------------------------ */

test.describe('Standard shell rollout — desktop 1280×800 (keyboard play, fit, 390px pointer)', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    for (const route of ROUTES) {
        test(`${route.title}: desktop fit, ${route.desktopMode} play, 390px resize`, async ({
            page,
        }) => {
            // Canvas-heavy flows run ~20-30s locally under parallel workers.
            test.setTimeout(120_000)
            const shell = new GameShellPage(page, {
                path: route.path,
                boardId: route.boardId,
            })
            await shell.goto()
            await expectShellReady(page, shell, route)
            await expectNoLegacyChrome(page, route.hintLast ?? true)
            if (route.inputOnStart) {
                // The run's focus lands in the board's text input (the
                // islands' Start-sheet close listener) — no board-focus
                // gate.
                await shell.start(false)
                await shell.expectNoSheet()
            } else {
                await startRun(page, shell, route)
            }
            // Playing-state chrome gate (after Start, per review): the
            // landmark set excludes the sheet dialog, so it holds whether
            // the run is live or a short run already reached Results.
            await expectNoLegacyChrome(page, route.hintLast ?? true)
            // Input lands IMMEDIATELY after Start: short-lived runs
            // (Asteroid Drift's deterministic intro asteroid, Gravity
            // Flip's authored spike) can end within seconds, and the
            // layout reads below are structural (the shell persists
            // through Results).
            await route.play(page, shell, route.desktopMode)
            await expectPlayingLayout(page, shell, legRoute(route, false))

            await page.setViewportSize({ width: 390, height: 844 })
            await expectPlayingLayout(page, shell, legRoute(route, false))
            if (route.finePointerPlay) {
                await route.play(page, shell, 'pointer')
            }
        })
    }
})

/* ------------------------------------------------------------------ */
/* Phone 390×844 touch: real coarse-pointer play per game. */
/* ------------------------------------------------------------------ */

test.describe('Standard shell rollout — phone 390×844 touch', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    for (const route of ROUTES) {
        test(`${route.title}: phone touch play with fit and zero overflow`, async ({
            page,
        }) => {
            test.setTimeout(120_000)
            const shell = new GameShellPage(page, {
                path: route.path,
                boardId: route.boardId,
            })
            await shell.goto()
            await expectShellReady(page, shell, route)
            await expectNoLegacyChrome(page, route.hintLast ?? true)
            await expect(shell.hint).toBeHidden()
            if (route.inputOnStart) {
                await shell.start(false)
                await shell.expectNoSheet()
            } else {
                await startRun(page, shell, route, true)
            }
            // Playing-state chrome gate (see the desktop describe — the
            // landmark set is sheet-state independent).
            await expectNoLegacyChrome(page, route.hintLast ?? true)
            // Input before the layout reads: see the desktop describe —
            // short-lived runs end within seconds of Start.
            await route.play(page, shell, 'touch')
            await expectPlayingLayout(page, shell, legRoute(route, true))
        })
    }
})

/* ------------------------------------------------------------------ */
/* Modal-blocked input (browser, 390×844): open Help, Records and the
 * reward dialog must own the keyboard — no Ice Slide arrows, no
 * Satellite Sync target locks, no Sudoku `P` resume beneath them. The
 * reward leg fires the card with NO sheet open (where the app PARKS it
 * — a queued reward never blocks live keys, which the leg proves with a
 * landed move) and then presents it over a sheet, proving the displayed
 * card blocks the same key that was landing moments earlier and that
 * dismissal plus closing the sheet hands the keys back. The Help-only
 * equivalents that lived in play-coverage.spec.ts (Satellite Sync) and
 * standard-game-shell.spec.ts (Sudoku) MOVED here and grew the Records
 * + reward legs — one home per behaviour. */
/* ------------------------------------------------------------------ */

/** Realistic reward payload (the shape the score service passes through
 * the bridge — AchievementNotification). */
const REWARD_ACHIEVEMENT = {
    id: 'rollout_reward_probe',
    name: 'Signal in the Deep',
    description: 'Score your first points on a shell route',
    icon: '🧊',
    rarity: 'common',
}

/** The AppNotifications bridge, typed loosely so the spec payload stays
 * a plain literal (standard-game-shell precedent). */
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
    }
}

/** Start through the mandatory Start sheet (retried: the button enables
 * only after the async initializer mount) and wait for the canvas where
 * the game creates it inside start(). Idempotent: a retry after a
 * successful click finds the sheet already closed. */
async function startWhenReady(page: Page, surfaceSelector?: string) {
    const sheet = page.locator('dialog[data-game-sheet]')
    // The mandatory Start sheet must be open before any start attempt:
    // a closed dialog here means the island is still hydrating, not
    // that a run started.
    await expect(sheet).toBeVisible({ timeout: 15_000 })
    await expect(async () => {
        if (!(await sheet.isVisible())) {
            return
        }
        const start = page.locator('#start-btn')
        await expect(start).toBeEnabled({ timeout: 500 })
        await start.click()
        await expect(sheet).not.toBeVisible({ timeout: 500 })
    }).toPass({ timeout: 15_000 })
    if (surfaceSelector) {
        await expect(page.locator(surfaceSelector).first()).toBeVisible({
            timeout: 10_000,
        })
    }
}

test.describe('Standard shell rollout — modal-blocked input (390×844 touch)', () => {
    test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
    })

    test('Ice Slide: arrow moves are blocked behind Help, Records and a reward dialog', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        const shell = new GameShellPage(page, {
            path: '/ice-slide',
            boardId: 'game-board',
        })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await startWhenReady(page, '#game-canvas-container canvas')

        const slideState = () =>
            page.evaluate(() => {
                const state = (
                    window as Window & {
                        iceSlideGame?: {
                            getGame: () => {
                                getState: () => {
                                    player: { row: number; col: number }
                                    moves: number
                                }
                            }
                        }
                    }
                ).iceSlideGame
                    ?.getGame()
                    ?.getState()
                if (!state) {
                    throw new Error('Ice Slide debug handle not ready')
                }
                return { player: state.player, moves: state.moves }
            })

        // Help over the live run: the arrow must not slide beneath it.
        await shell.openHelpFromTools()
        await shell.expectSheet('How to play')
        const before = await slideState()
        await page.keyboard.press('ArrowDown')
        expect(await slideState()).toEqual(before)

        // Records: same block.
        await shell.helpBack()
        await shell.expectNoSheet()
        await shell.openRecordsFromTools()
        await shell.expectSheet('Records')
        await page.keyboard.press('ArrowDown')
        expect(await slideState()).toEqual(before)
        await shell.recordsBack()
        await shell.expectNoSheet()

        // Reward with NO sheet open (run live): mid-run the card PARKS —
        // a modal over live play would own the keys while the run keeps
        // moving — so the queued reward never blocks, and the same arrow
        // still slides (Down clears First Frost; the stage-clear overlay
        // is dismissed so it cannot swallow the later presses).
        const dismissStageClear = async () => {
            const overlay = page.locator('#stage-clear-overlay')
            if (await overlay.isVisible()) {
                await page.locator('#stage-clear-continue-btn').click()
                await expect(overlay).toBeHidden()
            }
        }
        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        // See the Satellite Sync leg: the parked card presents only on
        // sheet-open, so a short bound is safe.
        await expect(reward).not.toBeVisible({ timeout: 2500 })
        await shell.expectNoSheet()
        await page.keyboard.press('ArrowDown')
        const afterPark = await slideState()
        expect(afterPark.moves).toBeGreaterThan(before.moves)
        await dismissStageClear()

        // Opening a sheet presents the PARKED card above it. While the
        // card is displayed the arrow is inert (any open dialog owns the
        // keyboard); dismissing it leaves the sheet — still open — owning
        // the keys, and only closing that sheet hands the arrow back.
        await shell.openRecordsFromTools()
        await shell.expectSheet('Records')
        await expect(reward).toBeVisible({ timeout: 8000 })
        await page.keyboard.press('ArrowDown')
        expect(await slideState()).toEqual(afterPark)
        await shell.dismissAllRewards()
        await expect(reward).not.toBeVisible()
        await page.keyboard.press('ArrowDown')
        expect(await slideState()).toEqual(afterPark)
        await shell.recordsBack()
        await shell.expectNoSheet()

        // Back on the board the same key slides again: press the arrows
        // until the game ACCEPTS one (level 2's solution may need several
        // slides in an unknown direction — pointer-play precedent).
        const accepted = async () => {
            for (const key of [
                'ArrowDown',
                'ArrowRight',
                'ArrowUp',
                'ArrowLeft',
            ]) {
                await page.keyboard.press(key)
                const state = await slideState()
                if (state.moves > afterPark.moves) {
                    await dismissStageClear()
                    return state
                }
            }
            return null
        }
        expect(
            await accepted(),
            'a slide is accepted after the modals close'
        ).not.toBeNull()
    })

    test('Satellite Sync: target locks are blocked behind Help, Records and a reward dialog', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        const shell = new GameShellPage(page, {
            path: '/satellite-sync',
            boardId: 'game-board',
        })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await startWhenReady(page, '#game-canvas-container canvas')

        // The 60s level timer keeps running behind every sheet (the game
        // is nonpausable) and this journey legitimately exceeds it, so
        // skew Date.now BACKWARD — the same control the settlement tests
        // use forward — to keep the run live for the whole leg.
        await page.evaluate(() => {
            const realNow = Date.now
            Date.now = () => realNow() - 180_000
        })

        // Pre-aim satellite 0 at target 0 through the debug handle so the
        // keyboard path always has a live snap candidate.
        const preAim = () =>
            page.evaluate(() => {
                const game = (
                    window as Window & {
                        satelliteSyncGame?: {
                            getGame: () => {
                                update: (dt: number) => void
                                aimAtTarget: (
                                    satId: string,
                                    targetId: string
                                ) => unknown
                            }
                        }
                    }
                ).satelliteSyncGame?.getGame()
                game?.update(0)
                game?.aimAtTarget('sat-0', 'target-0')
            })
        const lockedState = () =>
            page.evaluate(() => {
                const game = (
                    window as Window & {
                        satelliteSyncGame?: {
                            getGame: () => {
                                getState: () => {
                                    targets: { locked: boolean }[]
                                }
                            }
                        }
                    }
                ).satelliteSyncGame?.getGame()
                if (!game) {
                    throw new Error('Satellite Sync debug handle not ready')
                }
                return game.getState().targets[0].locked
            })
        const pressLockKeys = async () => {
            await preAim()
            await page.keyboard.press('q')
            await page.keyboard.press('Enter')
        }

        await preAim()

        // Help over the live run: q/Enter must not select or lock.
        await shell.openHelpFromTools()
        await shell.expectSheet('How to play')
        await pressLockKeys()
        expect(await lockedState()).toBe(false)

        // Records: same block.
        await shell.helpBack()
        await shell.expectNoSheet()
        await shell.openRecordsFromTools()
        await shell.expectSheet('Records')
        await pressLockKeys()
        expect(await lockedState()).toBe(false)
        await shell.recordsBack()
        await shell.expectNoSheet()

        // Reward with NO sheet open (run live): the card PARKS — a modal
        // over live play would own the keys while the run keeps moving —
        // and the same lock keys still land (target 0 locks).
        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        // The parked card can only present when a sheet opens (the park
        // gate), so a short bound is safe here — and required: Satellite
        // Sync's level timer keeps running (nonpausable), so the leg must
        // not burn seconds the run does not have.
        await expect(reward).not.toBeVisible({ timeout: 2500 })
        await shell.expectNoSheet()
        await pressLockKeys()
        await expect.poll(() => lockedState()).toBe(true)

        // Re-aim satellite 0 at target 1 through the handle: beginAim
        // GRABS the satellite (unlocking its previous target — the same
        // pointer path, game.test.ts precedent) so the SAME lock keys
        // have work to do again; aimAtTarget alone never unlocks.
        await page.evaluate(() => {
            const game = (
                window as Window & {
                    satelliteSyncGame?: {
                        getGame: () => {
                            update: (dt: number) => void
                            beginAim: (satId: string) => void
                            aimAtTarget: (
                                satId: string,
                                targetId: string
                            ) => unknown
                        }
                    }
                }
            ).satelliteSyncGame?.getGame()
            game?.update(0)
            game?.beginAim('sat-0')
            game?.aimAtTarget('sat-0', 'target-1')
        })
        await expect.poll(() => lockedState()).toBe(false)

        // Opening a sheet presents the PARKED card above it; the lock
        // keys are inert while it is displayed, and stay inert right
        // after the dismissal because the sheet beneath is still open
        // (a modal card only ever presents over a sheet). Closing the
        // sheet hands the keys back and target 0 locks again.
        await shell.openRecordsFromTools()
        await shell.expectSheet('Records')
        await expect(reward).toBeVisible({ timeout: 8000 })
        await pressLockKeys()
        expect(await lockedState()).toBe(false)
        await shell.dismissAllRewards()
        await expect(reward).not.toBeVisible()
        await pressLockKeys()
        expect(await lockedState()).toBe(false)
        await shell.recordsBack()
        await shell.expectNoSheet()
        await pressLockKeys()
        await expect.poll(() => lockedState()).toBe(true)
    })

    test('Sudoku: P resume and digits are blocked behind Help, Records and a reward dialog', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        const shell = new GameShellPage(page, {
            path: '/sudoku',
            boardId: 'sudoku-container',
        })
        await shell.goto()
        await shell.waitForNotificationBridge()
        await shell.start()
        await shell.expectNoSheet()

        const sudokuState = () =>
            page.evaluate(() => {
                const state = (
                    window as Window & {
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
                    throw new Error('Sudoku debug handle not ready')
                }
                return {
                    isPaused: state.isPaused === true,
                    selectedCell: state.grid.selectedCell ?? null,
                }
            })

        // Arm both leak paths: a selected cell (a stray '1' would place
        // into it) and a live run (sheets auto-pause it; a stray 'p' would
        // resume beneath them).
        const playable = await page.evaluate(() => {
            const state = (
                window as Window & {
                    sudokuGame?: {
                        getState?: () => {
                            grid?: { cells?: { isGiven?: boolean }[][] }
                        }
                    }
                }
            ).sudokuGame?.getState?.()
            const grid = state?.grid?.cells
            if (!grid) {
                throw new Error('Sudoku debug handle not ready')
            }
            for (let row = 0; row < grid.length; row += 1) {
                for (let col = 0; col < grid[row].length; col += 1) {
                    if (!grid[row][col].isGiven) {
                        return { row, col }
                    }
                }
            }
            throw new Error('no playable cell')
        })
        const cell = page.locator(
            `.sudoku-cell[data-row="${playable.row}"][data-col="${playable.col}"]`
        )
        await cell.tap()
        const armed = await sudokuState()
        expect(armed.selectedCell).toEqual(playable)

        // Help auto-pauses: '1' must not place and 'p' must not resume.
        await shell.openHelpFromTools()
        await shell.expectSheet('How to play')
        await page.keyboard.press('1')
        await page.keyboard.press('p')
        const blocked = await sudokuState()
        expect(blocked.isPaused).toBe(true)
        expect(blocked.selectedCell).toEqual(playable)
        await expect(cell).toHaveText('')

        // Records (also auto-pausing): same block.
        await shell.helpBack()
        await shell.expectNoSheet()
        await shell.openRecordsFromTools()
        await shell.expectSheet('Records')
        await page.keyboard.press('1')
        await page.keyboard.press('p')
        const blockedRecords = await sudokuState()
        expect(blockedRecords.isPaused).toBe(true)
        expect(blockedRecords.selectedCell).toEqual(playable)
        await expect(cell).toHaveText('')
        await shell.recordsBack()
        await shell.expectNoSheet()

        // Reward with NO sheet open (run resumed after Records closed,
        // cell still selected): the card PARKS — a modal over live play
        // would own the keys — and '1' still places; Backspace clears the
        // cell again so the blocked legs below have work to do.
        await bridgeWindow(page).showAchievement(REWARD_ACHIEVEMENT)
        const reward = shell.rewardDialog()
        // See the Satellite Sync leg: the parked card presents only on
        // sheet-open, so a short bound is safe.
        await expect(reward).not.toBeVisible({ timeout: 2500 })
        await shell.expectNoSheet()
        await page.keyboard.press('1')
        await expect(cell).toHaveText('1')
        // The placement released the selection (placeNumber clears it) —
        // reselect, then clear via the guarded Backspace path.
        await cell.click()
        await page.keyboard.press('Backspace')
        await expect(cell).toHaveText('')
        // clearSelectedCell releases the selection too — reselect so the
        // blocked legs below press into an armed cell.
        await cell.click()
        await expect(cell).toHaveText('')

        // Opening the Pause sheet (the run auto-pauses) presents the
        // PARKED card above it: a digit cannot place beneath the
        // displayed card. (The Pause sheet itself resumes on 'p' BY
        // DESIGN — its dialog-wide resume handler — so 'p' is not a
        // blocker probe under Pause; the resume proof stays below, after
        // the sheet is closed.) After the dismissal the sheet is still
        // open and still owns the keys; only Resume hands them back.
        await shell.openPause()
        await expect(reward).toBeVisible({ timeout: 8000 })
        await page.keyboard.press('1')
        const blockedReward = await sudokuState()
        expect(blockedReward.isPaused).toBe(true)
        expect(blockedReward.selectedCell).toEqual(playable)
        await expect(cell).toHaveText('')
        await shell.dismissAllRewards()
        await expect(reward).not.toBeVisible()
        await page.keyboard.press('1')
        const blockedAfter = await sudokuState()
        expect(blockedAfter.isPaused).toBe(true)
        expect(blockedAfter.selectedCell).toEqual(playable)
        await expect(cell).toHaveText('')

        // Resume (run live again): the same keys reach the game again.
        await shell.resume()
        await page.keyboard.press('1')
        await expect(cell).toHaveText('1')
        await page.keyboard.press('p')
        await expect.poll(async () => (await sudokuState()).isPaused).toBe(true)
    })
})

/* Pinned 4-word seed for deterministic Expedition crypto (play-coverage
 * precedent): the page builds a 32-hex-char seed from the four words it
 * draws on a fresh Expedition start, so the override returns these exact
 * words for the first draw. */
const EXPEDITION_SEED_A_WORDS = [0x11111111, 0x22222222, 0x33333333, 0x44444444]
const EXPEDITION_SEED_B_WORDS = [0xaaaaaaaa, 0xbbbbbbbb, 0xcccccccc, 0xdddddddd]
const EXPEDITION_SEED_A_HEX = EXPEDITION_SEED_A_WORDS.map(word =>
    word.toString(16).padStart(8, '0')
).join('')

async function installExpeditionCrypto(page: Page): Promise<void> {
    await page.addInitScript(
        (seeds: [number[], number[]]) => {
            const [seedA, seedB] = seeds
            const nativeGetRandomValues = crypto.getRandomValues.bind(crypto)
            let expeditionCalls = 0
            crypto.getRandomValues = <T extends ArrayBufferView<ArrayBuffer>>(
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

test.describe('Standard shell rollout — handle save and settlement (desktop)', () => {
    /** Visible game surface gate (play-coverage precedent): the canvas
     * only exists once the run's async renderer setup finished. */
    async function expectVisibleGameSurface(page: Page, selector: string) {
        const surface = page.locator(selector).first()
        await expect(surface).toBeVisible({ timeout: 10_000 })
        const box = await surface.boundingBox()
        expect(box?.width ?? 0).toBeGreaterThan(100)
        expect(box?.height ?? 0).toBeGreaterThan(100)
    }

    /** Counting scores route: every POST increments the counter and gets
     * a fulfilled 200 — the zero-POST assertions read the counter, not
     * the UI. */
    function countScorePosts(page: Page): { count: () => number } {
        const state = { posts: 0 }
        void page.route('**/api/scores', async route => {
            state.posts += 1
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, newAchievements: [] }),
            })
        })
        return { count: () => state.posts }
    }

    /** One accepted move on Campaign: First Frost clears with Down, so
     * the run carries a positive score. */
    async function scoreCampaignRun(page: Page) {
        await page.keyboard.press('ArrowDown')
        await expect(page.locator('#ice-slide-level')).toHaveText('2', {
            timeout: 5000,
        })
        await expect(page.locator('#ice-slide-score')).not.toHaveText('0')
    }

    test('renders on the shell, starts, runs the timer, and End run returns to Start with zero POSTs', async ({
        page,
    }) => {
        // MOVED from games/play-coverage.spec.ts (Satellite Sync describe):
        // one home for the handle-game settlement policy.
        test.setTimeout(90_000)
        const scores = countScorePosts(page)
        await page.goto('/satellite-sync')
        // Standard shell (HPA-1292): the Start sheet opens over the board.
        // Pre-start the container id stays frozen but is empty — Satellite
        // Sync sets PixiJS up inside start(), not at page load.
        // Idle HUD: score 0, the level-1 budget, level 1, combo ×1.
        await expect(page.locator('#satellite-sync-score')).toHaveText('0')
        await expect(page.locator('#satellite-sync-time')).toHaveText('60s')
        await expect(page.locator('#satellite-sync-level')).toHaveText('1')
        await expect(page.locator('#satellite-sync-combo')).toHaveText('×1')
        await expect(page.locator('#game-canvas-container')).toBeAttached()

        await startWhenReady(page)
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
        expect(scores.count()).toBe(0)
    })

    test('a zero-point timeout shows local Results with no save-status line and zero POSTs', async ({
        page,
    }) => {
        // MOVED from games/play-coverage.spec.ts (Satellite Sync describe).
        test.setTimeout(90_000)
        const scores = countScorePosts(page)
        await page.goto('/satellite-sync')
        await startWhenReady(page)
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
        expect(scores.count()).toBe(0)
    })

    test('an eligible timeout locks exactly one POST and settles Score saved', async ({
        page,
    }) => {
        // MOVED from games/play-coverage.spec.ts (Satellite Sync describe).
        test.setTimeout(90_000)
        const scores = countScorePosts(page)
        await page.goto('/satellite-sync')
        await startWhenReady(page)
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
        await expect.poll(() => scores.count(), { timeout: 10_000 }).toBe(1)
    })

    test('a Daily early stop stays local: zero POSTs, no save-status line, and Play again never strands pending', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        const scores = countScorePosts(page)
        await page.goto('/ice-slide?mode=daily')
        await startWhenReady(page, '#game-canvas-container canvas')

        // A Daily early stop NEVER submits (iceSlideScoreSubmission): the
        // outcome carries no save status, so the sheet renders no
        // save-status line.
        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        await expect(results.locator('.std-save-status')).toHaveCount(0)
        expect(scores.count()).toBe(0)

        // The replay path reopens Start (with the Daily replay offer) —
        // still zero POSTs and no stranded pending settlement anywhere.
        await results.getByRole('button', { name: 'Play again' }).click()
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        await expect(page.locator('#play-again-btn')).toBeVisible()
        await expect(page.locator('.std-save-status')).toHaveCount(0)
        expect(scores.count()).toBe(0)
    })

    test('a zero-score Campaign stop renders local Results with zero POSTs and no save-status line', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        const scores = countScorePosts(page)
        await page.goto('/ice-slide')
        await startWhenReady(page, '#game-canvas-container canvas')

        // Spec decision 5: a zero-score Campaign stop is a LOCAL finish —
        // Results renders (no save-status line) with zero POSTs.
        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        await expect(results.locator('.std-save-status')).toHaveCount(0)
        expect(scores.count()).toBe(0)

        // Play again reopens Start with the Campaign replay offer.
        await results.getByRole('button', { name: 'Play again' }).click()
        const startSheet = page.locator('dialog[data-sheet="start"]')
        await expect(startSheet).toBeVisible()
        await expect(page.locator('#play-again-btn')).toBeVisible()
        await expect(page.locator('.std-save-status')).toHaveCount(0)
        expect(scores.count()).toBe(0)
    })

    test('an eligible Campaign scoring stop posts exactly once and settles Score saved', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        await signInTestUser(page)
        const scores = countScorePosts(page)
        await page.goto('/ice-slide')
        await startWhenReady(page, '#game-canvas-container canvas')
        await scoreCampaignRun(page)

        // Campaign stop while playing submits (the one Ice Slide stop
        // that does): exactly one POST, uniform 'Score saved' line.
        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        await expect(results.locator('.std-save-status')).toHaveText(
            'Score saved'
        )
        await expect.poll(() => scores.count(), { timeout: 10_000 }).toBe(1)
    })

    test('a delayed save released during an active replay refreshes open Records and never replaces the new run', async ({
        page,
    }) => {
        test.setTimeout(120_000)
        await signInTestUser(page)
        // Hold the run's score POST so the save is still pending while
        // the player replays; route.continue() then delivers the REAL
        // response (a pure ordering gate — Mine Grid precedent).
        let releaseSave!: () => void
        const saveGate = new Promise<void>(resolve => {
            releaseSave = resolve
        })
        const posts: Array<{ score: number }> = []
        await page.route('**/api/scores', async route => {
            await saveGate
            posts.push(route.request().postDataJSON() as { score: number })
            await route.continue()
        })
        const shell = new GameShellPage(page, {
            path: '/ice-slide',
            boardId: 'game-board',
        })
        await page.goto('/ice-slide')
        await shell.waitForNotificationBridge()
        await startWhenReady(page, '#game-canvas-container canvas')
        await scoreCampaignRun(page)

        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        // Pending while the POST is held.
        await expect(results.locator('.std-save-status')).toHaveText(
            'Saving score…'
        )

        // Play again WITHOUT waiting for the save to settle — then START
        // the new run and make an observable move, so the stale
        // settlement races an ACTIVE run, not an idle Start sheet.
        await results.getByRole('button', { name: 'Play again' }).click()
        await shell.expectStartSheet()
        await shell.start()
        await shell.expectNoSheet()
        await expectVisibleGameSurface(page, '#game-canvas-container canvas')
        await scoreCampaignRun(page)
        const replayState = {
            score: await page.locator('#ice-slide-score').innerText(),
            level: await page.locator('#ice-slide-level').innerText(),
        }

        // OPEN the Records sheet over the live replay and capture its
        // pre-settlement state: run 1's save is still pending, so the
        // fresh user's Personal best row cannot show it yet.
        await shell.openRecordsFromTools()
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'records')
        const bestBefore = (await shell.recordsBestValue().innerText()).trim()

        // Release: run 1's settlement refreshes the OPEN Records sheet —
        // and must never replace the active run or reopen Results.
        releaseSave()
        // Any reward the real save earned presents above Records.
        await shell.dismissAllRewards()
        await expect(shell.sheet).toHaveAttribute('data-sheet', 'records')
        await expect(page.locator('dialog[data-sheet="results"]')).toHaveCount(
            0
        )
        const savedScore = posts[0]?.score
        expect(savedScore, 'exactly one POST was captured').toBeDefined()
        expect(
            Number.isNaN(Number(bestBefore.replace(/,/g, ''))),
            `pre-settlement best shows no value yet (got: ${bestBefore})`
        ).toBe(true)
        await expect
            .poll(
                async () => (await shell.recordsBestValue().innerText()).trim(),
                { timeout: 15000 }
            )
            .toBe(String(savedScore as number))

        // The replay was not replaced by the stale settlement: same run
        // score/level, still live (End run tool up), no Results reopened
        // and no stranded save-status line anywhere.
        await shell.recordsBack()
        await shell.expectNoSheet()
        await expect(page.locator('#ice-slide-score')).toHaveText(
            replayState.score
        )
        await expect(page.locator('#ice-slide-level')).toHaveText(
            replayState.level
        )
        await expect(
            page.getByRole('button', { name: 'End run' })
        ).toBeVisible()
        await expect(page.locator('dialog[data-sheet="results"]')).toHaveCount(
            0
        )
        await expect(page.locator('.std-save-status')).toHaveCount(0)

        // Server truth: the best score route persisted run 1.
        const best = await page.evaluate(async () => {
            const response = await fetch('/api/scores/best?gameId=ice_slide')
            return (await response.json()) as { bestScore: number | null }
        })
        expect(best.bestScore).toBe(savedScore)
    })

    test('a guest eligible run keeps Results visible with the sign-in prompt while the 401 POST fires', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        // R23: the guest POST happens (401) — assert the prompt and the
        // Results visibility, never a zero-POST claim.
        const postStatuses: number[] = []
        page.on('response', response => {
            if (
                new URL(response.url()).pathname === '/api/scores' &&
                response.request().method() === 'POST'
            ) {
                postStatuses.push(response.status())
            }
        })
        await page.goto('/ice-slide')
        await startWhenReady(page, '#game-canvas-container canvas')
        await scoreCampaignRun(page)

        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        await expect
            .poll(() => postStatuses.length, { timeout: 10_000 })
            .toBeGreaterThanOrEqual(1)
        expect(postStatuses).toContain(401)
        await expect(results.locator('.std-save-status')).toHaveText(
            'Sign in to save your scores'
        )
        // The result stays visible — the failure is inline, never a
        // second overlay (R23).
        await expect(
            results.getByRole('heading', { name: 'RUN ENDED' })
        ).toBeVisible()
    })

    test('immediate Expedition End shows a local summary, sends no score, and labels Play Again as Retry Seed', async ({
        page,
    }) => {
        // MOVED from games/play-coverage.spec.ts (Ice Slide describe):
        // Expedition settlement lives with the other handle-game
        // stop/finish policies.
        test.setTimeout(90_000)
        const scores = countScorePosts(page)
        await installExpeditionCrypto(page)
        await page.goto('/ice-slide?mode=expedition')
        await startWhenReady(page, '#game-canvas-container canvas')

        await page.getByRole('button', { name: 'End run' }).click()
        const results = page.locator('dialog[data-sheet="results"]')
        await expect(results).toBeVisible()
        // R21: the run summary is Results-sheet content, not in-board
        // markup hidden behind the mandatory modal. A zero-point local
        // finish renders NO save-status line (nothing is eligible to
        // submit) and sends no POST — the Expedition stop lands on the
        // LOCAL Results sheet (so does a zero-score Campaign stop, spec
        // decision 5).
        const summary = results.locator('#expedition-summary')
        await expect(summary).toBeVisible()
        await expect(results.locator('.std-save-status')).toHaveCount(0)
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
        expect(scores.count()).toBe(0)
    })
})

/* ------------------------------------------------------------------ */
/* C2: Ice Slide Expedition board fit — the LARGEST Expedition board    */
/* (9×9 template, 48px cells = 432px natural canvas) must fit the       */
/* stage alongside the mode panels, Reset control and hint at both      */
/* gate viewports. The board is seeded directly (worst case, not a      */
/* lucky seed); the first move goes through the real keyboard path so   */
/* the initializer rebuilds the renderer at the new size.               */
/* ------------------------------------------------------------------ */

test.describe('Standard shell rollout — mid-run sheet focus (O5)', () => {
    test('Quick Math: keystrokes land in the answer input immediately after closing Help mid-run', async ({
        page,
    }) => {
        test.setTimeout(90_000)
        await page.goto('/quick-math')
        await startWhenReady(page)

        // Open Help MID-RUN (the run pauses behind it), then close it:
        // typing must reach the answer input at once — the shared focus
        // helper refocuses it after ANY confirmed close while the run is
        // live, before the shell's board focus could swallow keys.
        await page.getByRole('button', { name: 'How to play' }).click()
        const sheet = page.locator('dialog[data-game-sheet][data-sheet="help"]')
        await expect(sheet).toBeVisible()
        await sheet.getByRole('button', { name: 'Got it' }).click()
        await expect(page.locator('dialog[data-game-sheet]')).not.toBeVisible()

        const answer = await readQuickMathProblem(page)
        const before = Number(
            await page.locator('#quick-math-score').innerText()
        )
        await page.keyboard.type(String(answer))
        await page.keyboard.press('Enter')
        await expect(page.locator('#quick-math-score')).toHaveText(
            String(before + 20)
        )
    })
})

test.describe('Standard shell rollout — Ice Slide Expedition board fit (C2)', () => {
    interface IceSlideMeasureState {
        status: string
        levelIndex: number
        grid: string[][]
        player: { row: number; col: number }
        pendingRouteChoiceAfterStage: number | null
    }

    type WindowWithIceSlide = Window & {
        iceSlideGame?: {
            getGame: () => {
                getState: () => IceSlideMeasureState
                move: (d: 'N' | 'E' | 'S' | 'W') => void
                start: (run: unknown) => void
            } | null
        }
    }

    /** BFS over (position, grid) — mirrors packages/games slide(). */
    async function solveCurrentStage(page: Page): Promise<string[]> {
        return page.evaluate(() => {
            const g = (window as WindowWithIceSlide).iceSlideGame?.getGame()
            if (!g) {
                throw new Error('debug handle missing')
            }
            const st = g.getState()
            const DIRS: Record<string, [number, number]> = {
                N: [-1, 0],
                E: [0, 1],
                S: [1, 0],
                W: [0, -1],
            }
            const order = ['N', 'E', 'S', 'W'] as const
            const block = (c: string | undefined) =>
                c === undefined || c === 'wall' || c === 'rock'
            const gridKey = (grid: string[][]) => grid.flat().join('')
            interface Node {
                key: string
                pos: { row: number; col: number }
                grid: string[][]
            }
            const startKey =
                st.player.row + ',' + st.player.col + '|' + gridKey(st.grid)
            const start: Node = {
                key: startKey,
                pos: { ...st.player },
                grid: st.grid.map(r => [...r]),
            }
            const seen = new Set([startKey])
            const parent = new Map<string, { node: Node; dir: string }>()
            let frontier: Node[] = [start]
            let goal: Node | null = null
            while (frontier.length && !goal) {
                const next: Node[] = []
                for (const node of frontier) {
                    for (const d of order) {
                        const [dr, dc] = DIRS[d]
                        const grid = node.grid.map(r => [...r])
                        let { row, col } = node.pos
                        const nr = row + dr
                        const nc = col + dc
                        if (
                            nr < 0 ||
                            nr >= grid.length ||
                            nc < 0 ||
                            nc >= grid[0].length ||
                            block(grid[nr][nc])
                        ) {
                            continue
                        }
                        let hazard = false
                        while (true) {
                            const cr = row + dr
                            const cc = col + dc
                            if (
                                cr < 0 ||
                                cr >= grid.length ||
                                cc < 0 ||
                                cc >= grid[0].length
                            ) {
                                break
                            }
                            const nxt = grid[cr][cc]
                            if (block(nxt)) {
                                break
                            }
                            if (grid[row][col] === 'fragile') {
                                grid[row][col] = 'collapsed'
                            }
                            row = cr
                            col = cc
                            if (nxt === 'snow') {
                                break
                            }
                            if (nxt === 'hazard' || nxt === 'collapsed') {
                                hazard = true
                                break
                            }
                            if (nxt === 'goal') {
                                break
                            }
                        }
                        if (hazard) {
                            continue
                        }
                        if (grid[row][col] !== 'goal') {
                            const key = row + ',' + col + '|' + gridKey(grid)
                            if (seen.has(key)) {
                                continue
                            }
                            seen.add(key)
                            const child: Node = {
                                key,
                                pos: { row, col },
                                grid,
                            }
                            parent.set(key, { node, dir: d })
                            next.push(child)
                            continue
                        }
                        const finalKey =
                            'GOAL|' + row + ',' + col + '|' + gridKey(grid)
                        const finalNode: Node = {
                            key: finalKey,
                            pos: { row, col },
                            grid,
                        }
                        parent.set(finalKey, { node, dir: d })
                        goal = finalNode
                        break
                    }
                    if (goal) {
                        break
                    }
                }
                frontier = next
            }
            if (!goal) {
                throw new Error('no solution')
            }
            const moves: string[] = []
            let cur = goal
            while (cur.key !== startKey) {
                const edge = parent.get(cur.key)
                if (!edge) {
                    throw new Error('parent chain broken')
                }
                moves.unshift(edge.dir)
                cur = edge.node
            }
            return moves
        })
    }

    /** Replace the run with a crafted 6-stage Expedition of the largest
     * boards: a valid run definition (is2 stage signatures) at 9×9. */
    async function seedLargestExpeditionBoard(page: Page): Promise<void> {
        await page.evaluate(() => {
            const hash32 = (value: string): string => {
                let hash = 0x811c9dc5
                for (let i = 0; i < value.length; i++) {
                    hash ^= value.charCodeAt(i)
                    hash = Math.imul(hash, 0x01000193)
                }
                return (hash >>> 0).toString(16).padStart(8, '0')
            }
            const serializeRows = (rows: string[]): string =>
                `${rows.length}x${rows[0].length}\u001f${rows.join('\u001e')}`
            const signature = (def: {
                rows: string[]
                parMoves: number
                difficulty: string
            }): string => {
                const payload = [
                    'ice-slide-stage:v2',
                    `rows=${serializeRows(def.rows)}`,
                    `parMoves=${def.parMoves}`,
                    'transform=identity',
                    'mutationIds=[]',
                    `difficulty=${def.difficulty}`,
                    'objectiveIds=',
                    'scoreMultiplierBps=10000',
                ].join('\u001d')
                return `is2-${hash32(payload)}`
            }
            const rows = [
                '#########',
                '#S...#..#',
                '#.......#',
                '#.......#',
                '#...G...#',
                '#.......#',
                '#.......#',
                '#.......#',
                '#########',
            ]
            const stage = (i: number) => {
                const def = { rows, parMoves: 6, difficulty: 'hard' }
                return {
                    id: 'measure:' + i,
                    name: 'Measure ' + i,
                    templateId: 'measure:' + i,
                    difficulty: def.difficulty,
                    rows: [...rows],
                    parMoves: def.parMoves,
                    transform: 'identity',
                    mutationIds: [],
                    objectiveIds: [],
                    scoreMultiplierBps: 10000,
                    signature: signature(def),
                }
            }
            const seed = 'measure-seed'
            const run = {
                schemaVersion: 1,
                generatorVersion: 1,
                rulesetVersion: 1,
                mode: 'expedition',
                runKey: 'ice-slide:expedition:' + hash32(seed) + ':g1:r1',
                seed,
                stages: [1, 2, 3, 4, 5, 6].map(stage),
            }
            const game = (window as WindowWithIceSlide).iceSlideGame?.getGame()
            if (!game) {
                throw new Error('debug handle missing')
            }
            game.start(run)
        })
    }

    async function reachLiveSixthStage(page: Page): Promise<void> {
        await startWhenReady(page, '#game-canvas-container canvas')
        await seedLargestExpeditionBoard(page)
        await page.waitForTimeout(200)

        const KEY: Record<string, string> = {
            N: 'ArrowUp',
            E: 'ArrowRight',
            S: 'ArrowDown',
            W: 'ArrowLeft',
        }
        // Solve stages 1–5 — C2 measures the LIVE sixth stage: the run
        // chrome (Expedition panel, Undo, live-only Reset) exists only
        // mid-run (winning opens Results and removes Reset).
        for (let solved = 0; solved < 5; solved++) {
            const moves = await solveCurrentStage(page)
            let index = 0
            for (const d of moves) {
                if (index === 0) {
                    // First move through the REAL keyboard path: the
                    // initializer's afterMove rebuilds the 9×9 renderer.
                    await page.keyboard.press(KEY[d])
                } else {
                    await page.evaluate(dir => {
                        ;(window as WindowWithIceSlide).iceSlideGame
                            ?.getGame()
                            ?.move(dir as 'N' | 'E' | 'S' | 'W')
                    }, d)
                }
                index++
                await page.waitForTimeout(20)
            }
            await page.waitForTimeout(120)
            const state = await page.evaluate(() => {
                const g = (window as WindowWithIceSlide).iceSlideGame?.getGame()
                const s = g?.getState()
                return s
                    ? {
                          status: s.status,
                          level: s.levelIndex,
                          route: s.pendingRouteChoiceAfterStage,
                      }
                    : null
            })
            if (!state) {
                throw new Error('game gone')
            }
            if (state.status === 'won') {
                throw new Error('run won before the live sixth stage')
            }
            const overlay = page.locator('#stage-clear-overlay')
            if (await overlay.isVisible()) {
                await page.locator('#stage-clear-continue-btn').click()
                await expect(overlay).toBeHidden()
            }
            const routeOverlay = page.locator(
                '#expedition-route-choice-overlay'
            )
            if (await routeOverlay.isVisible()) {
                await page.locator('#expedition-safe-btn').click()
                await expect(routeOverlay).toBeHidden()
            }
            await page.waitForTimeout(120)
        }
        // The sixth stage is LIVE: playing on the largest 9×9 board.
        await expect
            .poll(
                async () =>
                    await page.evaluate(() => {
                        const g = (
                            window as WindowWithIceSlide
                        ).iceSlideGame?.getGame()
                        const s = g?.getState()
                        return s
                            ? { status: s.status, level: s.levelIndex }
                            : null
                    }),
                { timeout: 10000 }
            )
            .toEqual({ status: 'playing', level: 5 })
    }

    /** The LIVE-run board-fit contract (C2): square canvas, and the whole
     * live-run chrome — canvas, Expedition panel, Undo, the live-only
     * Reset — inside the host box AND the viewport on ALL FOUR sides, no
     * page overflow; the hint row inside the viewport on all four sides and
     * BELOW the board (desktop), hidden by CSS (phone, not measured). */
    async function expectLiveStageFits(
        page: Page,
        expectHint: boolean
    ): Promise<void> {
        const geo = await page.evaluate(() => {
            const host = document.querySelector('.std-board-host')
            const canvas = document.querySelector(
                '#game-canvas-container canvas'
            )
            const meta = document.getElementById('expedition-meta')
            const undo = document.getElementById('expedition-undo-btn')
            const reset = document.getElementById('reset-btn')
            const hint = document.querySelector('.std-hint')
            const rect = (el: Element | null) =>
                el ? el.getBoundingClientRect() : null
            return {
                host: rect(host),
                canvas: rect(canvas),
                meta: rect(meta),
                undo: rect(undo),
                reset: rect(reset),
                hint: rect(hint),
                hintDisplay: hint ? getComputedStyle(hint).display : 'none',
                innerWidth: window.innerWidth,
                innerHeight: window.innerHeight,
                overflow:
                    document.documentElement.scrollHeight - window.innerHeight,
            }
        })
        const { host, canvas, meta, undo, reset } = geo
        if (!host || !canvas || !meta || !undo || !reset) {
            throw new Error('live-run geometry elements missing')
        }
        // The 9×9 template is rendered and scales down to share the host
        // with the LIVE mode panels (measured ~284px at 1280×800 vs 332px
        // after the win — the containment contract governs, not a size
        // floor).
        expect(canvas.width).toBeGreaterThan(200)
        // Ratio preserved: the height cap shrinks both axes.
        expect(Math.abs(canvas.width - canvas.height)).toBeLessThan(4)
        // Every live-run control inside the host box and the viewport.
        const controls = [
            ['canvas', canvas],
            ['expedition panel', meta],
            ['undo', undo],
            ['reset', reset],
        ] as const
        for (const [name, box] of controls) {
            // Host containment: all four sides.
            expect(box.bottom, name).toBeLessThanOrEqual(host.bottom + 1)
            expect(box.right, name).toBeLessThanOrEqual(host.right + 1)
            expect(box.top, name).toBeGreaterThanOrEqual(host.top - 1)
            expect(box.left, name).toBeGreaterThanOrEqual(host.left - 1)
            // Viewport containment: all four sides.
            expect(box.bottom, name).toBeLessThanOrEqual(geo.innerHeight + 1)
            expect(box.right, name).toBeLessThanOrEqual(geo.innerWidth + 1)
            expect(box.top, name).toBeGreaterThanOrEqual(-1)
            expect(box.left, name).toBeGreaterThanOrEqual(-1)
        }
        // No page overflow at all.
        expect(geo.overflow).toBeLessThanOrEqual(0)
        if (expectHint) {
            if (!geo.hint) {
                throw new Error('hint row missing')
            }
            // Desktop: the hint row sits inside the viewport (all four
            // sides) and BELOW the board (the shell column's next row).
            expect(geo.hint.bottom).toBeLessThanOrEqual(geo.innerHeight + 1)
            expect(geo.hint.right).toBeLessThanOrEqual(geo.innerWidth + 1)
            expect(geo.hint.top).toBeGreaterThanOrEqual(-1)
            expect(geo.hint.left).toBeGreaterThanOrEqual(-1)
            expect(geo.hint.top, 'hint below the board').toBeGreaterThanOrEqual(
                canvas.bottom - 1
            )
        } else {
            // Phone: the hint is hidden by CSS (standard-shell.css
            // `.std-hint` in the ≤640px block) — assert hidden, not measured.
            expect(geo.hintDisplay, 'hint hidden on phone').toBe('none')
        }
    }

    test('live sixth stage fits: board + Expedition panel + Undo + Reset at 1280×800 (C2)', async ({
        page,
    }) => {
        test.setTimeout(150_000)
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto('/ice-slide')
        await reachLiveSixthStage(page)
        await expectLiveStageFits(page, true)
    })

    test('live sixth stage fits: board + Expedition panel + Undo + Reset at 390×844 (C2)', async ({
        page,
    }) => {
        test.setTimeout(150_000)
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto('/ice-slide')
        await reachLiveSixthStage(page)
        await expectLiveStageFits(page, false)
    })

    /** The short-viewport contract (C2): when the 240px usable-board floor
     * plus the live panels beats the viewport cap, the PAGE scrolls — the
     * Expedition panel never covers the board and nothing clips behind the
     * host's overflow:hidden. */
    async function expectLiveStageScrollsUnclipped(page: Page): Promise<void> {
        const geo = await page.evaluate(() => {
            const host = document.querySelector('.std-board-host')
            const canvas = document.querySelector(
                '#game-canvas-container canvas'
            )
            const meta = document.getElementById('expedition-meta')
            const undo = document.getElementById('expedition-undo-btn')
            const reset = document.getElementById('reset-btn')
            const hud = document.querySelector('.std-hud')
            const rect = (el: Element | null) =>
                el ? el.getBoundingClientRect() : null
            return {
                host: rect(host),
                canvas: rect(canvas),
                meta: rect(meta),
                undo: rect(undo),
                reset: rect(reset),
                hud: rect(hud),
                innerWidth: window.innerWidth,
                overflow:
                    document.documentElement.scrollHeight - window.innerHeight,
                horizontalOverflow:
                    document.documentElement.scrollWidth - window.innerWidth,
            }
        })
        const { host, canvas, meta, undo, reset, hud } = geo
        if (!host || !canvas || !meta || !undo || !reset || !hud) {
            throw new Error('live-run geometry elements missing')
        }
        // The host never floats back over the HUD/timer bar.
        expect(host.top).toBeGreaterThanOrEqual(hud.bottom - 1)
        // The usable-board floor holds: no compression below 240px.
        expect(canvas.height).toBeGreaterThanOrEqual(239)
        expect(Math.abs(canvas.width - canvas.height)).toBeLessThan(4)
        // The review defect: the info panel must start BELOW the board,
        // never cover it.
        expect(meta.top).toBeGreaterThanOrEqual(canvas.bottom - 1)
        // Every live-run control inside the host box (clip check) — the
        // viewport is NOT required to contain them: the page scrolls.
        const controls = [
            ['canvas', canvas],
            ['expedition panel', meta],
            ['undo', undo],
            ['reset', reset],
        ] as const
        for (const [name, box] of controls) {
            expect(box.bottom, name).toBeLessThanOrEqual(host.bottom + 1)
            expect(box.right, name).toBeLessThanOrEqual(host.right + 1)
            expect(box.top, name).toBeGreaterThanOrEqual(host.top - 1)
            expect(box.left, name).toBeGreaterThanOrEqual(host.left - 1)
        }
        // The page scrolls vertically, never horizontally.
        expect(geo.overflow).toBeGreaterThan(0)
        expect(geo.horizontalOverflow).toBeLessThanOrEqual(0)
    }

    test('live sixth stage scrolls instead of overlapping on short viewports (C2)', async ({
        page,
    }) => {
        test.setTimeout(200_000)
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto('/ice-slide')
        await reachLiveSixthStage(page)
        // The reported overlap viewports: iPhone SE-class, the 390×664
        // variant and the short desktop window. Resizing one live run
        // exercises the measurement observers on the responsive path.
        for (const viewport of [
            { width: 375, height: 667 },
            { width: 390, height: 664 },
            { width: 1366, height: 650 },
        ]) {
            await page.setViewportSize(viewport)
            // The ResizeObserver-driven remeasure settles asynchronously.
            await expect
                .poll(
                    async () =>
                        await page.evaluate(
                            () =>
                                document.documentElement.scrollHeight -
                                window.innerHeight
                        ),
                    { timeout: 5000 }
                )
                .toBeGreaterThan(0)
            await expectLiveStageScrollsUnclipped(page)
        }
    })
})

test.describe('Standard shell rollout — Potion Sorter board fit (N1)', () => {
    // N1: the Ice Slide height cap must stay scoped to Ice Slide — the
    // generic auto-fit contract must not clip Potion Sorter Hard's wrapped
    // tube rows (2×184px + gap ≈ 376px of board content against the
    // remaining-height cap of a short viewport, host overflow:hidden).
    const selectHard = async (page: Page) => {
        const startSheet = page.locator(
            'dialog[data-game-sheet][data-sheet="start"]'
        )
        await expect(async () => {
            await startSheet.getByText('Hard', { exact: true }).click()
            await expect(page.getByRole('radio', { name: 'Hard' })).toBeChecked(
                { timeout: 500 }
            )
        }).toPass({ timeout: 10000 })
    }

    async function expectHardBoardUnclipped(page: Page): Promise<void> {
        const geo = await page.evaluate(() => {
            const host = document.querySelector('.std-board-host')
            const tubes = Array.from(
                document.querySelectorAll(
                    '#potion-sorter-board [data-tube-index]:not([hidden])'
                )
            )
            const rect = (el: Element | null) =>
                el ? el.getBoundingClientRect() : null
            return {
                host: rect(host),
                hud: rect(document.querySelector('.std-hud')),
                tubeTops: tubes.map(t => rect(t)?.top ?? -1),
                tubeBottoms: tubes.map(t => rect(t)?.bottom ?? -1),
                horizontalOverflow:
                    document.documentElement.scrollWidth - window.innerWidth,
            }
        })
        if (!geo.host) {
            throw new Error('board host missing')
        }
        if (!geo.hud) {
            throw new Error('HUD missing')
        }
        // A centered fixed-height stage must not let a taller auto-fit
        // board overflow upward over the HUD/timer bar; the stage grows
        // and the page scrolls instead.
        expect(geo.host.top).toBeGreaterThanOrEqual(geo.hud.bottom - 1)
        // The full Hard idle board (9 wrapped tubes) rendered.
        expect(geo.tubeBottoms.length).toBe(9)
        // No clipping (N1): every tube inside the host box — the host is
        // the overflow:hidden element, so containment here is the clip
        // check. The generic auto-fit contract keeps height-follows-
        // content: on a short viewport the PAGE scrolls vertically around
        // the usable board (S4 fallback philosophy — never clip, never
        // scroll horizontally), so a viewport/vertical-overflow gate would
        // re-encode the capped behavior N1 removes.
        for (const [index, bottom] of geo.tubeBottoms.entries()) {
            expect(bottom, `tube ${index} bottom`).toBeLessThanOrEqual(
                geo.host.bottom + 1
            )
            expect(
                geo.tubeTops[index],
                `tube ${index} top`
            ).toBeGreaterThanOrEqual(geo.host.top - 1)
        }
        // Never horizontally (the plan's overflow gate).
        expect(geo.horizontalOverflow).toBeLessThanOrEqual(0)
    }

    test('Hard idle board fits the host at 390×844 (N1)', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto('/potion-sorter')
        await selectHard(page)
        await expect(
            page.locator('#potion-sorter-board [data-tube-index]:not([hidden])')
        ).toHaveCount(9)
        await expectHardBoardUnclipped(page)
    })

    test('Hard idle board fits the host on a short 1280×600 viewport (N1)', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 1280, height: 600 })
        await page.goto('/potion-sorter')
        await selectHard(page)
        await expect(
            page.locator('#potion-sorter-board [data-tube-index]:not([hidden])')
        ).toHaveCount(9)
        await expectHardBoardUnclipped(page)
    })
})

test.describe('Standard shell rollout — Word Scramble long-word fit (HPA-1292 review)', () => {
    /** The longest word in the bank (13 letters) rendered as a live
     * challenge: the word must stay inside the board host horizontally —
     * window-width vw sizing clipped it behind the host's overflow:hidden
     * on short wide viewports. */
    async function expectLongWordUnclipped(page: Page): Promise<void> {
        const geo = await page.evaluate(() => {
            const host = document.querySelector('.std-board-host')
            const word = document.getElementById('scrambled-word')
            const rect = (el: Element | null) =>
                el ? el.getBoundingClientRect() : null
            return {
                host: rect(host),
                word: rect(word),
                wordScroll: word ? word.scrollWidth : 0,
                wordClient: word ? word.clientWidth : 0,
                horizontalOverflow:
                    document.documentElement.scrollWidth - window.innerWidth,
            }
        })
        if (!geo.host || !geo.word) {
            throw new Error('word scramble geometry missing')
        }
        // No letter pixels lost outside the host's clip box; the word
        // itself has no internal overflow either (it fits or wraps).
        expect(geo.word.left).toBeGreaterThanOrEqual(geo.host.left - 1)
        expect(geo.word.right).toBeLessThanOrEqual(geo.host.right + 1)
        expect(geo.wordScroll).toBeLessThanOrEqual(geo.wordClient + 1)
        expect(geo.horizontalOverflow).toBeLessThanOrEqual(0)
    }

    test('the longest word never clips inside the board host', async ({
        page,
    }) => {
        for (const viewport of [
            { width: 1280, height: 600 },
            { width: 390, height: 844 },
        ]) {
            await page.setViewportSize(viewport)
            await page.goto('/word-scramble')
            // The worst case the initializer can write: the bank's longest
            // word (13 letters), uppercased like a live challenge.
            await page.evaluate(() => {
                const word = document.getElementById('scrambled-word')
                if (!word) {
                    throw new Error('scrambled word missing')
                }
                word.textContent = 'EXTRAORDINARY'
            })
            await expectLongWordUnclipped(page)
        }
    })
})
