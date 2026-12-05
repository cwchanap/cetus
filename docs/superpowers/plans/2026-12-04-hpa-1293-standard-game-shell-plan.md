# HPA-1293 — Standard game shell implementation plan

**Design:** [Standard game shell and three pilots](../specs/2026-12-04-hpa-1293-standard-game-shell-design.md)  
**Linear:** [HPA-1293](https://linear.app/cwchanap/issue/HPA-1293/standardize-the-game-page-shell-and-fonts-with-3-pilot-games)  
**Baseline:** `2843629e252439db22e34d4a2339d4f894ebde7a`. Reconcile any changes on main before implementation.  
**Delivery:** one PR, the current draft. No implementation in the initial planning commits. Each step is a commit-sized checkpoint, not a separate PR.

## 1. Font roles and game bar

- [ ] In `packages/tokens/theme.css`, declare Fraunces display, Inter UI, JetBrains Mono data families with fallbacks. Wire them in `apps/web/src/styles/global.css` via Tailwind v4 theme utilities and body; remove undefined font-inter behavior. Preserve native-only token behavior and avoid modifying native code.
- [ ] In `apps/web/src/layouts/AppLayout.astro`, use the consistent three-family font request for web, preserve metadata, theme/init and notification slots. Search Orbitron usage and replace the remaining web usage (including Sudoku renderer font class); defer field-plate-specific fonts to HPA-1291.
- [ ] Extract homepage's existing catalog-number/depth traversal into a web helper with unit tests; use in `pages/index.astro` and pilot routes. Verify numbers 13/15/23 and correct zone, no homepage reorder.
- [ ] Build `components/ui/GameBar.astro`, 56px, logo/wordmark, /#catalog, existing UserDropdown and guest login; wire via named header slot only on three routes. Ensure account accessible at 390px, normal nav unchanged elsewhere.
- [ ] Update layout and token tests (AppLayout.test.ts, global.test.ts, abyssal-shell.test.ts) according to the web font contract, not by removing useful assertions.

## 2. Shared shell and sheet primitives

- [ ] Create web-local `components/games/standard/StandardGameShell.tsx`, `GameSheet.tsx`, `GameSheets.tsx` and minimal styles. Use typed slots for board, dock, hint and content. Implement mockup band structure, responsive HUD and timer, viewport sizing with square board and safe-area/dock reserve, no fixed 500px minimum. Reuse existing theme tokens.
- [ ] Single controlled sheet, dialog with accessible focus/close/back semantics, desktop center and phone bottom. Keep persistent board DOM and allow modal content internal scroll. Start opens automatically; Help/Records return to origin, Pause/Results/Start transitions per design. No input leaks to game when modal focused. Ensure mandatory sheets cannot leave dead UI.
- [ ] Add reusable D-pad with labeled directional buttons, touch-friendly size, no synthetic keyboard events. Use CSS coarse pointer/touch affordance rather than UA detection; Mine Grid retains desktop action controls.
- [ ] Add `useGameRecords.ts` with existing typed API client: personal best and scoped leaderboard, fetch/error/empty/guest handling, previous-best snapshot at start, guarded refresh, no score writes. Avoid request per render or ticking HUD. Treat unknown best as unknown and saved record only as authoritative.
- [ ] Unit/component tests: all five sheet variants, max four HUD values, timer clamp, sheet back/dismiss/focus paths, pending start and finished precedence, optional pause/dock, records stale response/zero/null/guest/failed request/new-best semantics. If native dialog cannot run in jsdom, mock only showModal/close and test actual focus/inert behavior in browser. Test notifications remain visible/delivered, including achievement while Results open.

## 3. Snake pilot (BaseGame + Pixi)

- [ ] Migrate `apps/web/src/pages/snake/index.astro` and `components/islands/games/SnakeScreen.tsx` to GameBar/StandardGameShell. Preserve `useGameSession`, refs, dynamic import, cleanup and notification bridge.
- [ ] Replace fixed 500×500 CSS with constrained square board; keep renderer 500×500 logical canvas, scoped responsive CSS overrides inline canvas display size as needed, no game grid change. Check canvas at desktop/phone and on resize without remount.
- [ ] Map score/time/length and 60-second timer, rules/scoring/controls, three terminal stats. D-pad calls existing game.changeDirection; keep keyboard controls and reverse-direction restrictions. Modify `lib/games/snake/initFramework.ts` only as needed to gate keyboard during modal and unify P/session pause behavior. Preserve existing end action via Pause sheet; reset -> Start, no double start.
- [ ] Test start, keyboard and touch direction changes, pause via P and button, timer stops, Help/Records auto-pause and appropriate resume, restart from Pause, finish/replay, disposal and no duplicate score/toast event. Use existing game/renderer/initializer tests.

## 4. Mine Grid pilot (BaseGame + DOM)

- [ ] Migrate route and `MineGridScreen.tsx`; keep DOM grid host id and cell states. Move difficulty to controlled Start option and action mode to controlled dock; retain default Medium, all three tiers, right-click flag independent of selected mode, no Pause tool.
- [ ] Refactor `lib/games/mine-grid/initFramework.ts` away from document-level selector listeners and attribute mutations for moved controls. Add explicit setActionMode handle; existing game.newGame(difficulty) resets idle preset before starting, reject live changes. React owns button aria-pressed and disabled state. Retain renderer cell listeners, unload handler and dispose semantics.
- [ ] Set timer max from selected preset (180/300/600), HUD Flags placed/mines and Safe revealed/total. Use terminal board to capture correct flag count, safe cells and time remaining before reset; no DTO change. Preserve outcome text and no synthetic scoring; right-click and tap mapped to existing actions.
- [ ] Size DOM board within shell for 8×8, 10×10, 12×12 and adjust gaps/typography so actual cells fit at 390px. Preserve accessible grid/cell names.
- [ ] Update `initFramework.test.ts` and renderer tests for explicit callbacks and behavior. Unit test mode reset, preset duration, flag/reveal and correct-flags terminal projection; check start, win/loss/timeout, replay and no pause.

## 5. Circuit Hacker pilot (handle + Pixi)

- [ ] Migrate route and `CircuitHackerScreen.tsx`; replace uncontrolled select with four segmented choices; default Medium. Keep pending async start guard, callbacks, existing `createHandleGameSession` wiring, score save/toasts and cleanup. Keep selected tier when returning to Start; no auto-start, no pause.
- [ ] Map score/time/rotations, tier-specific 120/180/240/300 second timer. Show score 0 until earned; terminal score from result. Show result difficulty/time left/rotations and outcome. Remove duplicate pre-start prompt, keep init and score-save errors visible; preserve manual stop via Help action, timeout and finish while Help/Records open.
- [ ] Keep logical 48px tiles; scale display within board and ensure existing `getBoundingClientRect` pointer transform maps visible taps to intended cells, including 11×11 on phone. No renderer remount on sheet transitions.
- [ ] Extend circuit init/renderer tests for responsive coordinate mapping, start rejection, failed run vs solved submission, result error preservation and cleanup.

## 6. Integration and browser regression

- [ ] Update `apps/web/e2e/games/play-coverage.spec.ts`, `all-games-navigation.spec.ts`, `e2e/pages/GamePage.ts` and any pilot-specific assumptions found by searching for legacy selectors (start-btn, game-over-overlay, final-score, pause-btn, end-btn, stop-btn, difficulty-select, easy/medium/hard-btn, reveal/flag-mode-btn). Prefer accessible role/name and stable board IDs; keep score/board hooks where helpful. Do not preserve obsolete DOM solely for tests or weaken gameplay assertions. Keep existing tests for the other 20 games intact.
- [ ] Add focused `apps/web/e2e/games/standard-game-shell.spec.ts` with 1280×800 desktop and 390×844 touch viewport scenarios. Test each pilot's start sheet, playing layout, input and result, sheet navigation, Records, title/kicker, correct controls, computed fonts, viewport geometry. Use actual board interaction rather than debug handles for normal play, existing deterministic fixture/clock/model setup only to reach terminal states reliably. Use page mouse/touch/keyboard as appropriate.
- [ ] For real authenticated score flow, extend `score-submit-smoke.spec.ts` using existing signInTestUser and isolated E2E DB. Complete a qualifying Snake run and solved Circuit run (deterministic setup allowed), observe one real POST /api/scores per qualifying run, verify GET best and scoped leaderboard and correct displayed prior/current best. Verify nonqualifying Circuit failure doesn't submit; Mine Grid score payload/eligibility unchanged for representative cleared and lost runs. No score route mocks for persisted acceptance. Test guest records, failure/retry, and delayed prior-best response with network mocks in separate UI tests.
- [ ] Test navigation to an unmigrated shared-screen game and field-plate game: old chrome and board still work; homepage/nav/auth/notifications remain intact. All existing 23-game navigation and play coverage must pass.

## Acceptance criteria (all required before ready for review)

### Automated build and tests

- [ ] From clean PR head: `bun install --frozen-lockfile`, `bun run lint`, `bun run format:check`, `bun run turbo run typecheck`, `bun run test:run`, `bun run build`, `bun run test:e2e` pass. Run relevant existing CI mobile package tests if triggered by shared token change; no native device acceptance required for this web-only feature.
- [ ] New/updated tests assert sheet lifecycle, font roles, three game mappings, responsive input and unchanged existing submission behavior. No new API/DB schema or native screen changes. No dependency or asset changes.

### Browser MCP end-to-end acceptance

Use a browser/Playwright MCP against the implementation's local E2E server or reachable preview with isolated test data; run and record evidence at the final implementation head. Merely running unit tests or checking screenshots from CI is not a substitute for actual MCP interaction.

- [ ] At **1280×800** and **390×844** (mobile touch emulation), load /snake, /mine-grid, /circuit-hacker from catalog. Each Start CTA is inside initial visual viewport, clickable, no horizontal scroll (document scrollWidth <= clientWidth; board/HUD/dock bounding boxes within viewport, no clipping or hidden-overflow workaround). Start -> actual input -> finish -> Results -> Play again -> Start works. During play the only page chrome is game bar, title, HUD, board/hint and applicable dock. Account visible, All games works; old sidebar/breadcrumb gone on pilots.
- [ ] Snake: arrow/WASD and touch D-pad steer correctly; pause via icon/P freezes timer, Help/Records from running resumes only when appropriate; restart resets. No background keyboard input through modal; no duplicates after replay.
- [ ] Mine Grid: Easy/Medium/Hard select correct grid and timer, touch Reveal and Flag work, desktop right-click flags, result safe count/correct flags/time left match game state; no Pause, no horizontal scroll even for Hard. Verify completion while Help/Records open transitions to Results.
- [ ] Circuit Hacker: all four segmented tiers produce correct size and duration, tap/click rotates intended tile even after resize, no pause, manual stop and timeout surface proper result; solved run preserves score path. No duplicate starts, no blank board after replay. Simulate initialization or save error and verify recoverable UI.
- [ ] Verify Help accordion, Records loading/empty/error/guest and signed-in data, close/back, Results previous best and score, persisted score as above, achievement notifications not obscured/lost. Verify actual font loading (`document.fonts.ready`, check loaded font faces and getComputedStyle for body/nav/title/score/data) at both viewports. Check one nonpilot route of each hosting style and the catalog.

### Visual parity gate — MCP screenshots

- [ ] Retrieve the original mockup images and HTML from HPA-1293 attachments (refresh signed URLs from Linear if needed). Use MCP to capture and visually compare the three pilots at both target viewport sizes, Start and playing states (12 screenshots), plus representative desktop/phone Help, Pause (Snake), Results, Records (including guest/auth as relevant). Capture actual gameplay with non-placeholder board states.
- [ ] Compare against Standard shell A–E, Pilot games mockups, per-game table and HTML mockup: 56px bar, compact right-aligned account/navigation, game title/kicker, icon tools, Fraunces/Inter/JetBrains Mono hierarchy, dark surfaces/teal accent/hairlines, HUD <=4, centered board, dock, no old sidebar, centered desktop dialog/bottom-aligned phone sheet. Ticket text wins on timer below HUD, and actual nonpausable Mine Grid must omit mockup Pause icon. Board content, scores, puzzle seeds need not match example values; geometry, typography, colors, controls and responsive composition should match. Record actual comparison findings and resolve meaningful deviations; do not require human acceptance.
- [ ] Link MCP screenshot evidence and concise test/visual report in the same PR (use CI artifacts/PR attachments, do not commit verification images, traces or recordings). Document intentional differences per design. Acceptance is web only; no second native acceptance pass.

## Explicit follow-up boundary

HPA-1292 and HPA-1291 stay blocked until this implementation merges. Do not migrate them in this PR, do not remove their shell/font code prematurely. No art/SFX generation needed; if new assets are later requested, separate Linear ticket rather than expanding this PR. Keep Astro upgrade HPA-1268 separate.
