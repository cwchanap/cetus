import { expect, type Locator, type Page } from '@playwright/test'

/** Which game's shell instance the page object drives. */
export interface GameShellTarget {
    /** Game route, e.g. '/snake'. */
    path: string
    /** Board host id (default 'game-board'). */
    boardId?: string
    /** window.<name>Game debug handle used for read-only save polling
     * (e.g. 'snakeGame', 'mineGridGame'); waitForSaveSettled needs it. */
    debugHandle?: string
}

/** Kicker + title rendered by the shell's title row. */
export interface ShellChrome {
    kicker: string
    title: string
}

/** Computed font families of the shell's three font roles. */
export interface ComputedFonts {
    body: string
    title: string
    hudValue: string
}

export type PadDirection = 'up' | 'down' | 'left' | 'right'

export interface Box {
    x: number
    y: number
    width: number
    height: number
}

/** Assert a bounding box exists so specs can do typed geometry math. */
export function requireBox(box: Box | null, what: string): asserts box is Box {
    expect(box, what).not.toBeNull()
}

function requireViewport(
    viewport: { width: number; height: number } | null
): asserts viewport is { width: number; height: number } {
    expect(viewport, 'test viewport is configured').not.toBeNull()
}

const PAD_BUTTON_NAMES: Record<PadDirection, string> = {
    up: 'Up',
    down: 'Down',
    left: 'Left',
    right: 'Right',
}

/**
 * Shared page object for games on the standard shell (HPA-1293): 56px
 * GameBar, title row (kicker + title), HUD + timer, board host (square by
 * default), hint/dock and ONE persistent sheet dialog (Start / Pause / Results …).
 * Actions cover the sheets' shared buttons; game-specific input and state
 * reads stay in the specs. Sheet truth is the native dialog's `open`
 * property — the closed dialog stays mounted.
 */
export class GameShellPage {
    readonly page: Page
    readonly path: string
    readonly boardId: string
    readonly debugHandle: string | undefined
    readonly bar: Locator
    readonly kicker: Locator
    readonly title: Locator
    readonly hud: Locator
    readonly timerBar: Locator
    readonly boardHost: Locator
    readonly hint: Locator
    readonly dock: Locator
    readonly tools: Locator
    readonly sheet: Locator
    readonly startButton: Locator

    constructor(page: Page, target: GameShellTarget) {
        this.page = page
        this.path = target.path
        this.boardId = target.boardId ?? 'game-board'
        this.debugHandle = target.debugHandle
        // The GameBar is the page's one banner (the dev toolbar injects
        // its own generic <header> elements — never match by tag alone).
        this.bar = page.getByRole('banner')
        // Scope to the title row: sheets render their own .std-kicker.
        this.kicker = page.locator('.std-trow .std-kicker')
        // The shell title (the GameBar wordmark is an h1 too — scope by
        // the shell's own class, never by heading level alone).
        this.title = page.locator('h1.std-title')
        this.hud = page.locator('.std-hud')
        this.timerBar = page.getByRole('progressbar', { name: 'Timer' })
        this.boardHost = page.locator(`#${this.boardId}`)
        this.hint = page.locator('.std-hint')
        this.dock = page.locator('.std-dock')
        this.tools = page.locator('.std-tools')
        this.sheet = page.locator('dialog[data-game-sheet]')
        this.startButton = this.sheet.getByRole('button', {
            name: 'Start',
            exact: true,
        })
    }

    async goto() {
        await this.page.goto(this.path)
    }

    async expectShell({ kicker, title }: ShellChrome) {
        await expect(this.kicker).toHaveText(kicker)
        await expect(this.title).toHaveText(title)
    }

    async expectNoHorizontalOverflow() {
        const overflow = await this.page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
        }))
        expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth)
    }

    /**
     * Geometry gate: the bar is exactly `barHeight` tall; the board matches
     * its expected aspect (square by default), is fully inside the viewport,
     * and clears the HUD above and the dock below. Games without a dock
     * (Circuit Hacker is purely click-driven) — and Snake on fine pointers,
     * whose touch-only dock wrapper is display:none — pass
     * `requireDock: false`; the dock-related boxes and constraints are then
     * skipped instead of failing on a null box.
     * V2/V7: the hint (desktop) and dock are column rows directly under
     * the board — each ~14px below the previous box (never the old
     * stage-bottom pinning), which also keeps the dock inside the
     * viewport and the board clear of overlap.
     */
    async expectGeometry({
        barHeight,
        requireDock = true,
        boardAspect,
        hintLast = false,
    }: {
        barHeight: number
        requireDock?: boolean
        /** Natural width / height; DEFAULT 1 keeps the strict square gate
         * for callers that omit it (pilot/field-plate routes). Only an
         * EXPLICIT `null` opts out (boardFit="auto" DOM boards whose host
         * height follows content). */
        boardAspect?: number | null
        /** Routes whose dock sits attached under the board and hint last. */
        hintLast?: boolean
    }) {
        const viewport = this.page.viewportSize()
        requireViewport(viewport)
        const bar = await this.bar.boundingBox()
        const hud = await this.hud.boundingBox()
        const board = await this.boardHost.boundingBox()
        const hint =
            (await this.hint.count()) > 0 ? await this.hint.boundingBox() : null
        const dock = requireDock ? await this.dock.boundingBox() : null
        requireBox(bar, 'GameBar is rendered')
        requireBox(hud, 'HUD is rendered')
        requireBox(board, 'board host is rendered')
        if (requireDock) {
            requireBox(dock, 'dock is rendered')
        }
        expect(bar.height, 'GameBar height').toBe(barHeight)
        // Omitted → default square gate (previous behaviour); explicit
        // null → the only opt-out (boardFit="auto" DOM boards).
        const boardAspectGate = boardAspect === undefined ? 1 : boardAspect
        if (boardAspectGate !== null) {
            if (boardAspectGate === 1) {
                expect(
                    Math.abs(board.width - board.height),
                    'board is square'
                ).toBeLessThanOrEqual(1)
            } else {
                expect(
                    board.width / board.height,
                    'board aspect ratio'
                ).toBeCloseTo(boardAspectGate, 2)
            }
        }
        expect(board.x).toBeGreaterThanOrEqual(0)
        expect(board.y).toBeGreaterThanOrEqual(bar.height)
        expect(board.x + board.width).toBeLessThanOrEqual(viewport.width)
        expect(board.y + board.height).toBeLessThanOrEqual(viewport.height)
        expect(board.y).toBeGreaterThanOrEqual(hud.y + hud.height)
        const expectHug = (box: Box, previous: Box, what: string): void => {
            expect(
                box.y - (previous.y + previous.height),
                `${what} sits ~14px under the previous row`
            ).toBeGreaterThanOrEqual(12)
            expect(
                box.y - (previous.y + previous.height),
                `${what} hugs the previous row (no stage-bottom pinning)`
            ).toBeLessThanOrEqual(18)
        }
        // Column rows hug the board: hint and dock sit ~14px (12–18px
        // measured) below the previous box — V2/V7's centered column.
        // Pilot routes render hint then dock; hintLast routes (the
        // controller-owned boards) keep the dock attached under the board
        // and order the desktop hint last.
        if (hintLast) {
            let previous = board
            if (dock) {
                expectHug(dock, previous, 'dock')
                previous = dock
            }
            if (hint) {
                expectHug(hint, previous, 'hint')
            }
        } else if (hint) {
            expectHug(hint, board, 'hint')
            if (dock) {
                expectHug(dock, hint, 'dock')
            }
        } else if (dock) {
            expectHug(dock, board, 'dock')
        }
        // `dock` is non-null exactly when requireDock held (asserted above);
        // a dock-less shell (Circuit Hacker) skips the constraint.
        if (dock) {
            expect(board.y + board.height).toBeLessThanOrEqual(dock.y)
        }
    }

    /** HUD labels in order (also asserts the exact HUD stat count). */
    async expectHudLabels(labels: string[]) {
        await expect(this.hud.locator('.std-stat-label')).toHaveText(labels)
    }

    /** Standard shell pages render no D-pad or touch-only dock controls. */
    async expectNoTouchControls() {
        await expect(
            this.page.getByRole('group', { name: 'Direction pad' })
        ).toHaveCount(0)
        await expect(this.page.locator('.std-dock-touch-only')).toHaveCount(0)
    }

    /**
     * V1: the D-pad is horizontally CENTERED under the board — its center
     * matches the square board's center (±2px), never the old left-aligned
     * placement.
     */
    async expectDpadCentered() {
        const board = await this.boardHost.boundingBox()
        const pad = await this.page
            .getByRole('group', { name: 'Direction pad' })
            .boundingBox()
        requireBox(board, 'board host is rendered')
        requireBox(pad, 'D-pad is rendered')
        expect(
            Math.abs(pad.x + pad.width / 2 - (board.x + board.width / 2)),
            'D-pad is centered under the board'
        ).toBeLessThanOrEqual(2)
    }

    /**
     * Assert a locator's box lies entirely inside the viewport — used so
     * a click can never be the scroll that first reveals an element
     * (plan gate for the shell's Start button). `bottomInset` tightens
     * the bottom bound to viewport.height - inset, for assertions against
     * a nonzero emulated device safe area (a control must clear the
     * inset, not merely the viewport edge).
     */
    async expectFullyInView(locator: Locator, what: string, bottomInset = 0) {
        const viewport = this.page.viewportSize()
        requireViewport(viewport)
        const box = await locator.boundingBox()
        requireBox(box, `${what} is rendered`)
        expect(box.x, `${what} left edge`).toBeGreaterThanOrEqual(0)
        expect(box.y, `${what} top edge`).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, `${what} right edge`).toBeLessThanOrEqual(
            viewport.width
        )
        expect(box.y + box.height, `${what} bottom edge`).toBeLessThanOrEqual(
            viewport.height - bottomInset
        )
    }

    /** The run is gated behind the mandatory Start sheet's Start button.
     * One readiness contract with startRun: the click resolves only when
     * the sheet has closed and focus has settled — on the board host
     * (default) or, for the text-input games, in the answer input. */
    async start(boardFocus = true) {
        // Disabled until the island hydrates and mounts the session.
        await expect(this.startButton).toBeEnabled({ timeout: 15000 })
        // Plan gate: Start must already be fully in view — clicking may
        // never be the scroll that first reveals it.
        await this.expectFullyInView(this.startButton, 'Start button')
        await this.startButton.click()
        await this.expectNoSheet()
        if (boardFocus) {
            await this.expectBoardFocused()
        }
    }

    /** The shell returns focus to the board host while a run is live. */
    async expectBoardFocused() {
        await expect
            .poll(() => this.page.evaluate(() => document.activeElement?.id))
            .toBe(this.boardId)
    }

    /** Pause tool in the title row (rendered while a run is live). */
    async openPause() {
        await this.page
            .getByRole('button', { name: 'Pause', exact: true })
            .click()
        await this.expectSheet('Paused')
    }

    /** Title-row Help tool — the only visible "How to play" while no sheet
     * is open (under the modal the tool is inert). */
    async openHelpFromTools() {
        await this.tools
            .getByRole('button', { name: 'How to play', exact: true })
            .click()
        await this.expectSheet('How to play')
    }

    /** The Start/Pause sheet's own How to play text button. */
    async openHelpFromSheet() {
        await this.sheet
            .getByRole('button', { name: 'How to play', exact: true })
            .click()
        await this.expectSheet('How to play')
    }

    /** Help sheet close action (P2: reads "Got it") — the caller asserts
     * the landing state. */
    async helpBack() {
        await this.sheet
            .getByRole('button', { name: 'Got it', exact: true })
            .click()
    }

    /** Title-row Records tool — the only visible "Records" while no sheet
     * is open (under the modal the tool is inert). */
    async openRecordsFromTools() {
        await this.tools
            .getByRole('button', { name: 'Records', exact: true })
            .click()
        await this.expectSheet('Records')
    }

    /** The open sheet's own Records text button (Start / Results). */
    async openRecordsFromSheet() {
        await this.sheet
            .getByRole('button', { name: 'Records', exact: true })
            .click()
        await this.expectSheet('Records')
    }

    /** Records sheet Back action — the caller asserts the landing state. */
    async recordsBack() {
        await this.sheet
            .getByRole('button', { name: 'Back', exact: true })
            .click()
    }

    /** The best value cell of the open Records sheet. */
    recordsBestValue(label = 'Personal best') {
        return this.sheet
            .locator('.std-sheet-top')
            .filter({ hasText: label })
            .locator('.std-label')
    }

    /** The Results record line (previous best / New best badge). */
    resultsRecord() {
        return this.sheet.locator('.std-record')
    }

    /** The Results record line's mono previous-best VALUE cell (V3: the
     * line is a muted label over this value — 'N', 'None' or '—'). */
    resultsRecordValue() {
        return this.sheet.locator('.std-record-value')
    }

    /** The uniform save-status line of the open Results sheet. */
    resultsSaveStatus() {
        return this.sheet.locator('.std-save-status')
    }

    /**
     * Settled-save gate: resolves once the session's finished result
     * carries an explicit terminal save status (structured end
     * committed) — an ABSENT status is NOT settled: the end may not
     * have committed yet, so it must never pass for a confirmed save.
     * Pass `expected` to wait for one specific terminal status (e.g.
     * 'saved' before asserting a New-best badge). Interval polling — a
     * paused fake clock cannot stall the wait, unlike rAF polling.
     */
    async waitForSaveSettled(expected?: 'saved' | 'unconfirmed') {
        const handle = this.debugHandle
        expect(
            handle,
            'debugHandle is set on the page-object target'
        ).toBeTruthy()
        await this.page.waitForFunction(
            ([name, expectedStatus]) => {
                const result = (
                    window as unknown as Record<
                        string,
                        {
                            getResult?: () => {
                                saveStatus?: string
                            } | null
                        }
                    >
                )[name as string]?.getResult?.()
                const status = result?.saveStatus
                if (status === undefined || status === 'pending') {
                    return false
                }
                return expectedStatus === undefined || status === expectedStatus
            },
            [handle, expected],
            { polling: 250, timeout: 15000 }
        )
    }

    /**
     * Same-element gate: a live locator passes even if a sheet swap
     * replaced the <dialog>, so sheet-switch scenarios tag the element
     * once and assert the tag survives (same pattern as the canvas
     * mount probe in the results test).
     */
    async tagSheetElement() {
        await this.page.evaluate(() => {
            document
                .querySelector('dialog[data-game-sheet]')
                ?.setAttribute('data-e2e-probe', 'persistent')
        })
    }

    /** The tagged dialog element is still the one in the DOM. */
    async expectSameSheetElement() {
        await expect(this.sheet).toHaveAttribute('data-e2e-probe', 'persistent')
    }

    /** GameSheet refocuses the dialog heading on open and sheet change. */
    async expectHeadingFocused() {
        await expect(this.sheet.locator('.std-sheet-title')).toBeFocused()
    }

    /**
     * Modal inertness: while a sheet dialog is open, a focus attempt on a
     * control OUTSIDE the dialog must fail — the heading keeps focus.
     */
    async expectBackgroundInert() {
        await this.page.evaluate(() => {
            const outside = [
                ...document.querySelectorAll<HTMLElement>('a[href], button'),
            ].filter(el => !el.closest('dialog'))
            outside[0]?.focus()
        })
        await this.expectHeadingFocused()
    }

    /** The native reward dialog (modal reward presentation; opt-in routes
     * only — legacy routes never render it). */
    rewardDialog() {
        return this.page.locator('dialog[data-cetus-reward-dialog]')
    }

    /**
     * Dismiss modal rewards until none is left. Real achievements fire
     * through the score flow on signed-in runs (a fresh user's first save
     * always earns First Bite), and under a paused fake clock their 5s
     * auto-dismiss never fires — the sheet underneath stays inert until
     * every card is dismissed. A single save can queue an achievement AND
     * a challenge; the island serializes them through this one dialog.
     * Idle routes (no reward within the first window) return untouched.
     */
    async dismissAllRewards() {
        const reward = this.rewardDialog()
        let appearTimeout = 8000
        for (;;) {
            const appeared = await reward
                .waitFor({ state: 'visible', timeout: appearTimeout })
                .then(() => true)
                .catch(() => false)
            if (!appeared) {
                return
            }
            // Structural identity of THIS display: the island bumps the
            // dialog's monotonic data-seq counter on every card
            // activation. Display names can repeat across queued rewards,
            // so a name comparison could never tell a queued re-open from
            // the same card still exiting.
            const before = await this.rewardDisplaySeq()
            // Both modal card kinds carry a visible Continue button and
            // both run the same dismissal path. Under REAL timers the
            // card's own 5s auto-dismiss can win the race against this
            // click — a vanished (or already-replaced) card IS a
            // dismissal, so a failed click is tolerated only then; the
            // poll below decides between closed and a queued re-open.
            await reward
                .getByRole('button', { name: 'Continue', exact: true })
                .click({ timeout: 4000 })
                .catch(async error => {
                    if (
                        (await reward.isVisible()) &&
                        (await this.rewardDisplaySeq()) === before
                    ) {
                        throw error
                    }
                })
            // Drive the FULL dismissal under the paused fake clock: a
            // dismissal during the entrance waits out the remaining ramp
            // (~1.2s incl. the frame and the 500ms exit), so advance past
            // it (a clock.runFor without an installed clock throws — there
            // the real timers finish the ramp on their own).
            await this.page.clock.runFor(1300).catch(() => undefined)
            // Done when the dialog stays closed OR a NEW display opened
            // (the seq counter moved before the poll could observe the
            // close) — never race the re-open.
            await expect
                .poll(
                    async () =>
                        !(await reward.isVisible()) ||
                        (await this.rewardDisplaySeq()) !== before,
                    { timeout: 10000 }
                )
                .toBe(true)
            // A queued next card re-opens the dialog right after the
            // close; a shorter window is enough for the re-check.
            appearTimeout = 3000
        }
    }

    /** Monotonic display counter the island bumps on every card
     * activation (presentational-only); null while the attribute is
     * missing. */
    private async rewardDisplaySeq(): Promise<string | null> {
        return this.rewardDialog()
            .getAttribute('data-seq', { timeout: 500 })
            .catch(() => null)
    }

    /** Gate for driving the real notification bridge: AppNotifications
     * replaces the AppLayout head stubs and drops the backlog when it
     * hydrates, so before this the stub would only buffer the call. */
    async waitForNotificationBridge() {
        await this.page.waitForFunction(
            () => !('__cetusNotificationBacklog' in window),
            undefined,
            { timeout: 30_000 }
        )
    }

    /** The reward dialog is the top-layer modal: a forced focus attempt on
     * a KNOWN visible, enabled control outside it fails — focus stays
     * inside the reward. The outside target is the open sheet's own
     * button when a sheet is stacked underneath, else the shell Help
     * tool during live play (the dock is hidden under fine pointers and
     * a closed sheet's buttons are unfocusable, so neither can serve).
     * The helper FAILS LOUDLY when no such control exists instead of
     * passing vacuously on a no-op focus attempt. */
    async expectRewardTopLayer() {
        const targeted = await this.page.evaluate(() => {
            const openSheet = document.querySelector<HTMLDialogElement>(
                'dialog[data-game-sheet][open]'
            )
            const sheetButtons = openSheet
                ? [...openSheet.querySelectorAll<HTMLElement>('button')]
                : []
            const helpTool = document.querySelector<HTMLElement>(
                '.std-tools button[aria-label="How to play"]'
            )
            const visible = (el: HTMLElement | null | undefined) =>
                el !== null &&
                el !== undefined &&
                !el.hasAttribute('disabled') &&
                el.getClientRects().length > 0
            const outside =
                sheetButtons.find(visible) ??
                (visible(helpTool) ? helpTool : undefined)
            outside?.focus()
            return outside !== undefined
        })
        expect(
            targeted,
            'reward top-layer probe needs a visible enabled control outside the reward'
        ).toBe(true)
        await expect
            .poll(() =>
                this.page.evaluate(
                    () =>
                        document.activeElement?.closest(
                            'dialog[data-cetus-reward-dialog]'
                        ) !== null
                )
            )
            .toBe(true)
    }

    /** Help accordion: Rules expanded, Scoring/Controls collapsed. */
    async expectHelpAccordion() {
        const details = this.sheet.locator('details')
        await expect(details).toHaveCount(3)
        const names = ['Rules', 'Scoring', 'Controls']
        for (const [index, name] of names.entries()) {
            const section = details.nth(index)
            await expect(section.locator('summary')).toHaveText(name)
            if (index === 0) {
                await expect(section).toHaveJSProperty('open', true)
            } else {
                await expect(section).toHaveJSProperty('open', false)
            }
        }
    }

    async resume() {
        await this.sheet
            .getByRole('button', { name: 'Resume', exact: true })
            .click()
        await this.expectNoSheet()
    }

    /** Pause sheet → back to the (idle) Start sheet. */
    async restart() {
        await this.sheet
            .getByRole('button', { name: 'Restart', exact: true })
            .click()
        await this.expectStartSheet()
    }

    /** Results sheet → back to the (idle) Start sheet. */
    async playAgain() {
        await this.sheet
            .getByRole('button', { name: 'Play again', exact: true })
            .click()
        await this.expectStartSheet()
    }

    /** The dialog is open and named: Start uses the game title. */
    async expectSheet(name: string, options?: { timeout?: number }) {
        await expect(this.sheet).toBeVisible(options)
        await expect(this.sheet).toHaveAccessibleName(name, options)
    }

    async expectNoSheet() {
        await expect(this.sheet).not.toHaveJSProperty('open', true)
    }

    /** The Start sheet: data-sheet="start", headed by the game title. */
    async expectStartSheet() {
        await expect(this.sheet).toHaveAttribute('data-sheet', 'start')
        const title = await this.title.textContent()
        await this.expectSheet(title ?? '')
    }

    /**
     * Computed families of the shell's font roles: body/UI text, the title
     * row display font and a HUD numeric value (the big first value is
     * display-font by design, so a non-big .std-stat-value is sampled).
     */
    async computedFonts(): Promise<ComputedFonts> {
        return this.page.evaluate(() => {
            const family = (selector: string) => {
                const element = document.querySelector(selector)
                return element
                    ? getComputedStyle(element).fontFamily
                    : 'missing'
            }
            return {
                body: getComputedStyle(document.body).fontFamily,
                title: family('.std-title'),
                hudValue: family('.std-hud .std-stat-value:not(.std-stat-big)'),
            }
        })
    }

    /** Touch D-pad in the dock (visible only on coarse-pointer viewports). */
    dpad() {
        const pad = this.page.getByRole('group', { name: 'Direction pad' })
        return {
            locator: pad,
            expectVisible: async () => {
                await expect(pad).toBeVisible()
            },
            expectHidden: async () => {
                await expect(pad).toBeHidden()
            },
            press: async (direction: PadDirection) => {
                await pad
                    .getByRole('button', {
                        name: PAD_BUTTON_NAMES[direction],
                        exact: true,
                    })
                    .tap()
            },
        }
    }

    /** Bar account affordances: guest link or signed-in trigger + menu. */
    account() {
        return {
            signInLink: this.bar.getByRole('link', { name: 'Sign in' }),
            trigger: this.page.locator('#user-menu-button'),
            menu: this.page.locator('#user-menu'),
            logout: this.page.locator('#dropdown-logout-btn'),
        }
    }
}

/** Route descriptor for the shared shell layout helpers below. Any
 * StandardGameShell route; the canvas members stay optional so DOM-board
 * routes (Quick Math, Sudoku, …) skip the canvas checks instead of
 * failing on a missing selector. */
export interface ShellRoute {
    id: string
    gameId: string
    path: string
    title: string
    kicker: string
    boardId: string
    hud: string[]
    requireDock: boolean
    /** Natural width / height; undefined defaults to the square gate (1).
     * Only an EXPLICIT null skips the aspect gate (boardFit="auto" DOM
     * boards have no fixed aspect). */
    boardAspect?: number | null
    /** Rendered canvas selector; absent for DOM boards. */
    canvasSelector?: string
    canvasAspect?: number
    /** The canvas is created inside start() (Satellite Sync, Ice Slide):
     * shell-ready skips the pre-start canvas check; expectPlayingLayout
     * still gates the live canvas after Start. */
    canvasAfterStart?: boolean
    /** Desktop hint renders after the dock row (field-plate order);
     * defaults to true — pilot routes (hint above the dock) set false. */
    hintLast?: boolean
    /** Touch-only dock (.std-dock-touch-only): hidden behind a fine
     * pointer, so the desktop layout gate must not require it and
     * shell-ready must not assert its absence (it exists in the DOM,
     * hidden). */
    touchOnlyDock?: boolean
    /** Extra px allowed between the canvas box and its host — bordered
     * canvases (2px ring + radius) overflow the host box by their
     * border. Field-plate canvases are borderless and stay exact. */
    canvasSlackPx?: number
}

/** The four controller-owned field-plate routes: canvas always present,
 * aspect always gated. */
export interface FieldPlateRoute extends ShellRoute {
    id: 'bejeweled' | 'tetris' | 'bubble' | '2048'
    boardAspect: number
    canvasAspect: number
    canvasSelector: string
}

const BAR_HEIGHT = 56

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
    // Hydration can request another face after `ready` resolves, so retry the
    // whole report rather than asserting one snapshot. Each attempt races
    // readiness against a ~10s budget so a slow runner fails with the
    // detailed face report instead of hanging inside the wait.
    await expect(async () => {
        await page.evaluate(async () => {
            await Promise.race([
                document.fonts.ready,
                new Promise(resolve => setTimeout(resolve, 10_000)),
            ])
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
                        .map(
                            face =>
                                `${face.weight}/${face.style}:${face.status}`
                        )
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
    }).toPass({ timeout: 20_000 })
}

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

/** Full shell-ready gate for a field-plate route (fonts, chrome, sheets,
 * HUD, Start in view, canvas rendered, font roles). Shared by the
 * field-plate spec's desktop/touch/signed-in/guest journeys. */
export async function expectShellReady(
    page: Page,
    shell: GameShellPage,
    route: ShellRoute,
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
    // Touch-only docks exist in the DOM (hidden behind a fine pointer),
    // so only dock-less routes can assert their absence.
    if (!route.touchOnlyDock) {
        await shell.expectNoTouchControls()
    }
    await shell.expectNoHorizontalOverflow()
    await expect(shell.startButton).toBeEnabled({ timeout: 15_000 })
    await shell.expectFullyInView(shell.startButton, 'Start button')

    if (route.canvasSelector && route.canvasAfterStart !== true) {
        const canvas = page.locator(route.canvasSelector)
        await expect(canvas).toBeVisible({ timeout: 15_000 })
        const box = await canvas.boundingBox()
        requireBox(box, `${route.title} canvas is rendered`)
        expect(box.width).toBeGreaterThan(100)
        expect(box.height).toBeGreaterThan(100)
    }

    const fonts = await shell.computedFonts()
    expect(fonts.title).toContain('Fraunces')
    expect(fonts.body).toContain('Inter')
    expect(fonts.hudValue).toContain('JetBrains Mono')
}

/** Start a field-plate run from the Start sheet and land on a focused
 * board (optionally via touch tap; bubble seeds its RNG first). */
export async function startRun(
    page: Page,
    shell: GameShellPage,
    route: ShellRoute,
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

/** Playing-state layout gate: double-rAF settle, geometry (bar/board/dock/
 * hint), no overflow, board/dock/hint fully in view and the canvas inside
 * its host at the route's aspect. */
export async function expectPlayingLayout(
    page: Page,
    shell: GameShellPage,
    route: ShellRoute
) {
    await waitForLayout(page)
    await shell.expectGeometry({
        barHeight: BAR_HEIGHT,
        requireDock: route.requireDock,
        boardAspect: route.boardAspect,
        hintLast: route.hintLast ?? true,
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
    requireBox(hostBox, `${route.title} board host`)
    if (route.canvasSelector === undefined) {
        return
    }
    const canvasBox = await page.locator(route.canvasSelector).boundingBox()
    requireBox(canvasBox, `${route.title} canvas`)
    if (route.canvasAspect !== undefined) {
        expect(canvasBox.width / canvasBox.height).toBeCloseTo(
            route.canvasAspect,
            2
        )
    }
    const slack = route.canvasSlackPx ?? 0
    expect(canvasBox.x).toBeGreaterThanOrEqual(hostBox.x - 1 - slack)
    expect(canvasBox.y).toBeGreaterThanOrEqual(hostBox.y - 1 - slack)
    expect(canvasBox.x + canvasBox.width).toBeLessThanOrEqual(
        hostBox.x + hostBox.width + 1 + slack
    )
    expect(canvasBox.y + canvasBox.height).toBeLessThanOrEqual(
        hostBox.y + hostBox.height + 1 + slack
    )
}
