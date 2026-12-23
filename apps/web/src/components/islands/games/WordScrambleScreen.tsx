import { useEffect, useInsertionEffect, useRef, type ReactNode } from 'react'
import type { GameSessionSnapshot } from '@cetus/app-core'
import { GameID } from '@cetus/shared/games'
import type { BaseGameState } from '@cetus/games'
import { Button } from '@cetus/ui'
import type {
  WordScrambleState,
  WordScrambleStats,
} from '@cetus/games/word-scramble/frameworkTypes'
import {
  GameSheet,
  SHEET_CONFIRMED_CLOSE_EVENT,
} from '@/components/games/standard/GameSheet'
import {
  HELP_SHEET_DEFAULT_TITLE,
  HelpSheet,
  RecordLine,
  RecordsSheet,
  ResultsSheet,
  SaveStatusLine,
  StartEyebrow,
  StartSheet,
  type HelpSection,
} from '@/components/games/standard/GameSheets'
import { ShellTools } from '@/components/games/standard/ShellTools'
import { StandardGameShell } from '@/components/games/standard/StandardGameShell'
import { useBaseGameScreen } from '@/components/games/standard/useBaseGameScreen'

/** HUD counters projected from the game state (Score/Time ride the snapshot). */
interface WordScrambleProjected {
  correct: number
  words: number
}

const INITIAL_TIME = 60

/** Stable null-session default so SSR markup matches the legacy route. */
const IDLE_WORD_SCRAMBLE_SNAPSHOT: GameSessionSnapshot<WordScrambleProjected> =
  {
    status: 'idle',
    score: 0,
    timeRemaining: INITIAL_TIME,
    projected: { correct: 0, words: 0 },
    result: null,
  }

/**
 * Project the Word Scramble HUD fields with a stable reference for
 * unchanged values — the session adapter requires it to keep
 * `useSyncExternalStore` from notifying on every fresh `getState()`
 * object.
 */
function createWordScrambleProjector() {
  let cached: WordScrambleProjected = IDLE_WORD_SCRAMBLE_SNAPSHOT.projected
  return (state: BaseGameState): WordScrambleProjected => {
    const scrambleState = state as WordScrambleState
    if (
      cached.correct !== scrambleState.correctAnswers ||
      cached.words !== scrambleState.wordsUnscrambled
    ) {
      cached = {
        correct: scrambleState.correctAnswers,
        words: scrambleState.wordsUnscrambled,
      }
    }
    return cached
  }
}

const WORD_SCRAMBLE_RULES = [
  'Unscramble words as fast as you can',
  '60 seconds to achieve the highest score',
  'Easy = 10, Medium = 20, Hard = 30 points',
]

// Help content lifted from the legacy sidebar cards (Rules / Scoring /
// Controls); Word Scramble is nonpausable, so the note slot warns while a
// run is live.
const WORD_SCRAMBLE_HELP_SECTIONS: HelpSection[] = [
  {
    title: 'Rules',
    content: (
      <ul className="std-rules">
        <li>
          <span className="std-rule-no">01</span>
          <span>Unscramble words as fast as you can</span>
        </li>
        <li>
          <span className="std-rule-no">02</span>
          <span>60 seconds to achieve the highest score</span>
        </li>
        <li>
          <span className="std-rule-no">03</span>
          <span>Easy words = 10 points, Medium = 20, Hard = 30</span>
        </li>
        <li>
          <span className="std-rule-no">04</span>
          <span>Quick answers earn bonus points</span>
        </li>
        <li>
          <span className="std-rule-no">05</span>
          <span>Skip words if you're stuck</span>
        </li>
      </ul>
    ),
  },
  {
    title: 'Scoring',
    content: (
      <p>
        Easy words (3-4 letters) score 10 points, medium (5-6) 20 and hard (7+)
        30. Speed bonuses: under 3 seconds adds 10 points, under 5 seconds adds
        5 — the Results sheet counts how many bonuses you earned.
      </p>
    ),
  },
  {
    title: 'Controls',
    content: (
      <p>
        Type your answer and press Enter to submit (fastest gameplay) · Skip
        Word button skips · Letters only (A-Z).
      </p>
    ),
  },
]

/**
 * Word Scramble route island on the standard game shell (HPA-1292).
 * React owns the HUD, sheets and tools; the shared `useBaseGameScreen`
 * lifecycle imports the browser initializer, mounts it on the shell's
 * board host and publishes `window.wordScrambleGame`. The word input,
 * submit/skip buttons and the scrambled-word display stay
 * initializer-driven (enable/focus per challenge, disable on end,
 * Enter-to-submit and border feedback preserved byte-for-byte). The game
 * is nonpausable — Help/Records never pause, time keeps running — and
 * the legacy End Game control survives as the "End run" title-row tool
 * (the shell's one intentional exception, Circuit Hacker precedent).
 * Teardown disposes the session, runs the initializer cleanup
 * (button/keyboard/unload listeners) once and clears the debug handle
 * only if it still points at this instance.
 */
export default function WordScrambleScreen({
  signedIn,
}: {
  signedIn: boolean
}) {
  const {
    boardRef,
    game,
    snapshot,
    sheetState,
    send,
    records,
    initError,
    startError,
    retryInit,
    handleStart,
    handleRestart,
    handleEndGame,
  } = useBaseGameScreen({
    gameId: GameID.WORD_SCRAMBLE,
    signedIn,
    idleSnapshot: IDLE_WORD_SCRAMBLE_SNAPSHOT,
    createProjector: createWordScrambleProjector,
    importInit: async () =>
      (await import('@/lib/games/word-scramble/initFramework'))
        .initWordScrambleGameFramework,
    windowKey: 'wordScrambleGame',
  })
  const { best, leaderboard, startBest, recordDisplay } = records
  const openRecords = () => {
    send({ type: 'openRecords' })
  }

  const running = snapshot.status === 'running'
  const resultStats = snapshot.result?.stats as WordScrambleStats | undefined
  const sheet = sheetState.sheet

  // Focus preservation (HPA-1292 fix round 2, rekeyed in round 3): the
  // initializer focuses the answer input as the run starts — while the
  // mandatory Start sheet still owns the top layer — so the input loses
  // focus and the shell's confirmed-close return puts it on the board
  // host. That return runs synchronously inside GameSheet's
  // SHEET_CONFIRMED_CLOSE_EVENT dispatch; the native `close` this listener
  // used to key on is a task Chromium queues ~2 frames later, so
  // keystrokes in that window landed on the board. Listen for the SAME
  // confirmed-close event on the dialog element in bubble phase (a
  // dialog-level listener runs before root's bubble listener, where the
  // shell focuses the host) and defer the focus with queueMicrotask: the
  // microtask runs only after the whole dispatch completes, i.e. after
  // the shell's synchronous host focus — this move is always last.
  const phaseRef = useRef(snapshot.status)
  const sheetRef = useRef(sheet)
  // Last sheet identity seen open: once the close is committed the dialog's
  // data-sheet is already gone, so this is what says "the START sheet
  // closed" (a Help/Records close mid-run must not steal the focus move).
  const openedSheetRef = useRef(sheet)
  useInsertionEffect(() => {
    phaseRef.current = snapshot.status
    sheetRef.current = sheet
    if (sheet !== null) {
      openedSheetRef.current = sheet
    }
  })
  useEffect(() => {
    const dialog = document.querySelector('dialog[data-game-sheet]')
    if (!dialog) {
      return
    }
    const onSheetClose = () => {
      const closingSheet = sheetRef.current ?? openedSheetRef.current
      if (closingSheet !== 'start' || phaseRef.current !== 'running') {
        return
      }
      queueMicrotask(() => {
        document.getElementById('answer-input')?.focus()
      })
    }
    dialog.addEventListener(SHEET_CONFIRMED_CLOSE_EVENT, onSheetClose)
    return () =>
      dialog.removeEventListener(SHEET_CONFIRMED_CLOSE_EVENT, onSheetClose)
  }, [])
  // With no active sheet the dialog stays mounted (open={false}) for close
  // and focus handling, but renders no sheet content and no title.
  let sheetTitle: ReactNode = null
  let sheetContent: ReactNode = null
  if (sheet !== null) {
    switch (sheet) {
      case 'start':
        sheetTitle = 'Word Scramble'
        sheetContent = (
          <StartSheet
            gameTitle="Word Scramble"
            rules={WORD_SCRAMBLE_RULES}
            onStart={handleStart}
            startDisabled={game === null}
            onHelp={() => send({ type: 'openHelp' })}
            onRecords={openRecords}
            error={
              initError ? (
                <>
                  Could not load the game.{' '}
                  <button type="button" onClick={retryInit}>
                    Retry
                  </button>
                </>
              ) : startError ? (
                <>
                  Could not start the run.{' '}
                  <button type="button" onClick={handleStart}>
                    Retry
                  </button>
                </>
              ) : undefined
            }
          />
        )
        break
      case 'results':
        sheetTitle = "TIME'S UP!"
        sheetContent = (
          <ResultsSheet
            outcome="TIME'S UP!"
            score={snapshot.result?.score ?? snapshot.score}
            stats={[
              {
                label: 'Words',
                // Words ATTEMPTED (R9) — totalWords is correct answers +
                // wrong answers + skips, matching the legacy #current-words
                // HUD counter; Correct below is the solved count.
                value: resultStats?.totalWords ?? snapshot.projected.words,
              },
              {
                label: 'Correct',
                value:
                  resultStats?.correctAnswers ?? snapshot.projected.correct,
              },
              {
                label: 'Speed bonuses',
                value: resultStats?.speedBonuses ?? 0,
              },
            ]}
            // The pre-run baseline only — a post-submit best refresh or a
            // stale-mark error never changes this line.
            record={
              <RecordLine
                display={recordDisplay(snapshot.result)}
                score={snapshot.result?.score ?? snapshot.score}
              />
            }
            saveStatus={
              <SaveStatusLine
                status={snapshot.result?.saveStatus}
                code={snapshot.result?.saveCode}
                signedIn={signedIn}
              />
            }
            onPlayAgain={handleRestart}
            onRecords={openRecords}
          />
        )
        break
      case 'pause':
        // Unreachable for a nonpausable game; a typed no-op keeps the
        // switch exhaustive without rendering a Pause tool.
        sheetContent = null
        break
      case 'help':
        sheetTitle = HELP_SHEET_DEFAULT_TITLE
        sheetContent = (
          <HelpSheet
            // Nonpausable: warn only while a run is live (Help also opens
            // from Start where no timer runs).
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            sections={WORD_SCRAMBLE_HELP_SECTIONS}
            onBack={() => send({ type: 'back' })}
          />
        )
        break
      case 'records':
        sheetTitle = 'Records'
        sheetContent = (
          <RecordsSheet
            signedIn={signedIn}
            best={signedIn ? best : null}
            leaderboard={leaderboard}
            // Nonpausable: the clock keeps going behind the sheet — warn
            // only while a run is actually live (Records also opens from
            // Start/Results where it is not).
            note={
              running
                ? 'Time keeps running while this sheet is open.'
                : undefined
            }
            onBack={() => send({ type: 'back' })}
          />
        )
        break
    }
  }

  return (
    <StandardGameShell
      gameId={GameID.WORD_SCRAMBLE}
      title="Word Scramble"
      phase={snapshot.status}
      tools={
        <>
          <ShellTools
            onHelp={() => send({ type: 'openHelp' })}
            onRecords={openRecords}
            running={running}
            pausable={false}
          />
          {/* End run ONLY while a run is live: preserves the legacy End
              Game manual stop (the shell's one intentional exception). No
              Pause tool and no dock — the game is nonpausable. */}
          {running && (
            <button type="button" aria-label="End run" onClick={handleEndGame}>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <rect
                  x="7"
                  y="7"
                  width="10"
                  height="10"
                  rx="1.5"
                  fill="currentColor"
                  stroke="none"
                />
              </svg>
            </button>
          )}
        </>
      }
      hud={[
        { label: 'Score', value: snapshot.score, id: 'word-scramble-score' },
        {
          label: 'Time',
          value: `${Math.ceil(snapshot.timeRemaining)}s`,
          id: 'word-scramble-time',
        },
        {
          label: 'Correct',
          value: snapshot.projected.correct,
          id: 'word-scramble-correct',
        },
        {
          label: 'Words',
          value: snapshot.projected.words,
          id: 'word-scramble-words',
        },
      ]}
      timerFraction={snapshot.timeRemaining / INITIAL_TIME}
      board={
        /* The frozen e2e ids stay initializer-driven. `#scrambled-word`
           sizes responsively (clamp caps at 2.5rem, break-words wraps the
           rare longer word) so it never forces horizontal overflow at
           390px; boardFit below owns the content-height vertical fit. The
           in-board counter strip is gone — the HUD shows Words and
           Correct now. */
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-4">
          {/* Scrambled Word Display */}
          <div className="text-center">
            <div className="mb-2 text-lg text-cetus-ink-muted">
              Unscramble this word:
            </div>
            <div className="flex min-h-16 items-center justify-center px-2">
              <span
                id="scrambled-word"
                className="block text-center font-bold break-words text-white cetus-wordmark cetus-wordmark--glow text-[clamp(1.25rem,6vw,2.5rem)]"
                style={{ fontFamily: 'var(--cetus-display-font)' }}
              >
                READY?
              </span>
            </div>
          </div>

          {/* Answer Input (enabled/focused/disabled by the initializer) */}
          <div className="w-full max-w-xs">
            <input
              id="answer-input"
              type="text"
              className="w-full px-4 py-3 text-2xl font-mono text-center bg-black/50 border-2 border-cetus-hairline rounded-lg focus:border-cetus-accent focus:outline-none text-white placeholder-cetus-ink-muted disabled:opacity-50 transition-colors"
              placeholder="Your answer"
              disabled
              autoComplete="off"
            />
          </div>

          {/* Submit / Skip Buttons (enabled/disabled by the initializer) */}
          <div className="flex flex-wrap justify-center gap-3">
            <Button id="submit-answer" variant="primary" disabled>
              Submit Answer
            </Button>
            <Button id="skip-word" variant="outline" disabled>
              Skip Word
            </Button>
          </div>
        </div>
      }
      boardHostRef={boardRef}
      // Ruling R7: on short landscape viewports the square floor narrows
      // enough to wrap Submit/Skip, making the column taller than that
      // floor — let the host height follow the board content.
      boardFit="auto"
      hint="Type the answer · Enter submits · Skip if stuck"
    >
      {/* One persistent sheet dialog: content/title swap in place, the
          board is never unmounted. Start/Results are mandatory. */}
      <GameSheet
        open={sheet !== null}
        sheet={sheet ?? 'start'}
        title={sheetTitle}
        eyebrow={
          sheet === 'start' ? (
            <StartEyebrow best={startBest === null ? '—' : String(startBest)} />
          ) : undefined
        }
        mandatory={sheet === 'start' || sheet === 'results'}
        onDismiss={
          sheet === 'pause' || sheet === 'help' || sheet === 'records'
            ? () => send({ type: 'back' })
            : undefined
        }
      >
        {sheetContent}
      </GameSheet>
    </StandardGameShell>
  )
}
