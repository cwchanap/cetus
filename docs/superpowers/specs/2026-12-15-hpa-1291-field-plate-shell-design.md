# HPA-1291: Four controller-owned boards in the standard web shell

[Linear scope and mockups](https://linear.app/cwchanap/issue/HPA-1291/bring-the-4-field-plate-games-onto-the-standard-game-shell) · [Implementation plan](../plans/2026-12-15-hpa-1291-field-plate-shell-plan.md) · [Pilot design](2026-12-04-hpa-1293-standard-game-shell-design.md)

**Decision for review.** Replace the four pages around the boards, not the games underneath. A player should recognize the same bar, sheets and score treatment as Snake, yet still be able to hold a Tetris piece, aim a bubble, request a gem hint or undo a slide in exactly the same place in play. Ship these four together in one web PR. The three pilots landed in [#118](https://github.com/cwchanap/cetus/pull/118) at `1e4b40cb`; HPA-1293 is Done. This slice neither needs nor retires the other 16 games' GameScreen (HPA-1292). No mobile, dependency, rule, scoring, save schema, auth or reward protocol changes.

## What a player sees

Follow Linear's **field-plate-games.png** for board composition and the landed pilots for shared behavior. Use the catalog ID to derive the kicker, not a second table of zones. Replace “Pl.”, Method and Field log with the real catalog number, Help and Records. Use one game bar, one title row with Help / Records / Pause, one HUD (Score first), one persistent board and one game dialog. No touch dock on any of these four. Keep direct board interactions on phones and a single desktop controls hint. Start has three short rules, a visible primary action and the existing route back to the catalog.

| Page | HUD in order | Board and choices | Results below score |
| --- | --- | --- | --- |
| 01 Bejeweled, /bejeweled | Score, Time, Moves, Best chain | 60-second bar; keep Hint by grid, disabled during resolution; retain tap, drag and keyboard selection | Moves made, Best chain, Matches cleared |
| 10 Tetris Challenge, /tetris | Score, Lines, Level, Best | Starting level 1 / 5 / 10 in Start; Next and Hold alongside the well, not below the fold; keep touch gestures | Lines cleared, Level reached, Longest clear streak |
| 11 Bubble Shooter, /bubble-shooter | Score, Released, Chain, Best | Keep aim/fire surface, in-hand and next previews and end action together. Do not add settings | Orbs released, Largest chain, Accuracy |
| 14 2048, /2048 | Score, Best, Next tile | Swipe/keyboard grid; Undo beside the board, not in a dock. No Start choice | Highest tile, Moves made, Merges |

Use existing fields, not derived scoring rules: Bejeweled uses movesMade, maxCombo and totalMatches, not the current combo or largestMatch. Feed remaining seconds / 60 to timerFraction. Tetris uses lines, level and maxConsecutiveLineClears. Bubble uses bubblesPopped, largestCombo (the existing Chain metric) and rounded accuracy from game stats. 2048 shows the next existing milestone above maxTile, not a prediction of the next spawn; preserve the terminal fallback and report maxTile, moveCount, mergeCount. Results must reflect the just-ended run, not a newly reset board.

Preserve sound in Pause for all but Bubble Shooter, and the existing per-game controls: ghost/glyph preferences, Bejeweled pace/display, reduced motion where supported and 2048's 0/1/3 undo budget **for the next run**. Keep Help content reachable without the old sidebar. Retain visit history in Records; add Today's commission there only for Tetris, Bejeweled and 2048, preserving sign-in, empty, loading, error and retry behavior. A failed commission request must not suppress the leaderboard or steal focus.

## Ownership and boundaries

The current four routes own a dialog outside the island. Controllers call document selectors against that dialog and each init module also binds buttons by ID. Simply rendering a new Start button with the same ID can start a run twice; keeping the old hidden panel also creates a second focus owner. Remove both dependencies as each route moves.

1. **Astro** follows `apps/web/src/pages/snake/index.astro`: AppLayout with no footer, GameBar in the header, rewardModal, and exactly one existing client:load island with the server-derived signedIn flag. Keep route metadata. Drop the custom notifications slot, legacy overlay observer and page-local modal. Use the single shared notification bridge; no duplicate reward forwarding.
2. **React** owns StandardGameShell, tools, HUD, sheets and a stable, opaque board subtree. Keep each screen's dynamic import, `mount(host, signal)` call and abort lifetime. Pass a narrow, per-host controller bridge via a ref-backed host binding established before mount, cleared on abort (no global command bus). The controller publishes readiness/error, phase, changed HUD values, current settings and result transitions; React sends typed commands through that binding. Keep per-frame simulation, input and canvas work out of React. Never remount on an HUD tick, sheet change or preference change. Ignore stale publications after unmount; clean up a renderer that resolves late.
3. **Controller and init** keep the existing game, renderer, board elements, run methods, keyboard/pointer handlers and score submitter. Remove obsolete field-sheet reads, generic chrome writes and document button binding on this path, including direct writes to score/start/end elements in init callbacks. Preserve board-only wiring, keyboard guards, preview canvases, accessibility announcements and the current cleanup path. Audit remaining callers before deleting shared init behavior; if still needed, explicitly opt these controllers out rather than hiding duplicate controls. No second session, game instance or score writer.
4. **Shared UI** reuses GameSheet, useGameSheets and GameSheets. Use StartSheet.option with SegmentedOption for level; PauseSheet children for existing preferences. Add an optional Records section for visit history/commission and an explicit alternate action area for nonterminal 2048 Results if needed. Default content, button order, keyboard behavior and geometry of all three pilots remain unchanged. Keep game-specific labels, settings and state out of the shared reducer.

## Run and sheet contract

| Event | Visible result and invariant |
| --- | --- |
| First paint / delayed init | Mandatory Start. No input before readiness. Failed init shows an actionable retry and catalog exit; retry disposes the previous attempt. |
| Start or retry | Apply selected settings once, capture pre-run best, guard repeated activation; enter play only on a successful start. On failure reset partial state and stay actionable. |
| Help / Records from play | Pause once; Back resumes only a still-live run auto-paused by that visit. From Start, Pause or Results return to that origin without starting or resuming. |
| Pause / hide / reward | Reflect actual phase; keep a paused run paused. Preserve persisted pagehide vs teardown. Reward dialog owns focus while visible; no key movement behind any dialog. |
| Finish | Show final Results immediately. Late completion updates save status only, never restarts a game or replaces newer results. Restart / Play again return to Start without silent autoplay. |

**2048 has two nonterminal decisions.** Treat the win and recoverable stuck panels as mandatory Results presentations over a paused game, not as a finished session. Keep a local decision discriminant; render it in the same dialog instead of Pause. Suppress Escape, P and backdrop resume while deciding. At first win offer Keep playing or Finish. If also stuck, Keep playing goes to the undo choice when possible, otherwise finish. At recoverable stuck offer Undo or Finish. A successful undo resumes that run; never spend two undos from one action or leave a stuck board running after a rejected undo. With no legal undo use the existing end path. Only actual completion submits and updates history. Clear the decision on reset/finish; do not leak the generic Play again or New best row into provisional results.

**Records and races.** Reuse useRunRecords with the existing live game and a projected result. Capture the baseline at actual start, show unknown as an em dash, keep guest visit best distinct from remote personal best, and retain the standard save-status/record treatment. BaseGame calls onEnd before save settlement; only the matching structured end payload (runId + save) may settle that UI. Ignore bare timer events. A late save can refresh records and deliver its earned rewards through the existing path, but cannot override the current run. Never post on rendering a sheet, opening Records, cancelling or undoing.

## Fit the whole board, not just the canvas

StandardGameShell currently assumes a square host. Preserve that default. Provide an opt-in board layout class or equivalent CSS hook for these composite boards. Use the existing stage measurement (including hint reserve and non-container fallback) to bound an inner play area by **both** available width and height. Reserve fixed controls and gaps first. For Tetris fit well and preview column together; for Bubble fit the portrait field above its preview strip; fit square grids above the Hint or Undo row. Scale visuals uniformly without altering logical coordinates, game speed or pointer mapping. Do not shrink control hit areas with a transform. Keep natural size caps, safe-area padding, visible focus and menu access. Avoid a second viewport observer if the shell measurements suffice.

Remove the four local headers, repeated sheet/HUD/type rules, local font declarations and now-unused field-plate font binaries after the last consumer. Use Fraunces, Inter and JetBrains Mono from the site. Keep only scoped board styles. A hidden overflow rule is not proof of fit.

## Review evidence

At 1280×800 and 390×844 on every route verify Start is actionable without scrolling, the full board and associated controls fit during play, and no sideways scroll occurs. Inspect real keyboard and pointer/touch paths after opening and closing sheets. Attach **eight playing captures**, desktop and phone for each title, to the implementation PR; assert Start placement independently. Include exact-head test results, pilot regression evidence, and any untested device or auth path. This document is a proposal, not a claim of implementation or visual verification.
