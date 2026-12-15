# HPA-1291: Field-plate migration implementation plan

[Design](../specs/2026-12-15-hpa-1291-field-plate-shell-design.md) · [Issue, per-game table and reference images](https://linear.app/cwchanap/issue/HPA-1291/bring-the-4-field-plate-games-onto-the-standard-game-shell)

**Goal:** Move Bejeweled, Tetris Challenge, Bubble Shooter and 2048 into the shipped standard shell without changing their controllers' mounting contract or save behavior. One web PR; the checkpoints below are commits, not separate PRs. All steps are pending. Paths beneath `src/` and `e2e/` are relative to `apps/web`; run commands at the repository root.

## 0. Freeze the baseline before changing markup

- [ ] Refresh main and compare it with pilot landing `1e4b40cb`. Read `src/pages/snake/index.astro`, `src/components/islands/games/SnakeScreen.tsx`, `src/components/games/standard/`, the four target pages and their matching controllers. Resolve any shell changes from HPA-1292 before editing. Do not port the 16 other games.
- [ ] Run `bun install --frozen-lockfile`. Record existing failures separately. Use only the dedicated Playwright database, not a real user's scores. Inventory legacy selectors, style/font links and test references, including IDs the init modules attach to outside the host:

```sh
git grep -nE 'field-sheet|data-panel|data-sheet|field-plate|Newsreader|IBM Plex' -- apps/web
git grep -nE 'start-btn|pause-btn|end-btn|reset-btn|play-again-btn|resume-btn|restart-btn|score-display|final-score' -- apps/web/src/lib/games
bun run test:run apps/web/src/components/games/standard apps/web/src/components/islands/games
bun run --cwd apps/web test:e2e e2e/games/standard-game-shell.spec.ts e2e/games/2048.spec.ts e2e/games/tetris-challenge.spec.ts
```

- [ ] For each board, identify the host, renderer target, previews and current input owners before deleting any selector. Capture current score submission shape, guest best, settings defaults, replay/reset behavior and save/notification ordering in tests. Keep the old journeys passing for each not-yet-migrated page.

## 1. Bubble Shooter: first vertical slice

Ship the four migrations as one PR per Linear. Commit each working route separately, introducing shared changes only with their first consumer. For each slice edit `src/pages/<route>/index.astro`, `src/components/islands/games/<Screen>.tsx`, `src/lib/games/<route>/controller.ts`, its initializer and affected tests together. Follow the per-route checklist below starting with Bubble.

- [ ] **Bubble Shooter** (`bubble-shooter`, `BubbleShooterScreen`, `initFramework.ts`). Start with failing resize and launch tests. Keep game-container, aim preview, current/next bubbles, End and coordinate mapping. Release one shot after resizing; verify one launch, Released/Chain updates and end accuracy. Remove obsolete colony-gauge queries if the corresponding markup is retired. No fifth HUD stat or settings.
- [ ] In `src/components/games/standard/StandardGameShell.tsx` and `standard-shell.css`, add boardAspect (default 1). Test the portrait field and square pilots. Apply the design's width cap in both container-unit and vh/dvh fallback paths; reuse the measured dock slot for the preview strip, with no touch-only class. Check safe areas, focus and hint reserve.
- [ ] Await the existing controller's init handle from mount(host, signal). Use Snake's boardHostRef, createBaseGameSession(handle.game, projector), useGameSession and useGameSheets. Check stable projection references and direct handle actions. Test delayed import/abort, missing handle/retry and teardown during init. Assert one renderer, stable host across sheets and no leaked input after remount. Do not recreate the session adapter's event or save logic.
- [ ] Wire useRunRecords to the live game, signedIn, records-open flag and session result. Capture the baseline at start, track pending saves before reset. Add an optional RecordsSheet content slot before Back in GameSheets.tsx and a shared visit-history hook. Test one finished entry per run across provisional and settled results, guest HUD Best from the same list, no guest personal fetch and no commission for Bubble. Keep pilot content and keyboard order intact.

**Exit:** Bubble is playable through finish and replay. Existing pilots and the three untouched routes still pass. No unconsumed shared interface ships in this commit.

## 2. Extend the pattern one route at a time

1. **Bejeweled** (`bejeweled`, `BejeweledScreen`, `init.ts`). Start with failing timer and Hint tests. Use the measured board row for Hint. Test disabled during resolution, drag and keyboard swap, auto-pause during Help and no ticking behind Pause. Compare current combo against a larger prior chain. Add Pause preferences and a shared commission section inside Records: `useRemoteData<UserChallengeProgress>` with game ID and signed-in state as key, enabled only for eligible signed-in Records visits. Use its refresh for retry. Test guest, empty, error alongside working leaderboard, and successful refresh. Rely on existing hook tests for generation handling.
2. **Tetris Challenge** (`tetris`, `TetrisScreen`, `initFramework.ts`). Test the full well-plus-trays aspect and starting level before migration. Preserve tetris-container, preview and hold canvases, ghost, glyph and line feedback. Bind 1/5/10 through SegmentedOption before starting; verify replay and fallback. Test key and touch actions after sheet dismissal, Hold readiness and longest streak vs current streak. Check both well and side column on a phone. Reuse the commission section.
3. **2048** (`2048`, `Game2048Screen`, `initFramework.ts`). First test the pure decision selector and synchronous pause before the no-undo auto-end in Game2048.move. Keep game-2048-container, swipe, keyboard, Undo in the measured board row, next-target ladder and commission. In the Pause slot replace PauseSheet with local mandatory GameSheet content when deciding; keep terminal Results untouched. Verify win with moves left, simultaneous win + stuck with and without undo, blocked P/Escape/backdrop, guarded resume then undo, rejected undo, next-run budget, finish and replay. A win → continue → stuck → undo → finish journey submits only at finish. Reset must not inherit the previous run's acknowledgment.

For **each** row:

- [ ] Replace route chrome with AppLayout / GameBar / rewardModal and its signed-in island. Remove the local notifications slot, old panel/prefetch assumptions, gallery-only figure drawing, copied chrome CSS and custom overlay MutationObserver. Retain the board subtree and its scoped styles; ensure Astro scoping still reaches island-created descendants.
- [ ] Delete ID-bound shell listeners and chrome writes from each initializer and controller, not behind an opt-out flag. Audit init-time **and callback-time** document queries: no imperative mutation or handler against shared shell controls. Keep direct gesture handling and game-owned save/reward dispatch. Preserve dialog guards, visibility pauses and persisted pagehide. Verify after a repeated Start and a restart that only one run is active.
- [ ] Use the [design's HUD and result table](../specs/2026-12-15-hpa-1291-field-plate-shell-design.md), one game dialog, one records flow and no touch dock. Test Help ↔ Records origin, Pause settings, focus, delayed reward dismissal and filtered keyboard input. Verify actual behavior, not presence of old IDs. Run the touched island/controller/init tests and relevant browser journey before continuing.

## 3. Migration cleanup and browser proof

- [ ] After the last route, search for remaining consumers. Remove unused `apps/web/public/fonts/field-plate/{newsreader,plex-mono,plex-sans}.woff2`, related preload/face rules and vestigial field-plate page styles/fixtures. Keep reusable dialog polyfills and unrelated GameScreen CSS. Update CLAUDE.md and stale comments to describe these four as BaseGame session consumers with controller-owned boards. No package, lockfile or mobile diff.
- [ ] Extend `e2e/pages/GameShellPage.ts` where needed; do not relax square-board expectations globally. Reuse the pilot helpers in a focused field-plate spec and migrate `2048.spec.ts`, `tetris-challenge.spec.ts`, navigation, play-coverage and score-submit smoke selectors as applicable. Avoid a second parallel copy of the pilot suite.
- [ ] For each route and both 1280×800 / 390×844: await actual fonts and renderer readiness, assert one title and correct kicker, fully visible Start button before scrolling, no document horizontal overflow, correct HUD count, no D-pad or touch-only controls, full play area **and controls** inside viewport. Check playfield aspect and a known interaction target after resize, not just CSS overflow. Confirm no private font request. Exercise phone touch and desktop keyboard independently.
- [ ] Record eight distinct playing screenshots in PR evidence, not source control. Include a Start view for a failed layout if any. Compare against the Linear image and review existing pilots at both sizes. Confirm a signed-in test run records one score and a guest run retains local history, with top-layer rewards and focus return intact.

## 4. Release evidence and rollback

```sh
bun run typecheck
bun run lint
bun run format:check
bun run test:run
bun run build
bun run test:e2e
git diff --check
```

- [ ] Record exact implementation SHA, commands, hosted CI and browser evidence. Distinguish skipped jobs from passes. Cross-check all four route inventories against the design; do not mark complete from documentation-only CI.
- [ ] On a defect, restore the affected route and its controller bindings and fonts together. Keep shared changes still consumed by later slices. For a broad rollback revert the single implementation PR, not the pilot foundation. No migrations or score repair should be necessary.
