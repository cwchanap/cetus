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
| 14 2048, /2048 | Score, Best, Next tile | Swipe/keyboard grid; Undo beside the board, not in a touch dock. No Start choice | Highest tile, Moves made, Merges |

Use existing fields, not derived scoring rules: Bejeweled uses movesMade, maxCombo and totalMatches, not the current combo or largestMatch. Feed remaining seconds / 60 to timerFraction. Tetris uses lines, level and maxConsecutiveLineClears. Bubble uses bubblesPopped, largestCombo (the existing Chain metric) and rounded accuracy from game stats. 2048 shows the next existing milestone above maxTile, not a prediction of the next spawn; preserve the terminal fallback and report maxTile, moveCount, mergeCount. Results must reflect the just-ended run, not a newly reset board.

Preserve sound in Pause for all but Bubble Shooter, and the existing per-game controls: ghost/glyph preferences, Bejeweled pace/display, reduced motion where supported and 2048's 0/1/3 undo budget **for the next run**. Keep Help content reachable without the old sidebar. Retain visit history in Records; add Today's commission there only for Tetris, Bejeweled and 2048, preserving sign-in, empty, loading, error and retry behavior. A failed commission request must not suppress the leaderboard or steal focus.

## Ownership and boundaries

The current four routes own a dialog outside the island. Controllers call document selectors against that dialog and each init module also binds buttons by ID. Simply rendering a new Start button with the same ID can start a run twice; keeping the old hidden panel also creates a second focus owner. Remove both dependencies as each route moves.

1. **Astro** follows `apps/web/src/pages/snake/index.astro`: AppLayout with no footer, GameBar in the header, rewardModal, and exactly one existing client:load island with the server-derived signedIn flag. Keep route metadata. Drop the custom notifications slot, legacy overlay observer and page-local modal. Use the single shared notification bridge; no duplicate reward forwarding.
2. **React** owns StandardGameShell, tools, HUD and sheets. As in SnakeScreen, keep a stable `boardHostRef`, dynamic import and one abort lifetime per attempt. Keep the `mount(host, signal)` call and controller-owned DOM. Expose the existing init handle as its awaited return value (previously discarded), not a second host registry or command protocol. On failure or missing handle, show retry. Abort removes board listeners and cleans even a late handle exactly once; the island disposes its session and never installs stale handles.
3. **Session.** Adapt that same handle with `createBaseGameSession(handle.game, projector)` → `useGameSession` → `useGameSheets` and `useRunRecords`. Project only render values, including Hint availability, reusing the prior object when unchanged. Send actions and settings directly to the handle or game. Keep simulation, animation and gesture handling off the React render path. Never remount for HUD updates, sheets or preferences.
4. **Controller and init** keep board wiring, accessibility announcements, keyboard guards, preview canvases, visibility/pagehide behavior and the existing score submitter. Delete ID-bound chrome listeners and DOM writes in init and callbacks with each migration. These routes are the production consumers; no opt-out switch, hidden twin controls or second score writer.
5. **Shared UI** reuses GameSheet and GameSheets. Use StartSheet.option with SegmentedOption for level, PauseSheet children for preferences and an optional Records section before Back. Do not change shared Results actions or the sheet reducer. Keep pilot defaults, focus and order unchanged.

## Run and sheet contract

| Event | Visible result and invariant |
| --- | --- |
| First paint / delayed init | Mandatory Start. No input before readiness. Failed init shows an actionable retry and catalog exit; retry disposes the previous attempt. |
| Start or retry | Apply selected settings once, capture pre-run best, guard repeated activation; enter play only on a successful start. On failure reset partial state and stay actionable. |
| Help / Records from play | Pause once; Back resumes only a still-live run auto-paused by that visit. From Start, Pause or Results return to that origin without starting or resuming. |
| Pause / hide / reward | Reflect actual phase; keep a paused run paused. Preserve persisted pagehide vs teardown. Reward dialog owns focus while visible; no key movement behind any dialog. |
| Finish | Show final Results immediately. Late completion updates save status only, never restarts a game or replaces newer results. Restart / Play again return to Start without silent autoplay. |

**2048 decisions look like Results but are not completions.** Use the same score/stat presentation in a local mandatory GameSheet body in place of PauseSheet while paused. No generic Resume, P shortcut, Escape, backdrop dismissal, Play again, save or New best. Only a finished session gets the terminal Results sheet.

Derive the choice from live active state: unacknowledged win first, then stuck with a legal undo, otherwise none. Track only the acknowledged run ID in the web host, not an edge-triggered React panel or a change to shared game state. Keep the selector pure; pass it state, undo availability and acknowledgment. In the synchronous state-change callback pause before returning if a decision is needed. Waiting for a React effect loses a simultaneous win and no-undo lockout: Game2048.move checks for automatic end immediately after emitting state. Guard re-entry and recompute on acknowledgment even if the paused state itself has not changed.

Keep playing acknowledges that win, then resumes if legal, shows Undo if recoverable or finishes if stuck without undo. Undo rejects paused input, so under a single interaction guard resume and immediately undo once without reopening the decision on the intermediate resume notification. Recheck live state; re-pause on recoverable failure or finish on irrecoverable lockout. Finish takes the existing end path once. Reset starts a fresh decision scope; undo never reopens an acknowledged win.

**Records.** Pass the live game and session result to useRunRecords. Capture the baseline at actual start and call trackPendingSave before replay/reset. Leave provisional results, structured save settlement, bare timer events and stale run rejection to createBaseGameSession. Preserve the existing reward path. Never post from rendering, Records, cancellation or undo.

Use one shared visit hook per mounted game. Upsert finished results by run ID so save settlement cannot add a second entry. Use that history for both Records and guest HUD Best; never substitute it for signed-in startBest, the pre-run baseline or a remote personal record. Show unknown as an em dash. For eligible games use a separate `useRemoteData` request for UserChallengeProgress keyed by game ID and signed-in state, enabled only while signed in with Records open. Reuse its abort, generation and refresh behavior. No commission request for Bubble or guests.

## Fit the whole board, not just the canvas

Add `boardAspect?: number` (width / height, finite positive, default 1) to StandardGameShell. Use it for CSS aspect-ratio and cap width at the minimum of available width, boardMaxPx and **available height × aspect**. In the container path subtract --std-below from 100cqh before multiplying. In the vh/dvh fallback multiply the existing height budget after subtracting bar and --std-chrome for the width cap only. Preserve the height floor, safe areas and visible focus. No new observer or layout mode.

Use the full Tetris well plus side trays as one bounding rectangle; Bubble uses the portrait field alone. Keep both grids square. Reuse the measured `dock` slot for Bubble's preview strip and for the always-visible board action rows (Hint, Undo), not a touch dock or D-pad. Keep them visually attached to the board (order the desktop hint last on these routes), not behind a coarse-pointer media query. Count each row and gap once; keep control hit areas unscaled. Scale the play surface uniformly without changing coordinates or pointer mapping.

Remove the four local headers, repeated sheet/HUD/type rules, local font declarations and now-unused field-plate font binaries after the last consumer. Use Fraunces, Inter and JetBrains Mono from the site. Keep only scoped board styles. A hidden overflow rule is not proof of fit.

## Review evidence

At 1280×800 and 390×844 on every route verify Start is actionable without scrolling, the full board and associated controls fit during play, and no sideways scroll occurs. Inspect real keyboard and pointer/touch paths after opening and closing sheets. Attach **eight playing captures**, desktop and phone for each title, to the implementation PR; assert Start placement independently. Include exact-head test results, pilot regression evidence, and any untested device or auth path. This document is a proposal, not a claim of implementation or visual verification.
