# HPA-1292 — Task 11 fix round 2, R26 extension (Satellite Sync keyboard trap)

## Fix round 2 (R26 extension)

### Diagnosis (Step 1 — instrumented Chromium run, instrumentation removed after)

Reproduced first: with `play-coverage.spec.ts:1917` `.focus()` removed, the Satellite Sync journey FAILS
(`expect.poll(lockedState).toBe(true)` times out; Help is visible again after the post-close Enter —
the player is trapped re-opening Help).

Temporary console instrumentation in `GameSheet.tsx` (native `close` handler, open-layout-effect close
branch) + `StandardGameShell.tsx` (`SHEET_CONFIRMED_CLOSE_EVENT` handler) + a throwaway spec with
document-level focusin/focusout logging. Recorded sequences (two runs):

Run A (no keypresses after close; 500ms settle):
```
t=5244 focusin  BUTTON(Got it)            ← click
t=5256 focusout BUTTON(Got it)            ← sheet content cleared, focused node unmounts
t=5261 focusin  BUTTON#.(no id/class)     ← Help TOOL button: Chromium's native restore
[DIAG sheetLayoutEffect-close-branch] open=false dialog.open=true   → dialog.close()
[DIAG gameSheet-native-close]        t=5299 active=BUTTON#.           ← native close = LATER task
[DIAG shell-confirmed-close]         t=5300 phase=running             ← phase truthful → host branch
[DIAG shell-after-host-focus]        active=DIV.std-board-host        ← host wins (late, ~40ms)
FINAL after 500ms: DIV#game-board.std-board-host
```

Run B (exact E2E journey — q/Enter pressed while Help open, then immediate q/Enter after close):
```
t=5111 focusin H2 (Help heading; Help open)
t=5511 focusin BUTTON(Got it) → t=5516 focusout (content cleared)
t=5521 focusin BUTTON#.                    ← native restore to the Help TOOL at close() time
[DIAG sheetLayoutEffect-close-branch] open=false dialog.open=true → dialog.close()
t=5578 focusout BUTTON#. → t=5583 focusin H2   ← Enter RE-OPENED Help (tool owns Enter, R25)
NO [DIAG gameSheet-native-close] and NO [DIAG shell-confirmed-close] for this close AT ALL
HELP-VISIBLE-AFTER-ENTER: true ; final lockedState=false
```

**Root cause — ruling candidate (b), Chromium-specific, worse than stated:** `dialog.close()`
synchronously removes `open` and restores focus to the opener (the Help tool button), but Chromium fires
the native `close` event as a QUEUED TASK ~2 frames later. GameSheet's confirmed-close dispatch — and
therefore the shell's host focus — rode that late event. In the window, focus sits on the Help tool;
the immediate `Enter` re-activates it (R25: tools own their Enter) and re-opens Help. Once Help reopens,
the queued close event is swallowed by GameSheet's slipped-Escape reopen guard — the shell never even
got its late chance (Run B: zero confirmed-close logs).

- Candidate (a) RULED OUT: `phaseRef.current` was `'running'` at confirmed-close time in every run —
  the handle screen's `phase` is truthful while Help is open (nonpausable → no pause, snapshot.status
  stays `running`).
- Candidate (c) RULED OUT: `SatelliteSyncScreen` passes no `onClosed` to `GameSheet`.

### Change (Step 2 — smallest root-cause fix, `GameSheet.tsx` only)

The prop-driven close (the open-layout-effect branch where `open=false` and `dialog.open`) now reports
the confirmed close SYNCHRONOUSLY, right after `dialog.close()` — i.e. after Chromium's in-close restore
and before any queued task or user keypress. A `confirmedCloseSyncRef` flag dedupes the later native
`close` event (single `onClosed` + single `SHEET_CONFIRMED_CLOSE_EVENT` in both engines; in jsdom the
stubbed `close()` fires `close` synchronously, the handler sees the flag and skips, and the report below
is the single one). Browser-initiated closes (slipped Escape, C5 re-entry) keep the existing native-close
paths unchanged. No changes to `DirectionPad.tsx`, `keyboard.ts`, or any game initializer. Task 2
(QuickMath/WordScramble native-close listener + microtask → `#answer-input`) is untouched and keeps
winning: its input focus still lands after the shell's host focus.

### RED/GREEN (Step 3)

- RED (pre-fix, E2E): `play-coverage.spec.ts` Satellite Sync journey with the `.focus()` hack removed →
  **1 failed** (`Expected: true, Received: false`, Help re-opened).
- GREEN (post-fix):
  - New unit test `GameSheet.test.tsx` → "returns board focus synchronously on the prop-driven close,
    over Chromium's restore-inside-close (R26)": opener-focused → sheet open → a native-close listener
    re-focuses the opener (simulating Chromium's restore inside close()) → prop close → board host has
    focus, opener does not; a later stray native close still leaves the host focused. (Candidate (a)
    simulation N/A — phase proven truthful, see diagnosis.)
  - E2E: Satellite Sync journey passes with **no programmatic focus** anywhere (hack deleted at
    `play-coverage.spec.ts:1917`).

### Commands + output

| Command | Result |
| --- | --- |
| `bun run test:run apps/web/src/components/games/standard` | `Test Files 13 passed (13) · Tests 333 passed (333)` |
| `bun run typecheck` | `Result (392 files): 0 errors, 0 warnings` |
| `bun run --cwd apps/web test:e2e e2e/games/play-coverage.spec.ts --project=chromium --grep "target-lock keys are blocked"` | `1 passed (51.4s)` — Satellite Sync journey, no `.focus()` |
| `bun run --cwd apps/web test:e2e games/quick-math.spec.ts --project=chromium` | `2 passed (50.9s)` |
| `bun run --cwd apps/web test:e2e games/play-coverage.spec.ts --project=chromium --grep "Satellite Sync\|Gravity Flip\|Sudoku\|Word Scramble"` | `7 passed (1.3m)` |
| `bun run --cwd apps/web test:e2e games/standard-game-shell.spec.ts --project=chromium` | `54 passed (4.1m)` (extra coverage: shell sheet-focus contract) |
| `bunx eslint` on the 4 touched files | `0 errors` (pre-existing warnings only; GameSheet.test.tsx clean) |

Instrumentation fully removed; throwaway diag spec deleted; `StandardGameShell.tsx` byte-identical to
HEAD (not in the commit).
