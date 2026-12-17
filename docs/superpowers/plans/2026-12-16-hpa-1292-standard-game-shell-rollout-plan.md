# HPA-1292: Standard game shell rollout (16 remaining games) — implementation plan

- **Linear issue:** [HPA-1292 — Move the other 16 shared-screen games to the standard game shell](https://linear.app/cwchanap/issue/HPA-1292/move-the-other-16-shared-screen-games-to-the-standard-game-shell)
- **Design spec:** [2026-12-16-hpa-1292-standard-game-shell-rollout-design.md](../specs/2026-12-16-hpa-1292-standard-game-shell-rollout-design.md)
- **Scope:** Single web PR covering all 16 remaining `GameScreen` games, touch-input additions, 390px overflow fixes, E2E updates, and retirement of `GameScreen` + `@cetus/ui` legacy chrome. Checkpoints below are commits within that single PR. All paths under `src/` and `e2e/` are relative to `apps/web/`.

## Single-PR Implementation Plan

### 1. Baseline Check & Shell Readiness
- [ ] Verify clean baseline on `main`: run `bun run test:run apps/web/src/components/games/standard` and confirm all 7 existing `StandardGameShell` routes pass.
- [ ] Inspect `src/components/games/standard/StandardGameShell.tsx` and `standard-shell.css` for DOM-card boards (`Quick Math`, `Word Scramble`, `Potion Sorter`); if needed, add a minimal `boardFit?: 'aspect' | 'auto'` prop (default `'aspect'`) with a unit test so text/wrapping boards size cleanly without breaking the 7 existing aspect-ratio games.

### 2. Batch 1 — First 8 BaseGame Routes
For each route, update `src/pages/<route>/index.astro` (to `AppLayout` + `GameBar` + `rewardModal` + `signedIn={Boolean(Astro.locals.user)}`), migrate `src/components/islands/games/<Game>Screen.tsx` to `StandardGameShell` + `useGameSheets` + `useRunRecords`, clean up dead chrome DOM queries in `src/lib/games/<game>/initFramework.ts`, and update `<Game>Screen.test.tsx`:

- [ ] **Quick Math** (`/quick-math`, `QuickMathScreen.tsx`): 4-stat HUD (`Score`, `Time`, `Correct`, `Questions` + 60s timer bar); remove in-board `#current-*` counter row; keep `#question`, `#answer-input`, `#submit-answer`; Results (`Questions`, `Correct`, `Accuracy`).
- [ ] **Word Scramble** (`/word-scramble`, `WordScrambleScreen.tsx`): 4-stat HUD (`Score`, `Time`, `Correct`, `Words` + 60s timer bar); remove in-board `#current-*` counters; fix 390px overflow on `#scrambled-word` with responsive font sizing/padding; Results (`Words`, `Correct`, `Speed bonuses`).
- [ ] **Reflex Coin Collection** (`/reflex`, `ReflexScreen.tsx`, `lib/games/reflex/initFramework.ts`): `boardAspect={1}`, `boardMaxPx={520}`; set Pixi canvas `style.width = '100%'; style.height = 'auto'` to fix 390px overflow; 4-stat HUD (`Score`, `Time`, `Coins`, `Accuracy` + 60s timer bar); Results (`Coins`, `Bombs hit`, `Accuracy`).
- [ ] **Evader** (`/evader`, `EvaderScreen.tsx`, `lib/games/evader/initFramework.ts`): `boardAspect={8 / 3}`, `boardMaxPx={800}`; set Pixi canvas `style.width = '100%'; style.height = 'auto'` to fix 390px overflow; move `#dpad` into `DirectionPad` (`dockClassName="std-dock-touch-only"`) calling `game.pressKey`/`releaseKey`; 4-stat HUD (`Score`, `Time`, `Coins`, `Bombs` + 60s timer bar); Results (`Coins`, `Bombs hit`, `Net coins`).
- [ ] **Pattern Pulse** (`/pattern-pulse`, `PatternPulseScreen.tsx`): `boardAspect={1}`, `boardMaxPx={520}`; 4-stat HUD (`Score`, `Time`, `Length`, `Mistakes` + 60s timer bar); keep 2×2 pads + `#pattern-status`; Results (`Rounds`, `Best streak`, `Longest pattern`).
- [ ] **Signal Switch** (`/signal-switch`, `SignalSwitchScreen.tsx`, `lib/games/signal-switch/initFramework.ts`): `boardAspect={20 / 9}`, `boardMaxPx={800}`; move 4 gate buttons (`Lane 1`–`Lane 4`) into `dock` (`hintLast`) calling `game.cycleGate(i)`; 4-stat HUD (`Score`, `Time`, `Integrity`, `Combo` + timer bar); Results (`Safe passes`, `Best combo`, `Lanes opened`).
- [ ] **Rhythm Reactor** (`/rhythm-reactor`, `RhythmReactorScreen.tsx`, `lib/games/rhythm-reactor/initFramework.ts`): `boardAspect={40 / 21}`, `boardMaxPx={800}`; move 4 lane buttons (`D`, `F`, `J`, `K`) into `dock` (`hintLast`) calling `game.hitLane(i)`; 4-stat HUD (`Score`, `Time`, `Combo`, `Stability` + timer bar); Results (`Hits`, `Best combo`, `Accuracy`).
- [ ] **Asteroid Drift** (`/asteroid-drift`, `AsteroidDriftScreen.tsx`, `lib/games/asteroid-drift/initFramework.ts`): `boardAspect={5 / 3}`, `boardMaxPx={800}`; move `#asteroid-drift-dpad` into `DirectionPad` (`dockClassName="std-dock-touch-only"`) calling `game.pressDirection`/`releaseDirection`; 4-stat HUD (`Score`, `Time`, `Orbs`, `Speed` + 90s timer bar); Results (`Survived`, `Orbs`, `Top speed`).

### 3. Batch 2 — Remaining 6 BaseGame Routes + 2 Handle Routes
- [ ] **Path Navigator** (`/path-navigator`, `PathNavigatorScreen.tsx`, `lib/games/path-navigator/initFramework.ts`): `boardAspect={4 / 3}`, `boardMaxPx={800}`; remove hardcoded `width: 800, height: 600` container style and set Pixi canvas `width: 100%; height: auto` to fix 390px overflow; add `DirectionPad` (`dockClassName="std-dock-touch-only"`) stepping `game.updatePlayerPosition(...)` (with hold repeat cleared on release/unmount); fix Help controls text (Arrows / D-pad, removing stale mouse text); 3-stat HUD (`Score`, `Time`, `Level` + 60s timer bar); Results (`Levels cleared`, `Time bonus`, `Time left`).
- [ ] **Potion Sorter** (`/potion-sorter`, `PotionSorterScreen.tsx`, `lib/games/potion-sorter/initFramework.ts`): `SegmentedOption` in Start sheet for `Difficulty` (`Easy` / `Medium` / `Hard` → `game.newGame(difficulty)`); move Undo button (with `data-dead-end` styling) into `dock` (`hintLast`) calling `game.undo()`; 4-stat HUD (`Score`, `Time`, `Moves`, `Undos` + 300s timer bar); Results (`Moves`, `Undos`, `Time left`).
- [ ] **Gravity Flip** (`/gravity-flip`, `GravityFlipScreen.tsx`, `lib/games/gravity-flip/initFramework.ts`): `boardAspect={5 / 2}`, `boardMaxPx={800}`; move Flip gravity button into `dock` (`hintLast`) calling `game.flipGravity()`; 4-stat HUD (`Score`, `Time`, `Stars`, `Distance` + 60s timer bar); Results (`Distance`, `Stars`, `Flips`).
- [ ] **Chromatic Tide** (`/chromatic-tide`, `ChromaticTideScreen.tsx`, `lib/games/chromatic-tide/initFramework.ts`): `boardAspect={1}`, `boardMaxPx={560}`; move 5 color buttons (`Teal`, `Amber`, `Magenta`, `Ice`, `Green`) into `dock` (`hintLast`) calling `game.chooseColor(color)`; 4-stat HUD (`Score`, `Time`, `Moves`, `Captured` + 90s timer bar); Results (`Moves`, `Cells captured`, `Time left`).
- [ ] **Memory Matrix** (`/memory-matrix`, `MemoryMatrixScreen.tsx`): `boardAspect={4 / 3}`, `boardMaxPx={640}`; remove hardcoded `style={{ width: 640, height: 480 }}` to fix 390px overflow; 4-stat HUD (`Score`, `Time`, `Pairs`, `Accuracy` + 60s timer bar); Results (`Pairs found`, `Accuracy`, `Attempts`).
- [ ] **Sudoku** (`/sudoku`, `SudokuScreen.tsx`, `lib/games/sudoku/renderer.ts`, `lib/games/sudoku/initFramework.ts`): `boardAspect={1}`, `boardMaxPx={450}`; remove hardcoded `width: 450, height: 450` on container AND hardcoded `416px` board size in `SudokuRenderer.ts` to fix 390px overflow; `SegmentedOption` in Start sheet for `Difficulty` (`Easy · 40` / `Medium · 30` / `Hard · 20` → `game.newGame(difficulty)`); add 1–9 + Clear touch number pad in `dock` (`hintLast`) calling `game.placeNumber(n)` / `game.clearSelectedCell()`; 3-stat HUD (`Score`, `Time`, `Filled`); Results (`Solved in`, `Difficulty`, `Score`).
- [ ] **Ice Slide** (`/ice-slide`, `IceSlideScreen.tsx`, `lib/games/ice-slide/init.ts`): Handle-based `StandardGameShell` (following `CircuitHackerScreen`, `pausable: false`, `End run` tool + Help/Records non-pausable note); move Mode selector (`Campaign` / `Daily` / `Expedition`, respecting `?mode=`) into Start sheet `SegmentedOption`; move Daily ranking into `RecordsSheet` `children` slot; keep in-board stage-clear / expedition route-choice overlays and expedition undo/reset controls; 4-stat HUD (`Score`, `Level`, `Moves`, `Crystals`); Results (`Levels cleared`, `Moves vs par`, `Crystals`).
- [ ] **Satellite Sync** (`/satellite-sync`, `SatelliteSyncScreen.tsx`, `lib/games/satellite-sync/init.ts`): Handle-based `StandardGameShell` (following `CircuitHackerScreen`, `pausable: false`, `End run` tool + Help/Records non-pausable note); `boardAspect={1}`, `boardMaxPx={520}`; 4-stat HUD (`Score`, `Time`, `Level`, `Combo` + 60s timer bar); Results (`Targets locked`, `Best combo`, `Level reached`).

### 4. Retire `GameScreen` and Legacy `@cetus/ui` Chrome
- [ ] Delete `apps/web/src/components/games/GameScreen.tsx` and `apps/web/src/components/games/wrappers.test.ts`.
- [ ] Delete `packages/ui/src/components/game-{breadcrumb,controls,overlay,stats,title}.tsx` and `packages/ui/src/components/game-{controls,overlay,stats}.test.tsx`.
- [ ] Remove `GameOverlay`, `GameTitle`, `GameBreadcrumb`, `GameStats`, and `GameControls` exports from `packages/ui/src/index.ts`.
- [ ] Update `apps/mobile/__tests__/NativeUiExports.test.tsx`, `apps/mobile/__tests__/NativeUiResolution.test.ts`, `apps/web/src/components/ui/GameBar.test.ts`, and `AGENTS.md` / `CLAUDE.md` to reflect that all 23 web routes use `StandardGameShell` and `GameScreen` is removed.
- [ ] Verify zero remaining imports: `git grep -E 'GameScreen|GameTitle|GameBreadcrumb|GameControls|GameOverlay' -- apps/ packages/`.

### 5. Update E2E Suites & Run Verification
- [ ] Update `e2e/games/all-games-navigation.spec.ts` (all 23 games in `SHELL_GAMES`), `e2e/games/quick-math.spec.ts`, `e2e/user-journey/complete-game-session.spec.ts`, `e2e/pages/GamePage.ts`, `e2e/games/play-coverage.spec.ts`, and `e2e/games/score-submit-smoke.spec.ts` to use `StandardGameShell` selectors (`GameShellPage`, `dialog[data-game-sheet]`, Start/Help/Records/Results sheets).
- [ ] Add a focused shell-geometry & touch-playability E2E spec (extending `GameShellPage`) covering all 16 routes at `1280×800` and `390×844` (including phone touch play-through for Sudoku number pad and Path Navigator D-pad).

## E2E Acceptance Criteria (MCP)

All acceptance checks are automated and executed by the agent (no human QA steps). Because this work is web-only, E2E verification runs on the web platform (`apps/web`).

1. **Static & unit verification (terminal):**
   - `bun run typecheck`
   - `bun run turbo run typecheck`
   - `bun run lint`
   - `bun run format:check`
   - `bun run test:run`
   - `bun run --cwd apps/mobile test` (confirms `@cetus/ui` barrel removal breaks nothing in mobile)
   - `bun run build`
   - `git grep -E 'GameScreen|GameTitle|GameBreadcrumb|GameControls|GameOverlay' -- apps/ packages/` returns zero matches in source files.
2. **Automated Playwright E2E suite (terminal / MCP):**
   - `bun run test:e2e` passes across all updated specs (`all-games-navigation.spec.ts`, `standard-game-shell.spec.ts`, `field-plate-shell.spec.ts`, `play-coverage.spec.ts`, `quick-math.spec.ts`, `score-submit-smoke.spec.ts`, `complete-game-session.spec.ts`, and the new 16-game shell geometry/touch spec).
   - For every one of the 16 routes at both `1280×800` and `390×844`, automated assertions verify:
     - Start button is fully visible inside the viewport without scrolling.
     - Zero horizontal overflow (`document.documentElement.scrollWidth <= document.documentElement.clientWidth`).
     - Board and active dock fit inside the viewport during play.
     - Only GameBar, title row (Help/Records/Pause or End run), HUD (≤ 4 stats, Score first), board, and optional dock are rendered during play (no legacy breadcrumb, uppercase title, or info-card sidebar).
     - Touch playability verified end-to-end on `390×844` with coarse pointer for every game, explicitly exercising Sudoku's 1–9 number pad, Path Navigator's D-pad, Evader/Asteroid Drift's `DirectionPad`, and the dock buttons on Signal Switch, Rhythm Reactor, Gravity Flip, Chromatic Tide, and Potion Sorter.
     - Signed-in score submission persists one score and renders `Score saved` in `ResultsSheet`; guest run shows sign-in prompt and keeps `ResultsSheet` visible.
3. **Visual parity check against Linear mockups (Chrome DevTools / Playwright screenshot MCP):**
   - Against the running local web app (`bun run dev`), capture **32 playing screenshots** (one desktop `1280×800` and one phone `390×844` for each of the 16 games, plus phone Start-sheet captures for games with Start options: Ice Slide, Potion Sorter, Sudoku).
   - Inspect every captured screenshot against `games-batch-1.png`, `games-batch-2.png`, and `per-game-spec-table.png` from HPA-1292 to confirm visual parity (matching HUD stat count/order, timer bar presence, dock placement, board fit, and absence of clipping/overflow) and attach the desktop + phone captures to the implementation PR.
