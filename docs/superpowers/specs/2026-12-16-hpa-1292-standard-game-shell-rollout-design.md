# HPA-1292: Move the remaining 16 shared-screen games to the standard game shell

## Ticket Reference

- **Linear issue:** [HPA-1292 — Move the other 16 shared-screen games to the standard game shell](https://linear.app/cwchanap/issue/HPA-1292/move-the-other-16-shared-screen-games-to-the-standard-game-shell)
- **Implementation plan:** [2026-12-16-hpa-1292-standard-game-shell-rollout-plan.md](../plans/2026-12-16-hpa-1292-standard-game-shell-rollout-plan.md)
- **Prior shell specs:** [HPA-1293 pilot design](2026-12-04-hpa-1293-standard-game-shell-design.md) · [HPA-1291 field-plate design](2026-12-15-hpa-1291-field-plate-shell-design.md)
- **Reference mockups (attached on HPA-1292):** `games-batch-1.png`, `games-batch-2.png`, `per-game-spec-table.png` (where text and mockups differ, ticket text wins).

## Goal and Scope

### Problem

Seven web games already run on `StandardGameShell` (the 3 HPA-1293 pilots: Snake, Mine Grid, Circuit Hacker; and the 4 HPA-1291 field-plate games: Bejeweled, Tetris Challenge, Bubble Shooter, 2048). The remaining 16 web games still use the legacy `GameScreen` layout with uppercase titles, breadcrumbs, info-card sidebars, inconsistent overlays, missing phone touch inputs (Sudoku, Path Navigator), and horizontal overflow on 390px viewports.

### In-Scope Deliverables

1. Migrate all 16 remaining `GameScreen` routes to `StandardGameShell` (`apps/web/src/components/games/standard/`) in one web PR:
   - **Batch 1:** Quick Math, Word Scramble, Reflex Coin Collection, Evader, Pattern Pulse, Signal Switch, Rhythm Reactor, Asteroid Drift
   - **Batch 2:** Path Navigator, Ice Slide, Potion Sorter, Gravity Flip, Chromatic Tide, Memory Matrix, Sudoku, Satellite Sync
2. Fold each game's sidebar cards (rules, scoring, controls, tips, session stats) into its `HelpSheet` (3 collapsible sections: Rules, Scoring, Controls) and its end-of-game panel into `ResultsSheet` (score + 3 stats + uniform `RecordLine` + `SaveStatusLine`).
3. Close every phone touch gap using the shell's `dock` slot:
   - **Sudoku:** add a compact 1–9 + Clear touch number pad in the dock calling `game.placeNumber(n)` / `game.clearSelectedCell()`.
   - **Path Navigator:** reuse `DirectionPad` in the dock calling `game.updatePlayerPosition(...)` and correct its Help copy (arrow keys / D-pad, not mouse).
   - **Evader, Asteroid Drift, Signal Switch, Rhythm Reactor, Gravity Flip, Chromatic Tide, Potion Sorter:** move existing on-screen buttons (D-pad, thrust pad, lane gates, rhythm lanes, flip button, color buttons, Undo) into the shell's `dock` slot.
4. Fix phone (390×844) horizontal overflow on **Evader, Path Navigator, Memory Matrix, Reflex, Sudoku, and Word Scramble**, and ensure every board fits its viewport at both 1280×800 and 390×844 using `boardAspect` / `boardMaxPx`.
5. Retire and delete `GameScreen` (`apps/web/src/components/games/GameScreen.tsx`) and the 5 legacy chrome components in `@cetus/ui` (`GameTitle`, `GameStats`, `GameControls`, `GameOverlay`, `GameBreadcrumb`) once no game imports them.

### Explicit Non-Goals

- **No pause added to non-pausable games:** Ice Slide and Satellite Sync remain non-pausable (`capabilities.pausable = false`), matching Circuit Hacker's pilot pattern (Help/Records show a non-pausable note; manual stop stays a title-row `End run` tool).
- **Web only:** no mobile app screens or native renderer changes (only remove deleted `@cetus/ui` web-chrome assertions from mobile's barrel-export tests).
- **No changes to the 4 field-plate games or Circuit Hacker** (Bejeweled, Tetris Challenge, Bubble Shooter, 2048, Circuit Hacker). Snake and Mine Grid are refactored only to consume the extracted `useBaseGameScreen` hook and `ShellTools` component (behavior unchanged, verified by Snake's existing 59 tests).
- **No rule, scoring, auth, save-schema, or reward-protocol changes.**
- **No backward-compatibility shims or feature flags:** legacy `GameScreen` and old `@cetus/ui` chrome are deleted outright; no dual-shell toggles or fallback DOM IDs for retired sidebars/overlays.
- **No config-driven screen wrapper or speculative abstractions:** extract only the proven game-agnostic `BaseGame` lifecycle (`useBaseGameScreen`) and toolbar icons (`ShellTools`); keep dock JSX inline per island and reuse `StandardGameShell`, `GameSheet`, `GameSheets`, `DirectionPad`, `useGameSession`, `useGameSheets`, and `useRunRecords` directly.

## Architecture and Design Spec

### Modularity and Ownership Boundaries (KISS / YAGNI)

Every migrated route follows a clean two-layer boundary — a shared `BaseGame` lifecycle hook for the 14 `BaseGame` routes (plus Snake and Mine Grid), and the `CircuitHackerScreen` handle pattern for the 2 handle-based routes (Ice Slide and Satellite Sync):

1. **Shared `BaseGame` screen primitives (`apps/web/src/components/games/standard/`):**
   - **`useBaseGameScreen` hook:** extracts the game-agnostic lifecycle currently duplicated between `SnakeScreen` and `MineGridScreen` (mount effect + retry counter, debug handle + `getResult`, `useGameSheets` + `useRunRecords`, S2 accepted-start guard, `handleStart` / `handleRestart` / `handleEndGame`). Returns `boardRef`, `snapshot`, `actions`, `capabilities`, `game`, sheet `state`/`send`, `records`, `initError`, `startError`, `retryInit`, `handleStart`, `handleRestart`, and `handleEndGame`.
   - **`ShellTools` component:** renders the Help, Records, and Pause title-row icon buttons.
   - Move Snake and Mine Grid onto `useBaseGameScreen` + `ShellTools` first (keeping Snake's 59 tests green) and move the shared lifecycle tests into `useBaseGameScreen.test.tsx`. Leave the 4 controller-owned screens and 3 handle screens untouched.
2. **Astro page (`apps/web/src/pages/<route>/index.astro`):**
   - Renders `<AppLayout includeFooter={false} rewardModal>` with `<GameBar slot="header" />` and `<XScreen client:load signedIn={Boolean(Astro.locals.user)} />` (Ice Slide keeps passing `initialMode` parsed from `?mode=`).
   - Removes legacy page-scoped `<style>` blocks that only hid/styled old sidebar cards or D-pads, keeping only minimal scoped styles needed by the game board itself.
3. **React island (`apps/web/src/components/islands/games/<Game>Screen.tsx`):**
   - **14 BaseGame screens:** call `useBaseGameScreen` and render `StandardGameShell` + `ShellTools` + per-game projector, HUD (max 4 items, Score first), optional `timerFraction`, desktop `hint`, optional inline `dock`, Help sections, and Results stats. No config-driven `GameScreen` wrapper.
   - **2 Handle screens (Ice Slide, Satellite Sync):** follow `CircuitHackerScreen` directly via `createHandleSession` + a `GameEventEmitter` `RunRecordsBridge`, with `capabilities: { pausable: false, resettable: false }`.
4. **Initializers and renderers (`apps/web/src/lib/games/<game>/`):**
   - Keep simulation, PixiJS/DOM board rendering, keyboard/pointer handlers, and score submission intact.
   - **Modal keyboard guard (11 named sites):** apply `isGameKeyBlocked` (`apps/web/src/lib/keyboard.ts`) before gameplay `keydown` handling so open Help, Records, Pause, Results, or reward dialogs never leak movement, locks, or `P`-resume; keep `keyup` / release cleanup active so held inputs cannot stick:
     - *Replace `isEditableTarget` with `isGameKeyBlocked` (6):* `pattern-pulse/initFramework.ts`, `signal-switch/initFramework.ts`, `rhythm-reactor/initFramework.ts`, `asteroid-drift/initFramework.ts`, `gravity-flip/initFramework.ts`, `chromatic-tide/initFramework.ts`.
     - *Add `isGameKeyBlocked` to unguarded document/window keydown listeners (5):* `evader/initFramework.ts`, `path-navigator/initFramework.ts`, `sudoku/initFramework.ts`, `ice-slide/init.ts`, `satellite-sync/init.ts`.
     - *Already covered by modal focus containment (2):* Word Scramble (`#answer-input`) and Memory Matrix (card elements).
   - Delete dead DOM writes/listeners targeting retired `GameScreen` chrome (e.g. legacy `#stop-btn`, `#coins-collected` sidebar nodes, `#current-questions` in-board counter strips, `#easy-btn` sidebar difficulty buttons) rather than guarding them with legacy fallbacks.
   - Where React now renders dock buttons (e.g. Sudoku number pad, Path Navigator D-pad, Evader/Asteroid Drift `DirectionPad`, Signal Switch gates, Rhythm Reactor lanes, Gravity Flip button, Chromatic Tide colors, Potion Sorter Undo), call the game instance methods directly (`game.pressKey`, `game.pressDirection`, `game.cycleGate`, `game.hitLane`, `game.flipGravity`, `game.chooseColor`, `game.undo`, `game.placeNumber`, `game.clearSelectedCell`, `game.updatePlayerPosition`) instead of querying DOM buttons from `initFramework.ts`.

### Per-Game Shell Specification

All 16 routes follow the ticket's per-game spec table:

| Game | Route | Session | HUD (max 4, Score first) | Timer bar | Start option | Dock (`dockClassName`) | Results (3 stats) | Board aspect & key migration note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| N°02 Quick Math | `/quick-math` | BaseGame | Score, Time, Correct, Questions | Yes (60s) | — | — | Questions, Correct, Accuracy | DOM card; remove in-board counters (`#current-*`), keep `#question`, `#answer-input`, `#submit-answer` |
| N°03 Word Scramble | `/word-scramble` | BaseGame | Score, Time, Correct, Words | Yes (60s) | — | — | Words, Correct, Speed bonuses | DOM card; remove in-board counters; make `#scrambled-word` responsive (`clamp(...)`) to fix 390px overflow |
| N°04 Reflex Coin Collection | `/reflex` | BaseGame | Score, Time, Coins, Accuracy | Yes (60s) | — | — | Coins, Bombs hit, Accuracy | `boardAspect={1}`, `boardMaxPx={520}`; set Pixi canvas `width: 100%; height: auto` to fix 390px overflow |
| N°05 Evader | `/evader` | BaseGame | Score, Time, Coins, Bombs | Yes (60s) | — | `DirectionPad` (`std-dock-touch-only`) | Coins, Bombs hit, Net coins | `boardAspect={8 / 3}`, `boardMaxPx={800}`; set Pixi canvas `width: 100%; height: auto` to fix 390px overflow |
| N°06 Pattern Pulse | `/pattern-pulse` | BaseGame | Score, Time, Length, Mistakes | Yes (60s) | — | — | Rounds, Best streak, Longest pattern | `boardAspect={1}`, `boardMaxPx={520}`; keep 2×2 pads + compact `#pattern-status` |
| N°07 Signal Switch | `/signal-switch` | BaseGame | Score, Time, Integrity, Combo | Yes | — | 4 gate buttons (Lane 1–4, always visible, `hintLast`) | Safe passes, Best combo, Lanes opened | `boardAspect={20 / 9}`, `boardMaxPx={800}`; call `game.cycleGate(i)` directly from dock |
| N°08 Rhythm Reactor | `/rhythm-reactor` | BaseGame | Score, Time, Combo, Stability | Yes | — | 4 lane buttons (D, F, J, K, always visible, `hintLast`) | Hits, Best combo, Accuracy | `boardAspect={40 / 21}`, `boardMaxPx={800}`; call `game.hitLane(i)` directly from dock |
| N°09 Asteroid Drift | `/asteroid-drift` | BaseGame | Score, Time, Orbs, Speed | Yes (90s) | — | `DirectionPad` (`std-dock-touch-only`) | Survived, Orbs, Top speed | `boardAspect={5 / 3}`, `boardMaxPx={800}`; wire `onPress`/`onRelease` to `game.pressDirection`/`releaseDirection`; track per-run `maxSpeed` peak for Results (`Top speed`) without changing scoring or wire payload |
| N°12 Path Navigator | `/path-navigator` | BaseGame | Score, Time, Level | Yes (60s) | — | `DirectionPad` (`std-dock-touch-only`) | Levels cleared, Time bonus, Time left | `boardAspect={4 / 3}`, `boardMaxPx={800}`; remove fixed `800×600` inline container size, set canvas `100%/auto`, reuse 25px clamped cardinal step for keyboard + D-pad, fix Help text (arrows/D-pad, not mouse) |
| N°16 Ice Slide | `/ice-slide` | Handle (no pause) | Score, Level, Moves, Crystals | — | Mode: Campaign / Daily / Expedition (`SegmentedOption`) | — | Levels cleared, Moves vs par, Crystals | Square-ish dynamic board; mount from `boardRef` alone (decoupled from Records); Daily ranking owned by `RecordsSheet` `children` slot; distinguish same-run `playAgain()` vs fresh `start(mode)` on Start return; keep in-board stage-clear & expedition route-choice overlays and expedition Undo/Reset controls |
| N°17 Potion Sorter | `/potion-sorter` | BaseGame | Score, Time, Moves, Undos | Yes (active preset: 180s / 300s / 480s) | Difficulty: Easy / Medium / Hard (`SegmentedOption`) | Undo button (always visible, `hintLast`, preserves `data-dead-end`) | Moves, Undos, Time left | Flexible wrapping tube board; divide `timeRemaining` by active preset duration; call `game.newGame(difficulty)` on Start and `game.undo()` from dock |
| N°18 Gravity Flip | `/gravity-flip` | BaseGame | Score, Time, Stars, Distance | Yes (60s) | — | Flip gravity button (always visible, `hintLast`) | Distance, Stars, Flips | `boardAspect={5 / 2}`, `boardMaxPx={800}`; call `game.flipGravity()` directly from dock |
| N°19 Chromatic Tide | `/chromatic-tide` | BaseGame | Score, Time, Moves, Captured | Yes (90s) | — | 5 color buttons (Teal, Amber, Magenta, Ice, Green, always visible, `hintLast`) | Moves, Cells captured, Time left | `boardAspect={1}`, `boardMaxPx={560}`; call `game.chooseColor(c)` directly from dock |
| N°20 Memory Matrix | `/memory-matrix` | BaseGame | Score, Time, Pairs, Accuracy | Yes (60s) | — | — | Pairs found, Accuracy, Attempts | `boardAspect={4 / 3}`, `boardMaxPx={640}`; remove fixed `640×480` inline style to fix 390px overflow |
| N°21 Sudoku | `/sudoku` | BaseGame | Score, Time, Filled | — (elapsed clock) | Difficulty: Easy · 40 / Medium · 30 / Hard · 20 (`SegmentedOption`) | 1–9 + Clear number pad (`std-dock-touch-only`) | Solved in, Difficulty, Score | `boardAspect={1}`, `boardMaxPx={450}`; remove fixed `450px` container AND `416px` inline board size in `SudokuRenderer.ts` to fix 390px overflow |
| N°22 Satellite Sync | `/satellite-sync` | Handle (no pause) | Score, Time, Level, Combo | Yes (active level `timeBudget`) | — | — | Targets locked, Best combo, Level reached | `boardAspect={1}`, `boardMaxPx={520}`; non-pausable (`End run` tool + Help/Records note); divide `timeRemaining` by current level's `timeBudget` |

### Key Design Decisions & Trade-offs

1. **Reuse `DirectionPad` for Evader, Asteroid Drift, and Path Navigator:**
   - `DirectionPad` already implements pointer-capture holds, release-on-cancel/blur/disable, and `data-game-key-passthrough`.
   - Evader maps `onPress`/`onRelease` to `game.pressKey(dir, 'touch')` / `releaseKey`.
   - Asteroid Drift maps `onPress`/`onRelease` to `game.pressDirection(dir, 'touch')` / `releaseDirection`.
   - Path Navigator steps the player (`±25px`, matching keyboard arrows) on `onPress` and **repeats on an interval while held**, cleared in `onRelease` (`DirectionPad` already releases on cancel, blur, disable, and unmount) via `game.updatePlayerPosition(...)` so phones can clear the 27–55 cardinal steps per level smoothly without modifying `PathNavigatorGame` rules.
2. **Minimal new shared component — only where needed:**
   - Do **not** build a generic dock factory or config-driven `GameScreen` replacement. Extract only `useBaseGameScreen` + `ShellTools` for the shared `BaseGame` lifecycle; keep each game's bespoke dock (4 gate buttons, 4 rhythm lanes, 1 flip button, 5 color swatches, 1 undo button, Sudoku 1–9 + Clear `std-dock-touch-only` pad) as small inline JSX inside its `*Screen.tsx` island using `.std-dock` styling.
   - Keep `StandardGameShell` unchanged unless a real DOM-card board (Quick Math, Word Scramble, Potion Sorter) actually clips inside `.std-board-host` (`overflow: hidden` in `standard-shell.css`); only if clipping occurs, add a minimal `boardFit?: 'aspect' | 'auto'` prop (default `'aspect'`) so the 7 existing aspect-ratio games remain untouched.
3. **Live timer budgets & display-only stats (`Asteroid Drift`, `Word Scramble`, `Path Navigator`):**
   - Divide `timerFraction` by the **active** budget (`MineGridScreen.tsx` pattern): Potion Sorter uses the selected preset's duration (`180` / `300` / `480`s from `POTION_SORTER_PRESETS`); Satellite Sync uses the current level's `timeBudget` (`SATELLITE_SYNC_LEVELS[index].timeBudget`). Sudoku keeps its elapsed clock with no countdown timer bar.
   - Three Results stats need display-only counters tracked in `packages/games` (reset on replay, scoring and score wire payloads unchanged):
     - **Asteroid Drift** (`AsteroidDriftGame.ts`): track per-run `maxSpeed` peak during movement and expose it on `AsteroidDriftStats` for Results (`Top speed`).
     - **Word Scramble** (`WordScrambleGame.ts`): track `speedBonuses` count next to the inline `<3s`/`<5s` speed-bonus `addScore` check and expose it on `WordScrambleStats` for Results (`Speed bonuses`).
     - **Path Navigator** (`PathNavigatorGame.ts`): track `timeBonusTotal` next to `addScore(currentLevel.basePoints + timeBonus, ...)` in `completeLevel()` and expose it on `PathNavigatorStats` for Results (`Time bonus`).
4. **Ice Slide initialization, Daily Records, and replay identity:**
   - **Decouple startup from Records:** `IceSlideScreen.tsx` currently aborts initialization if any leaderboard ref is absent, whereas `StartSheet` and `RecordsSheet` mount mutually exclusively. Mount `initializeIceSlide` from `boardRef` alone so Start works in every mode.
   - **Records-owned Daily leaderboard:** Render the Daily leaderboard inside `RecordsSheet`'s `children` slot (`GameSheets.tsx`), letting that child component own `createDailyLeaderboardController`, load the active or selected competition key on mount, and call `hide()` on cleanup.
   - **Preserve replay identity:** Keep mode selection in `StartSheet`'s `option` slot (`Campaign` / `Daily` / `Expedition`, respecting `?mode=`). After returning to Start from a finished run, distinguish same-run `playAgain()` (retry the same Daily date or Expedition seed) from fresh `start(mode)` (New Expedition or Change Mode) so Daily rollover, Retry Seed, New Expedition, and Change Mode flows stay intact.
5. **Separate finishing a run from submitting a score (Ice Slide & Satellite Sync):**
   - Handle-based games have outcomes that intentionally skip score submission: Ice Slide Daily early stops never submit and zero-point handle saves return without callbacks (`iceSlideScoreSubmission`, `scoreService.ts`); Satellite Sync's manual stop (`stop()`) returns to `idle` without firing an end callback.
   - Never wait for save settlement on skipped paths:
     - Satellite Sync manual stop returns directly to `idle` (Start sheet) with no POST.
     - Ice Slide non-posting completions (e.g. Daily stop or zero-point finish) render local `ResultsSheet` with `saveStatus: undefined` (no save-status line, zero POSTs).
     - Eligible runs extend the existing initializer callbacks with `CircuitHackerScreen`'s run-token, `pending` → `saved` / `unconfirmed` settlement, and stale-settlement handling (a delayed response after replay refreshes Records without replacing the new run; save failures stay inline in Results).
6. **Clean retirement of `GameScreen` and `@cetus/ui` legacy chrome:**
   - Delete `apps/web/src/components/games/GameScreen.tsx`, `apps/web/src/components/games/wrappers.test.ts`, and `packages/ui/src/components/game-{breadcrumb,controls,overlay,stats,title}.tsx` (+ their tests).
   - Remove all 5 chrome exports (`GameTitle`, `GameStats`, `GameControls`, `GameOverlay`, `GameBreadcrumb`) from `packages/ui/src/index.ts` and drop their references from `apps/mobile/__tests__/NativeUiExports.test.tsx` and `apps/mobile/__tests__/NativeUiResolution.test.ts`.
   - Update `CLAUDE.md` (which `AGENTS.md` symlinks to) to reflect that all 23 web routes run on `StandardGameShell` and `GameScreen` is retired.
