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

## 1. Establish the shared seam with failing tests first

- [ ] In `src/components/games/standard/`, test the existing square layout and introduce a narrowly scoped opt-in composite layout on `StandardGameShell.tsx` and `standard-shell.css`. Give the composite an available-height budget, not a second fixed-size square. Keep the default host, focus, hint reserve, safe-area and no-container-query fallback intact. Verify the original three pilots do not opt in.
- [ ] In `GameSheets.tsx` and its tests add an optional Records content slot before Back and a default-preserving Results action override for pending decisions. Reuse existing Start option, Pause children, RecordLine and SaveStatusLine. Assert mandatory Results cannot be dismissed and that alternate controls replace, rather than duplicate, final actions.
- [ ] Add a small web-local host binding beside the islands (for example `src/components/islands/games/fieldPlateBridge.ts`). One typed binding per host: install before dynamic import, look it up from `mount(host, signal)`, publish a render snapshot and provide callable commands only when ready. A module-private WeakMap keyed by the actual host is sufficient. Controllers must also work with the host fixture in tests. Do not put React state on window, poll the DOM or dispatch synthetic button clicks.
- [ ] Write a fake-handle test for delayed import, cancellation during init, failed init/retry, two hosts, consecutive identical state notifications and unmount/remount. Old attempts must not publish or clean up the next binding. Assert one renderer, one input action per gesture, stable board node through every sheet, no listener after teardown. Reuse `src/test/field-plate.ts` dialog mocks where useful.
- [ ] Wire useGameSheets to actual idle/running/paused/finished events; useRunRecords receives the existing game, signedIn, records-open flag and result. Build the immediate result from onEnd and settle via the structured end event. Compare the implementation with `packages/games/src/core/BaseGame.ts` and the pilot's save ordering. Test guest/no personal fetch, unresolved baseline, signed-in best, submission failure, late A after restart B, bare timer end and rewards arriving over a sheet. Assert zero duplicate posts or announcements.
- [ ] Extract only the shared visit/commission presentation needed by these four screens. Reuse the existing data source and auth rules; lazy-load commissions on eligible Records opens. Ignore stale responses after a game/account change. Test empty, guest, retry and success without blanking other records.

**Exit:** The seam is opt-in. Shell and records tests pass with existing consumers, and no route has lost its old controls.

## 2. Deliver one complete route at a time

For each row, edit `src/pages/<route>/index.astro`, `src/components/islands/games/<Screen>.tsx` and its test, `src/lib/games/<route>/controller.ts`, its initializer and affected tests. Add a red test for that row before moving the UI. Switch Astro, React and controller wiring **in the same commit** so a controller never queries a deleted element.

1. **Bubble Shooter** (`bubble-shooter`, `BubbleShooterScreen`, `initFramework.ts`). Prove the portrait layout and basic shell without commission settings. Keep `game-container`, aim preview, current/next bubbles, End and coordinate mapping. Release one shot after resizing; verify one launch, Released/Chain updates and end accuracy. Remove obsolete colony-gauge queries if the corresponding markup is retired; do not add a fifth HUD stat.
2. **Bejeweled** (`bejeweled`, `BejeweledScreen`, `init.ts`). Prove the commission section, Pause options and timer. Test Hint disabled during resolution, a drag and keyboard swap, auto-pause during Help and no ticking behind Pause. Compare current combo against a larger prior chain. A bare timer event must not complete the run twice.
3. **Tetris Challenge** (`tetris`, `TetrisScreen`, `initFramework.ts`). Preserve `tetris-container`, preview and hold canvases, ghost, glyph and line feedback. Bind 1/5/10 through SegmentedOption before starting; verify replay and fallback. Test key and touch actions after sheet dismissal, Hold readiness and longest streak vs current streak. Check both well and side column on a phone.
4. **2048** (`2048`, `Game2048Screen`, `initFramework.ts`). Keep `game-2048-container`, swipe, keyboard, Undo and next-target ladder. Test level-up with moves left, win + stuck in the same update, stuck with and without undo, blocked dismissal, rejected undo, next-run undo budget, finish and replay. Keep the old win-before-stuck ordering. Use the existing handle's resume/undo/endGame behavior, checking the live state before and after; do not treat provisional Results as an end. A full run through win → continue → stuck → undo → finish submits only at finish.

For **each** row:

- [ ] Replace route chrome with AppLayout / GameBar / rewardModal and its signed-in island. Remove the local notifications slot, old panel/prefetch assumptions, gallery-only figure drawing, copied chrome CSS and custom overlay MutationObserver. Retain the board subtree and its scoped styles; ensure Astro scoping still reaches island-created descendants.
- [ ] Split board input/rendering from obsolete chrome bindings. Audit init-time **and callback-time** document queries: no imperative mutation or handler against shared shell controls. Keep direct gesture handling and game-owned save/reward dispatch. Preserve dialog guards, visibility pauses and persisted pagehide. Verify after a repeated Start and a restart that only one run is active.
- [ ] Use the [design's HUD and result table](../specs/2026-12-15-hpa-1291-field-plate-shell-design.md), one game dialog, one records flow and no dock. Test Help ↔ Records origin, Pause settings, focus, delayed reward dismissal and filtered keyboard input. Verify actual behavior, not presence of old IDs. Run the touched island/controller/init tests and relevant browser journey before continuing.

## 3. Migration cleanup and browser proof

- [ ] After the last route, search for remaining consumers. Remove unused `apps/web/public/fonts/field-plate/{newsreader,plex-mono,plex-sans}.woff2`, related preload/face rules and vestigial field-plate page styles/fixtures. Keep reusable dialog polyfills and unrelated GameScreen CSS. Update stale comments that describe these routes as legacy. No package, lockfile or mobile diff.
- [ ] Extend `e2e/pages/GameShellPage.ts` where needed; do not relax square-board expectations globally. Reuse the pilot helpers in a focused field-plate spec and migrate `2048.spec.ts`, `tetris-challenge.spec.ts`, navigation, play-coverage and score-submit smoke selectors as applicable. Avoid a second parallel copy of the pilot suite.
- [ ] For each route and both 1280×800 / 390×844: await actual fonts and renderer readiness, assert one title and correct kicker, fully visible Start button before scrolling, no document horizontal overflow, correct HUD count, no dock, full play area **and controls** inside viewport. Check playfield aspect and a known interaction target after resize, not just CSS overflow. Confirm no private font request. Exercise phone touch and desktop keyboard independently.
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
- [ ] On a defect, revert the affected vertical slice with its route/controller bindings and restore any shared font assets it needs. For a broad rollback revert the single implementation PR, not the pilot foundation. No migrations or score repair should be necessary.
