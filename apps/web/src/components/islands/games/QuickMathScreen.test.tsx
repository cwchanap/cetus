import {
  type Mock,
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from 'vitest'
import '@testing-library/jest-dom/vitest'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import {
  BaseGame,
  type BaseGameConfig,
  type BaseGameState,
  type BaseGameStats,
} from '@cetus/games'
import { GameID } from '@cetus/shared/games'
import { installDialogStubs } from '@/test/dialog-stubs'
import { SHEET_CONFIRMED_CLOSE_EVENT } from '@/components/games/standard/GameSheet'

const { initQuickMathFrameworkMock, recordsClient } = vi.hoisted(() => ({
  initQuickMathFrameworkMock: vi.fn(),
  recordsClient: {
    getBestScore: vi.fn(),
    getLeaderboard: vi.fn(),
  },
}))

vi.mock('@/lib/games/quick-math/init', () => ({
  initQuickMathFramework: initQuickMathFrameworkMock,
}))

// The island's records hook builds its default client from this factory;
// tests observe fetches through the shared fake and keep every real
// fetch/HTTP behavior out of jsdom.
vi.mock('@cetus/api-client/api-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@cetus/api-client/api-client')>()
  return { ...actual, createApiClient: () => recordsClient }
})

import QuickMathScreen from './QuickMathScreen'

// Minimal portable BaseGame stub (same shape as the app-core tests): real
// lifecycle/event machinery, no DOM — the mocked initializer hands it to the
// island and the session adapter drives it for real.
class StubGame extends BaseGame<BaseGameState, BaseGameConfig, BaseGameStats> {
  createInitialState(): BaseGameState {
    return {
      score: 0,
      timeRemaining: this.config.duration,
      isActive: false,
      isPaused: false,
      isGameOver: false,
      gameStarted: false,
      // Quick Math board state.
      currentQuestion: null,
      questionsAnswered: 0,
      correctAnswers: 0,
      incorrectAnswers: 0,
      currentAnswer: '',
    } as BaseGameState
  }

  update(): void {}

  render(): void {}

  getGameStats(): BaseGameStats {
    return {
      finalScore: this.state.score,
      timeElapsed: 42,
      gameCompleted: this.state.isGameOver,
      totalQuestions: 7,
      correctAnswers: 6,
      incorrectAnswers: 1,
      accuracy: 86,
      averageTimePerQuestion: 5,
    } as BaseGameStats
  }

  cleanup(): void {}

  // The island projects QuickMathState fields; the test drives the same
  // shape the real QuickMathFrameworkGame produces (20 points per
  // correct answer).
  submitAnswer(_answer: string): boolean {
    const quickMathState = this.state as unknown as {
      questionsAnswered: number
      correctAnswers: number
    }
    quickMathState.questionsAnswered++
    quickMathState.correctAnswers++
    this.addScore(20, 'correct_answer')
    return true
  }
}

type WindowWithQuickMathGame = Window & {
  quickMathGame?: { cleanup: () => void }
}

function sheetDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog[data-game-sheet]')
  if (!dialog) {
    throw new Error('sheet dialog missing')
  }
  return dialog as HTMLDialogElement
}

async function renderStarted(signedIn = false) {
  const view = render(<QuickMathScreen signedIn={signedIn} />)
  await waitFor(() => {
    expect(initQuickMathFrameworkMock).toHaveBeenCalledTimes(1)
  })
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await waitFor(() => {
    expect(sheetDialog().open).toBe(false)
  })
  return view
}

describe('QuickMathScreen', () => {
  let stubGame: StubGame
  let cleanupMock: Mock
  let restoreDialogStubs: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    recordsClient.getBestScore.mockReset()
    recordsClient.getLeaderboard.mockReset()
    restoreDialogStubs = installDialogStubs()
    stubGame = new StubGame(GameID.QUICK_MATH, {
      duration: 60,
      pausable: false,
      resettable: true,
      submitScore: vi.fn(async () => ({ success: true })),
    })
    cleanupMock = vi.fn()
    initQuickMathFrameworkMock.mockResolvedValue({
      game: stubGame,
      renderer: {},
      cleanup: cleanupMock,
    })
  })

  afterEach(() => {
    // Stops any timer interval a test started.
    stubGame?.destroy()
    restoreDialogStubs()
    document.body.innerHTML = ''
  })

  it('mounts the initializer on the shell board host and publishes the debug handle', async () => {
    const { container } = render(<QuickMathScreen signedIn={false} />)

    const host = container.querySelector('.std-board-host')
    expect(host).toHaveAttribute('id', 'quick-math-container')

    await waitFor(() => {
      expect(initQuickMathFrameworkMock).toHaveBeenCalledTimes(1)
    })
    expect(initQuickMathFrameworkMock).toHaveBeenCalledWith(host)
    expect((window as WindowWithQuickMathGame).quickMathGame).toBeDefined()
  })

  it('keeps the frozen board trio ids and never renders in-board counters', () => {
    const { container } = render(<QuickMathScreen signedIn={false} />)

    expect(container.querySelector('#question')?.textContent).toBe('Ready?')
    expect(container.querySelector('#answer-input')).not.toBeNull()
    expect(container.querySelector('#submit-answer')).not.toBeNull()
    // The legacy in-board counter strip is retired — the HUD shows
    // Questions/Correct now.
    for (const id of [
      'current-questions',
      'current-correct',
      'current-score',
    ]) {
      expect(container.querySelector(`#${id}`)).toBeNull()
    }
  })

  it('shows the HUD 4 items in order (Score first) plus the timer bar', () => {
    const { container } = render(<QuickMathScreen signedIn={false} />)

    const hudLabels = Array.from(
      container.querySelectorAll('.std-hud .std-stat-label')
    ).map(el => el.textContent)
    expect(hudLabels).toEqual(['Score', 'Time', 'Correct', 'Questions'])
    expect(container.querySelector('#quick-math-score')?.textContent).toBe('0')
    expect(container.querySelector('#quick-math-time')?.textContent).toBe('60s')
    // 60s of the 60s duration = a full timer bar.
    expect(container.querySelector('.std-tbar')).toHaveAttribute(
      'aria-valuenow',
      '100'
    )
  })

  it('projects answers into the HUD counters', async () => {
    const { container } = await renderStarted()

    // The stub's submitAnswer mirrors the real game's state shape
    // (+1 answered, +1 correct, +20 score).
    stubGame.submitAnswer('42')

    await waitFor(() => {
      expect(
        container.querySelector('#quick-math-questions')?.textContent
      ).toBe('1')
      expect(container.querySelector('#quick-math-correct')?.textContent).toBe(
        '1'
      )
      expect(container.querySelector('#quick-math-score')?.textContent).toBe(
        '20'
      )
    })
  })

  it('restores answer-input focus once the Start sheet closes with a run live', async () => {
    // The real initializer enables and focuses the answer input as the run
    // starts — while the Start sheet still owns the top layer, so the
    // focus is lost when it closes and the shell returns focus to the
    // board host. Mirror the real enable/focus so jsdom can actually
    // focus the input (a disabled control is not focusable).
    initQuickMathFrameworkMock.mockImplementation(async () => {
      stubGame.on('start', () => {
        const input = document.getElementById(
          'answer-input'
        ) as HTMLInputElement | null
        if (input) {
          input.disabled = false
          input.focus()
        }
      })
      return { game: stubGame, renderer: {}, cleanup: cleanupMock }
    })

    await renderStarted()

    expect(document.activeElement).toBe(document.getElementById('answer-input'))
  })

  it('refocuses the answer input when Help closes MID-RUN (O5)', async () => {
    // The real initializer enables and focuses the answer input as the run
    // starts. Mirror the real enable/focus so jsdom can actually focus the
    // input (a disabled control is not focusable).
    initQuickMathFrameworkMock.mockImplementation(async () => {
      stubGame.on('start', () => {
        const input = document.getElementById(
          'answer-input'
        ) as HTMLInputElement | null
        if (input) {
          input.disabled = false
          input.focus()
        }
      })
      return { game: stubGame, renderer: {}, cleanup: cleanupMock }
    })

    await renderStarted()

    // Mid-run: open Help (the shell moves focus), then close it — the
    // input must regain focus so keystrokes never land on the board.
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    const boardHost = document.querySelector('.std-board-host')
    if (!boardHost) {
      throw new Error('board host missing')
    }
    ;(boardHost as HTMLElement).focus()
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    await waitFor(() => {
      expect(document.getElementById('answer-input')).toHaveFocus()
    })
  })

  it("keys input focus to the synchronous confirmed close, after the shell's host focus", async () => {
    // Fix round 3: the shell focuses the board host synchronously on the
    // confirmed-close report; the input must take focus from the SAME
    // report — keying to the later native close (Chromium queues it ~2
    // frames out) lets keystrokes in that window land on the board. Hold
    // the native close back like Chromium does and prove both halves: the
    // report reaches the input without it, and the microtask focus lands
    // AFTER the shell's synchronous host focus.
    initQuickMathFrameworkMock.mockImplementation(async () => {
      stubGame.on('start', () => {
        const input = document.getElementById(
          'answer-input'
        ) as HTMLInputElement | null
        if (input) {
          input.disabled = false
          input.focus()
        }
      })
      return { game: stubGame, renderer: {}, cleanup: cleanupMock }
    })

    render(<QuickMathScreen signedIn={false} />)
    await waitFor(() => {
      expect(initQuickMathFrameworkMock).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    // Drop the stub's synchronous close event: Chromium has not delivered
    // the native close yet.
    const dialog = sheetDialog()
    dialog.close = function closeWithoutEvent(this: HTMLDialogElement) {
      this.open = false
    }

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'End run' })
      ).toBeInTheDocument()
    })
    expect(dialog.open).toBe(false)
    // The synchronous confirmed-close report already fired at the close —
    // the input must be focused without any native close being delivered.
    await waitFor(() => {
      expect(document.getElementById('answer-input')).toHaveFocus()
    })

    // A later confirmed-close report hands the board host focus
    // synchronously inside the dispatch; the input wins it back in the
    // deferred microtask — proving the input move runs AFTER the shell's.
    dialog.dispatchEvent(
      new CustomEvent(SHEET_CONFIRMED_CLOSE_EVENT, { bubbles: true })
    )
    expect(document.getElementById('quick-math-container')).toHaveFocus()
    await waitFor(() => {
      expect(document.getElementById('answer-input')).toHaveFocus()
    })
  })

  it('does not steal focus from a reward dialog that opens before the deferred focus check', async () => {
    initQuickMathFrameworkMock.mockImplementation(async () => {
      stubGame.on('start', () => {
        const input = document.getElementById(
          'answer-input'
        ) as HTMLInputElement | null
        if (input) {
          input.disabled = false
          input.focus()
        }
      })
      return { game: stubGame, renderer: {}, cleanup: cleanupMock }
    })

    await renderStarted()
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })

    const boardHost = document.querySelector('.std-board-host')
    if (!boardHost) {
      throw new Error('board host missing')
    }
    ;(boardHost as HTMLElement).focus()

    // The input hook queues its focus move before this listener opens the
    // reward; the microtask must re-check the top layer and leave focus alone.
    const reward = document.createElement('dialog')
    reward.setAttribute('data-cetus-reward-dialog', '')
    document.body.appendChild(reward)
    sheetDialog().addEventListener(
      SHEET_CONFIRMED_CLOSE_EVENT,
      () => reward.showModal(),
      { once: true }
    )

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })

    expect(reward.open).toBe(true)
    expect(document.getElementById('answer-input')).not.toHaveFocus()
    expect(boardHost).toHaveFocus()
  })

  it.each([
    ['How to play', 'Got it'],
    ['Records', 'Back'],
  ] as const)(
    'restores answer-input focus when the sheet opened with %s closes during a live run',
    async (toolName, closeName) => {
      recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
      initQuickMathFrameworkMock.mockImplementation(async () => {
        stubGame.on('start', () => {
          const input = document.getElementById(
            'answer-input'
          ) as HTMLInputElement | null
          if (input) {
            input.disabled = false
            input.focus()
          }
        })
        return { game: stubGame, renderer: {}, cleanup: cleanupMock }
      })

      await renderStarted()
      expect(document.activeElement).toBe(
        document.getElementById('answer-input')
      )

      fireEvent.click(screen.getByRole('button', { name: toolName }))
      await waitFor(() => {
        expect(sheetDialog().open).toBe(true)
      })
      expect(document.activeElement).not.toBe(
        document.getElementById('answer-input')
      )

      fireEvent.click(
        within(sheetDialog()).getByRole('button', { name: closeName })
      )
      await waitFor(() => {
        expect(sheetDialog().open).toBe(false)
      })
      await waitFor(() => {
        expect(document.activeElement).toBe(
          document.getElementById('answer-input')
        )
      })
    }
  )

  it('a confirmed close while idle never moves focus to the answer input (O5 idle guard)', async () => {
    render(<QuickMathScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    // The Start sheet is open over an idle session: the confirmed-close
    // report fires, but the O5 refocus guard drops it — no live run, so
    // the (disabled) answer input must not take focus.
    sheetDialog().dispatchEvent(
      new CustomEvent(SHEET_CONFIRMED_CLOSE_EVENT, { bubbles: true })
    )
    await new Promise<void>(resolve => queueMicrotask(() => resolve()))
    expect(document.getElementById('answer-input')).not.toHaveFocus()
  })

  it('shows the Start sheet first: three rules, Start disabled until ready', async () => {
    render(<QuickMathScreen signedIn={false} />)

    expect(sheetDialog().open).toBe(true)
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    expect(
      screen.getByRole('heading', { level: 2, name: 'Quick Math' })
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
  })

  it('Help has exactly the Rules / Scoring / Controls sections', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })

    const details = document.querySelectorAll('details')
    expect(details).toHaveLength(3)
    expect(details[0].querySelector('summary')).toHaveTextContent('Rules')
    expect(details[1].querySelector('summary')).toHaveTextContent('Scoring')
    expect(details[2].querySelector('summary')).toHaveTextContent('Controls')
  })

  it('Start-sheet Help and Records round-trip without a run', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    render(<QuickMathScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Got it' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(
      screen.queryByText('Time keeps running while this sheet is open.')
    ).not.toBeInTheDocument()
    fireEvent.click(within(sheetDialog()).getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })

    // Non-mandatory sheets also honor GameSheet's backdrop dismissal.
    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'Records' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
  })

  it('Records from a live run warns that time keeps running and dismisses back to the board', async () => {
    recordsClient.getLeaderboard.mockResolvedValue({ leaderboard: [] })
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    expect(
      screen.getByText('Time keeps running while this sheet is open.')
    ).toBeInTheDocument()
    expect(stubGame.getState().isActive).toBe(true)

    fireEvent.click(sheetDialog())
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
    expect(stubGame.getState().isActive).toBe(true)
  })

  it('Help scoring copy: subtraction results are never negative (M3)', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(screen.getByText(/never negative/)).toBeInTheDocument()
    expect(screen.queryByText(/results are positive/)).toBeNull()
  })

  it('the End run tool ends through the game and opens Results with the three stats', async () => {
    const { container } = await renderStarted()

    stubGame.addScore(40, 'correct_answer')
    fireEvent.click(screen.getByRole('button', { name: 'End run' }))

    await waitFor(() => {
      expect(stubGame.getState().isGameOver).toBe(true)
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })
    // M2: a manual end with time remaining shows a NEUTRAL completion
    // headline (the timer never expired).
    expect(
      screen.getByRole('heading', { level: 2, name: 'RUN ENDED' })
    ).toBeInTheDocument()
    expect(container.querySelector('#final-score')?.textContent).toBe('40')
    const resultsSheet = within(sheetDialog())
    expect(resultsSheet.getByText('Questions')).toBeInTheDocument()
    expect(resultsSheet.getByText('Correct')).toBeInTheDocument()
    expect(resultsSheet.getByText('Accuracy')).toBeInTheDocument()
    // Terminal stats come from getGameStats (7 answered, 6 correct, 86%).
    expect(screen.getByText('7')).toBeInTheDocument()
    expect(screen.getByText('6')).toBeInTheDocument()
    expect(screen.getByText('86%')).toBeInTheDocument()
    // The End run tool is gone once the run is over.
    expect(
      screen.queryByRole('button', { name: 'End run' })
    ).not.toBeInTheDocument()
  })

  it('shows the Restart tool during a live run and reset returns to Start', async () => {
    render(<QuickMathScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    const endRun = screen.getByRole('button', { name: 'End run' })
    const restart = screen.getByRole('button', { name: 'Restart' })
    expect(endRun).toHaveAttribute('data-game-key-passthrough', '')
    expect(restart).toHaveAttribute('data-game-key-passthrough', '')
    expect(
      endRun.compareDocumentPosition(restart) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    fireEvent.click(restart)
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull()
  })

  it('Play again returns to the Start sheet without auto-starting', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'End run' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'results')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
      expect(sheetDialog().open).toBe(true)
    })
    expect(stubGame.getState().isActive).toBe(false)
    expect(stubGame.getState().score).toBe(0)
  })

  it('shows a retryable init error and recovers', async () => {
    initQuickMathFrameworkMock.mockRejectedValueOnce(new Error('init failed'))
    render(<QuickMathScreen signedIn={false} />)

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not load the game.'
      )
    })
    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    expect(initQuickMathFrameworkMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a retryable Start error when start throws and recovers', async () => {
    render(<QuickMathScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })
    vi.spyOn(stubGame, 'start').mockImplementationOnce(() => {
      throw new Error('start failed')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not start the run.'
      )
    })
    expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')

    fireEvent.click(
      within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
    )
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
      expect(stubGame.getState().isActive).toBe(true)
    })
  })

  it('cleans up listeners, debug handle and initializer on unmount', async () => {
    const { unmount } = render(<QuickMathScreen signedIn={false} />)
    await waitFor(() => {
      expect(initQuickMathFrameworkMock).toHaveBeenCalledTimes(1)
    })

    unmount()

    expect(cleanupMock).toHaveBeenCalledTimes(1)
    expect((window as WindowWithQuickMathGame).quickMathGame).toBeUndefined()
    // Session adapter (six events) and the shared forwarder's end listener
    // are gone.
    expect(stubGame.listenerCount('start')).toBe(0)
    expect(stubGame.listenerCount('end')).toBe(0)
    expect(stubGame.listenerCount('score-update')).toBe(0)
  })

  it('the Records tool opens Records from a live run and Back returns to the board', async () => {
    await renderStarted()
    // Nonpausable: no Pause tool exists; the clock keeps running.
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'Records' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
  })

  it('the Help tool opens Help from a live run; Got it returns, Esc dismisses', async () => {
    await renderStarted()

    fireEvent.click(screen.getByRole('button', { name: 'How to play' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
      expect(sheetDialog().open).toBe(true)
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'How to play' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })

    // Live-run sheets are dismissible: Esc (dialog cancel) → back to board.
    fireEvent.click(screen.getByRole('button', { name: 'Records' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'records')
    })
    fireEvent(sheetDialog(), new Event('cancel', { cancelable: true }))
    await waitFor(() => {
      expect(sheetDialog().open).toBe(false)
    })
  })

  it("the Start sheet's How to play opens Help and Got it returns to Start", async () => {
    render(<QuickMathScreen signedIn={false} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    fireEvent.click(
      within(sheetDialog()).getByRole('button', { name: 'How to play' })
    )
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'help')
    })
    expect(
      screen.getByRole('heading', { level: 2, name: 'How to play' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => {
      expect(sheetDialog()).toHaveAttribute('data-sheet', 'start')
    })
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument()
  })
})
