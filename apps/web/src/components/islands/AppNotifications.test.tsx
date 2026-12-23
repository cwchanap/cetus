import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, act } from '@testing-library/react'
import { StrictMode } from 'react'
import {
  AchievementRarity,
  type AchievementNotification,
} from '@cetus/shared/achievements'
import type { ChallengeUpdatesPayload } from '@cetus/shared/api-dto'
import { installDialogStubs } from '@/test/dialog-stubs'
import { updateDisplayPreference } from '@/lib/preferences'
import { setRewardReducedMotion } from '@/lib/reducedMotion'
import { AppNotifications } from './AppNotifications'

const achievement = (
  overrides: Partial<AchievementNotification> = {}
): AchievementNotification => ({
  id: 'a1',
  name: 'First specimen',
  description: 'Score your first points',
  icon: '🎯',
  rarity: AchievementRarity.COMMON,
  ...overrides,
})

const challengeUpdate = (
  overrides: Partial<ChallengeUpdatesPayload> = {}
): ChallengeUpdatesPayload => ({
  completedChallenges: [
    {
      id: 'c1',
      name: 'Warm Up',
      description: 'Play 2 games today',
      icon: '🎮',
      xpReward: 10,
    },
  ],
  xpEarned: 10,
  levelUp: false,
  ...overrides,
})

beforeEach(() => {
  localStorage.clear()
  setRewardReducedMotion(null)
  vi.useFakeTimers()
})

afterEach(() => {
  setRewardReducedMotion(null)
  vi.useRealTimers()
})

// Each act step flushes the promise continuations that schedule the next
// timer (entrance -> dismissal wait -> exit -> queue gap).
const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
}

describe('AppNotifications window bridge', () => {
  it('registers showAchievementAward/showChallengeComplete on mount and removes them on unmount', () => {
    const { unmount } = render(<AppNotifications />)
    expect(window.showAchievementAward).toBeTypeOf('function')
    expect(window.showChallengeComplete).toBeTypeOf('function')

    unmount()
    expect(window.showAchievementAward).toBeUndefined()
    expect(window.showChallengeComplete).toBeUndefined()
  })

  it('replays the pre-hydration backlog filled by the AppLayout stubs', () => {
    window.__cetusNotificationBacklog = {
      achievements: [achievement()],
      challenges: [challengeUpdate()],
    }
    render(<AppNotifications />)

    expect(window.__cetusNotificationBacklog).toBeUndefined()
    expect(window.showAchievementAward).toBeTypeOf('function')
    expect(
      screen.getByRole('button', { name: 'Dismiss achievement' })
    ).toHaveTextContent('First specimen')
    expect(document.getElementById('challenge-name')).toHaveTextContent(
      'Warm Up'
    )
  })
})

describe('AppNotifications achievement queue', () => {
  it('shows queued achievements one at a time and advances after dismissal', async () => {
    render(<AppNotifications />)

    act(() => {
      window.showAchievementAward!([
        achievement(),
        achievement({
          id: 'a2',
          name: 'Second specimen',
          rarity: AchievementRarity.EPIC,
        }),
      ])
    })

    // The first card is showing (dismissible during the entrance animation).
    const card = screen.getByRole('button', { name: 'Dismiss achievement' })
    expect(card).toHaveTextContent('First specimen')
    expect(card).toHaveAttribute('data-rarity', 'common')
    expect(screen.getByText('common')).toBeInTheDocument()

    // rAF frame -> entrance (700ms) -> auto-dismiss (5s) -> exit (500ms) -> queue gap (1s)
    await advance(16)
    await advance(700)
    await advance(5000)
    await advance(500)
    await advance(1000)

    const second = screen.getByRole('button', { name: 'Dismiss achievement' })
    expect(second).toHaveTextContent('Second specimen')
    expect(second).toHaveAttribute('data-rarity', 'epic')

    await advance(16)
    await advance(700)
    await advance(5000)
    await advance(500)
    expect(
      screen.queryByRole('button', { name: 'Dismiss achievement' })
    ).not.toBeInTheDocument()
  })

  it('dismisses the current card on click and shows the next queued one', async () => {
    render(<AppNotifications />)

    act(() => {
      window.showAchievementAward!([
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ])
    })

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss achievement' })
      )
    })
    // Entrance still completes after dismissal, then exit + queue gap
    await advance(16)
    await advance(700)
    await advance(500)
    await advance(1000)

    expect(
      screen.getByRole('button', { name: 'Dismiss achievement' })
    ).toHaveTextContent('Second specimen')
  })

  it('accepts Enter and Space as dismissal', async () => {
    render(<AppNotifications />)
    act(() => {
      window.showAchievementAward!([achievement()])
    })

    const card = screen.getByRole('button', { name: 'Dismiss achievement' })
    await act(async () => {
      fireEvent.keyDown(card, { key: 'Enter' })
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(
      screen.queryByRole('button', { name: 'Dismiss achievement' })
    ).not.toBeInTheDocument()
  })

  it('ignores empty notification batches', () => {
    render(<AppNotifications />)
    act(() => {
      window.showAchievementAward!([])
    })
    expect(
      screen.queryByRole('button', { name: 'Dismiss achievement' })
    ).not.toBeInTheDocument()
  })

  it('marks the queue idle after draining the last achievement', async () => {
    render(<AppNotifications />)

    act(() => {
      window.showAchievementAward!([achievement()])
    })

    await advance(16)
    await advance(700)
    await advance(5000)
    await advance(500)
    // The 1s queue-gap re-check runs against the now-empty queue.
    await advance(1000)

    expect(
      screen.queryByRole('button', { name: 'Dismiss achievement' })
    ).not.toBeInTheDocument()
  })

  it('abandons the award cycle when unmounted after dismissal resolves', async () => {
    const { unmount } = render(<AppNotifications />)

    act(() => {
      window.showAchievementAward!([achievement()])
    })
    await advance(16)
    await advance(700)

    // Dismissal resolves the wait; unmounting before the continuation runs
    // flips the cancelled flag so the exit animation never starts.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss achievement' }))
    unmount()
    await act(async () => {})
  })

  it('abandons the award cycle when unmounted during the exit wait', async () => {
    const { unmount } = render(<AppNotifications />)

    act(() => {
      window.showAchievementAward!([achievement()])
    })
    await advance(16)
    await advance(700)

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss achievement' })
      )
    })
    // run() is parked in the 500ms exit wait; unmount cancels the rest.
    unmount()
    await advance(500)
  })
})

describe('AppNotifications challenge complete queue', () => {
  it('shows each completed challenge in sequence and flags the level up on the last', async () => {
    render(<AppNotifications />)

    act(() => {
      window.showChallengeComplete!(
        challengeUpdate({
          completedChallenges: [
            {
              id: 'c1',
              name: 'Warm Up',
              description: 'Play 2 games today',
              icon: '🎮',
              xpReward: 10,
            },
            {
              id: 'c2',
              name: 'Marathon',
              description: 'Play 5 games today',
              icon: '🏃',
              xpReward: 20,
            },
          ],
          xpEarned: 30,
          levelUp: true,
          newLevel: 3,
        })
      )
    })

    expect(screen.getByText('Warm Up')).toBeInTheDocument()
    expect(screen.getByText('+10 XP')).toBeInTheDocument()
    // Level-up is only flagged on the last challenge.
    expect(screen.getByText(/LEVEL UP/i).parentElement).toHaveClass('hidden')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })

    expect(screen.getByText('Marathon')).toBeInTheDocument()
    expect(screen.getByText('+20 XP')).toBeInTheDocument()
    expect(screen.getByText(/LEVEL UP/i).parentElement).not.toHaveClass(
      'hidden'
    )
    expect(screen.getByText('3')).toHaveAttribute('id', 'new-level')
  })

  it('dismisses on Escape and hides the overlay', () => {
    render(<AppNotifications />)

    act(() => {
      window.showChallengeComplete!(challengeUpdate())
    })
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.getElementById('challenge-complete-overlay')).toHaveClass(
      'hidden'
    )
  })

  it('dismisses on click outside the card', () => {
    render(<AppNotifications />)

    act(() => {
      window.showChallengeComplete!(challengeUpdate())
    })

    act(() => {
      fireEvent.click(
        document.querySelector('[data-overlay-backdrop="true"]') as Element
      )
    })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('auto-dismisses the card after 5 seconds', async () => {
    render(<AppNotifications />)

    act(() => {
      window.showChallengeComplete!(challengeUpdate())
    })
    await advance(5000)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps the overlay hidden and skips empty batches', () => {
    render(<AppNotifications />)

    act(() => {
      window.showChallengeComplete!(
        challengeUpdate({ completedChallenges: [] })
      )
    })

    expect(document.getElementById('challenge-complete-overlay')).toHaveClass(
      'hidden'
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('skips batches whose completedChallenges payload is not an array', () => {
    render(<AppNotifications />)

    act(() => {
      window.showChallengeComplete!(
        challengeUpdate({
          completedChallenges:
            null as unknown as ChallengeUpdatesPayload['completedChallenges'],
        })
      )
    })

    expect(document.getElementById('challenge-complete-overlay')).toHaveClass(
      'hidden'
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('AppNotifications challenge focus trap', () => {
  // jsdom reports offsetParent as null for every element, which would keep
  // the card's focusable list empty; mock it non-null to exercise the
  // first/last wrap-around branches.
  const mockOffsetParent = () => {
    const original = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetParent'
    )
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      get() {
        return document.body
      },
      configurable: true,
    })
    return () => {
      if (original) {
        Object.defineProperty(HTMLElement.prototype, 'offsetParent', original)
      }
    }
  }

  it('ignores non-Tab keys and swallows Tab when no element is focusable', async () => {
    render(<AppNotifications />)

    act(() => {
      window.showChallengeComplete!(challengeUpdate())
    })

    // Non-Tab keys return early without preventDefault.
    expect(fireEvent.keyDown(document, { key: 'a' })).toBe(true)
    // With jsdom's null offsetParent the focusable list is empty, so Tab is
    // swallowed and focus is moved onto the card container.
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(
      document.getElementById('challenge-complete-card')
    )
  })

  it('wraps Tab and Shift+Tab around the card focusable elements', async () => {
    const restoreOffsetParent = mockOffsetParent()
    render(<AppNotifications />)

    act(() => {
      window.showChallengeComplete!(challengeUpdate())
    })

    const card = document.getElementById('challenge-complete-card')
    const continueButton = screen.getByRole('button', { name: 'Continue' })

    // Focus is still outside the card before the entrance rAF lands: Tab
    // wraps to the first focusable element.
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(continueButton)

    // rAF also targets the Continue button; it is both first and last.
    await advance(16)
    expect(document.activeElement).toBe(continueButton)
    expect(card?.contains(document.activeElement)).toBe(true)

    // Tab on the last element wraps back to the first.
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(continueButton)

    // Shift+Tab on the first element wraps to the last.
    expect(fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })).toBe(
      false
    )
    expect(document.activeElement).toBe(continueButton)

    restoreOffsetParent()
  })
})

const rewardDialog = () =>
  document.querySelector<HTMLDialogElement>(
    'dialog[data-cetus-reward-dialog]'
  ) as HTMLDialogElement

/** Non-null bridge access without non-null assertions (lint-neutral). */
const bridge = () => {
  const show = window.showAchievementAward
  if (!show) {
    throw new Error('notification bridge is not registered')
  }
  return show
}

describe('AppNotifications modal reward presentation', () => {
  let restoreDialogStubs: () => void

  beforeEach(() => {
    restoreDialogStubs = installDialogStubs()
  })

  afterEach(() => {
    restoreDialogStubs()
  })

  it('legacy presentation never renders the reward dialog', () => {
    render(<AppNotifications />)
    act(() => {
      bridge()([achievement()])
      window.showChallengeComplete?.(challengeUpdate())
    })
    expect(
      document.querySelector('dialog[data-cetus-reward-dialog]')
    ).toBeNull()
  })

  it('renders the active achievement inside the open reward dialog', () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([achievement()])
    })

    const dialog = rewardDialog()
    expect(dialog).toBeInTheDocument()
    expect(dialog.open).toBe(true)
    // The dialog carries the active reward's accessible name.
    expect(dialog).toHaveAccessibleName('First specimen')
    // Same card markup and identifiers as the legacy overlay, inside the
    // dialog.
    expect(
      dialog.querySelector('#achievement-award-container')
    ).toHaveTextContent('First specimen')
    // F7: the overlay ids are preserved in the modal presentation — the
    // dialog carries the ACTIVE overlay's id and an inert element carries
    // achievement-award-backdrop. No duplicate legacy div overlays.
    expect(dialog).toHaveAttribute('id', 'achievement-award-overlay')
    expect(document.getElementById('achievement-award-backdrop')).not.toBeNull()
    expect(document.getElementById('challenge-complete-overlay')).toBeNull()
    expect(document.querySelector('div#achievement-award-overlay')).toBeNull()
  })

  it('dispatches the reward-open signal before showModal opens the dialog', () => {
    render(<AppNotifications modal />)
    const openStates: boolean[] = []
    const onRewardOpen = () => {
      openStates.push(rewardDialog().open)
    }
    document.addEventListener('cetus:reward-dialog-open', onRewardOpen)
    try {
      act(() => {
        bridge()([achievement()])
      })
      expect(openStates).toEqual([false])
      expect(rewardDialog().open).toBe(true)
    } finally {
      document.removeEventListener('cetus:reward-dialog-open', onRewardOpen)
    }
  })

  it('uses static reduced-motion rewards after a route scopes reduced motion', async () => {
    render(<AppNotifications modal />)
    act(() => {
      setRewardReducedMotion(true)
    })
    act(() => {
      bridge()([achievement()])
    })

    const dialog = rewardDialog()
    expect(dialog).toHaveAttribute('data-reduced-motion', 'true')
    expect(dialog).toHaveClass('reward-reduced-motion')
    const container = dialog.querySelector<HTMLElement>(
      '#achievement-award-container'
    )
    expect(container).not.toHaveClass('transition-all')
    expect(container).not.toHaveClass('scale-75')
    // Only the auto-dismiss timer remains: no entrance/exit ramps.
    expect(vi.getTimerCount()).toBe(1)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(0)
    expect(dialog.open).toBe(false)

    act(() => {
      window.showChallengeComplete?.(challengeUpdate())
    })
    expect(rewardDialog()).toHaveAttribute('data-reduced-motion', 'true')
    expect(rewardDialog()).toHaveClass('reward-reduced-motion')
    expect(
      rewardDialog().querySelector('#challenge-complete-card')
    ).not.toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(0)
    expect(rewardDialog().open).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('applies the static reduced-motion class to legacy overlays too', () => {
    render(<AppNotifications />)
    act(() => {
      setRewardReducedMotion(true)
    })
    act(() => {
      window.showAchievementAward!([achievement()])
    })
    expect(document.getElementById('achievement-award-overlay')).toHaveClass(
      'reward-reduced-motion'
    )
    expect(
      document.getElementById('achievement-award-overlay')
    ).toHaveAttribute('data-reduced-motion', 'true')
  })

  it('keeps an open static reward visible when reduced motion flips both directions', async () => {
    render(<AppNotifications modal />)
    act(() => {
      setRewardReducedMotion(true)
    })
    act(() => {
      bridge()([achievement()])
    })
    const dialog = rewardDialog()
    const container = () =>
      dialog.querySelector<HTMLElement>('#achievement-award-container')!
    expect(container()).not.toHaveClass('opacity-0')
    expect(container()).not.toHaveClass('scale-75')

    act(() => {
      setRewardReducedMotion(false)
    })
    expect(dialog.open).toBe(true)
    expect(container()).not.toHaveClass('opacity-0')
    expect(container()).not.toHaveClass('scale-75')
    expect(container().style.opacity).not.toBe('0')
    expect(container().style.transform).not.toContain('scale(0.75)')
    expect(container()).toContainElement(
      screen.getByRole('button', { name: 'Continue' })
    )

    act(() => {
      setRewardReducedMotion(true)
    })
    expect(dialog.open).toBe(true)
    expect(container()).not.toHaveClass('opacity-0')
    expect(container()).not.toHaveClass('scale-75')
    expect(container()).toContainElement(
      screen.getByRole('button', { name: 'Continue' })
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(0)
    expect(dialog.open).toBe(false)
  })

  it('keeps an open animated reward visible when reduced motion turns on then off', async () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([achievement()])
    })
    const dialog = rewardDialog()
    const container = () =>
      dialog.querySelector<HTMLElement>('#achievement-award-container')!
    await advance(16)
    expect(container().style.opacity).toBe('1')

    act(() => {
      setRewardReducedMotion(true)
    })
    expect(dialog.open).toBe(true)
    expect(container().style.opacity).toBe('1')
    expect(container()).not.toHaveClass('opacity-0')

    act(() => {
      setRewardReducedMotion(false)
    })
    expect(dialog.open).toBe(true)
    expect(container().style.opacity).toBe('1')
    expect(container()).not.toHaveClass('opacity-0')
    expect(container()).not.toHaveClass('scale-75')
    expect(container()).toContainElement(
      screen.getByRole('button', { name: 'Continue' })
    )
  })

  it('closes a modal reward immediately when reduced motion turns on while it is open', async () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([achievement()])
    })
    await advance(16)
    await advance(700)

    act(() => {
      setRewardReducedMotion(true)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(0)

    expect(rewardDialog().open).toBe(false)
  })

  it('closes a legacy achievement immediately when reduced motion turns on while it is open', async () => {
    render(<AppNotifications />)
    act(() => {
      bridge()([achievement()])
    })
    await advance(16)
    await advance(700)

    act(() => {
      setRewardReducedMotion(true)
    })
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss achievement' })
      )
    })
    await advance(0)

    expect(
      screen.queryByRole('button', { name: 'Dismiss achievement' })
    ).not.toBeInTheDocument()
    expect(document.getElementById('achievement-award-overlay')).toHaveStyle({
      display: 'none',
    })
  })

  it('keeps baseline rewards for site-wide preferences without a route-scoped value', () => {
    updateDisplayPreference('reducedMotion', true)
    render(<AppNotifications modal />)
    act(() => {
      bridge()([achievement()])
    })
    const dialog = rewardDialog()
    expect(dialog).not.toHaveAttribute('data-reduced-motion')
    expect(dialog).not.toHaveClass('reward-reduced-motion')
  })

  it('returns to baseline rewards when a route clears its scoped value', () => {
    render(<AppNotifications modal />)
    act(() => {
      setRewardReducedMotion(true)
    })
    act(() => {
      setRewardReducedMotion(null)
    })
    act(() => {
      bridge()([achievement()])
    })
    expect(rewardDialog()).not.toHaveAttribute('data-reduced-motion')
    expect(rewardDialog()).not.toHaveClass('reward-reduced-motion')
  })

  it('modal challenge presentation carries the challenge-complete-overlay id', () => {
    render(<AppNotifications modal />)
    const showChallenge = window.showChallengeComplete
    if (!showChallenge) {
      throw new Error('notification bridge is not registered')
    }
    act(() => {
      showChallenge(challengeUpdate())
    })

    const dialog = rewardDialog()
    expect(dialog).toBeInTheDocument()
    expect(dialog).toHaveAttribute('id', 'challenge-complete-overlay')
    // No duplicate legacy div overlays in modal mode.
    expect(document.querySelector('div#challenge-complete-overlay')).toBeNull()
    expect(document.getElementById('achievement-award-overlay')).toBeNull()
  })

  it('queues a reward while the game sheet is closed (run live) and presents it when the sheet opens', async () => {
    render(<AppNotifications modal />)
    // A standard-shell game sheet that exists but is CLOSED is the
    // live-play state: the reward must park in its queue instead of
    // opening a modal that blocks steering under a moving snake.
    const sheet = document.createElement('dialog')
    sheet.setAttribute('data-game-sheet', '')
    document.body.appendChild(sheet)
    try {
      act(() => {
        bridge()([achievement()])
      })
      expect(rewardDialog().open).toBe(false)
      await advance(1000)
      expect(rewardDialog().open).toBe(false)

      // Gameplay stops (sheet opens): the queued reward presents.
      await act(async () => {
        sheet.showModal()
      })
      expect(rewardDialog().open).toBe(true)
      expect(
        rewardDialog().querySelector('#achievement-award-container')
      ).toHaveTextContent('First specimen')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
      })
      await advance(16)
      await advance(700)
      await advance(500)
      expect(rewardDialog().open).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      sheet.remove()
    }
  })

  it('keeps a reward queued behind an open sheet while a nonpausable run is still running', async () => {
    render(<AppNotifications modal />)
    // Help/Records can be OPEN over Quick Math and Word Scramble while
    // their clocks keep running. The sheet state alone would call the
    // reward presentable; the shell's real phase must keep it queued.
    const shell = document.createElement('div')
    shell.className = 'std-shell'
    shell.dataset.gamePhase = 'running'
    const sheet = document.createElement('dialog')
    sheet.setAttribute('data-game-sheet', '')
    shell.appendChild(sheet)
    document.body.appendChild(shell)
    try {
      sheet.showModal()
      act(() => {
        bridge()([achievement()])
      })
      expect(sheet.open).toBe(true)
      expect(rewardDialog().open).toBe(false)
      await advance(1000)
      expect(rewardDialog().open).toBe(false)

      // Once the run stops, the phase mutation wakes the parked queue even
      // though the Help/Records sheet never changes its open attribute.
      await act(async () => {
        shell.dataset.gamePhase = 'finished'
      })
      expect(rewardDialog().open).toBe(true)
      expect(
        rewardDialog().querySelector('#achievement-award-container')
      ).toHaveTextContent('First specimen')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
      })
      await advance(16)
      await advance(700)
      await advance(500)
      expect(rewardDialog().open).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      shell.remove()
    }
  })

  it('unmounting while a reward is parked disconnects the presentable-wait observer', async () => {
    const { unmount } = render(<AppNotifications modal />)
    const sheet = document.createElement('dialog')
    sheet.setAttribute('data-game-sheet', '')
    document.body.appendChild(sheet)
    try {
      act(() => {
        bridge()([achievement()])
      })
      expect(rewardDialog().open).toBe(false)
      const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
      unmount()
      expect(disconnect).toHaveBeenCalled()
    } finally {
      sheet.remove()
    }
  })

  it('Strict Mode replay keeps the drain alive: a reward queued after mount displays and drains', async () => {
    // Strict Mode replays mount effects (setup -> cleanup -> setup) without
    // unmounting; the replayed cleanup must not leave the new lifetime
    // cancelled — rewards queued AFTER the replay must display and drain.
    render(
      <StrictMode>
        <AppNotifications modal />
      </StrictMode>
    )
    act(() => {
      bridge()([
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ])
    })

    expect(rewardDialog().open).toBe(true)
    expect(
      rewardDialog().querySelector('#achievement-award-container')
    ).toHaveTextContent('First specimen')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(
      rewardDialog().querySelector('#achievement-award-container')
    ).toHaveTextContent('Second specimen')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)
    expect(rewardDialog().open).toBe(false)
  })

  it('Strict Mode replay drains a pre-hydration backlog of two rewards in order', async () => {
    // The first lifetime consumes the backlog and starts draining card 1;
    // the Strict Mode replay invalidates that drain mid-card. The replayed
    // lifetime must still present card 1 AND resume the queue for card 2
    // — no stranded rewards, no duplicate delivery, no stale timers.
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    window.__cetusNotificationBacklog = {
      achievements: [
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ],
      challenges: [],
    }
    render(
      <StrictMode>
        <AppNotifications modal />
      </StrictMode>
    )

    expect(rewardDialog().open).toBe(true)
    expect(
      rewardDialog().querySelector('#achievement-award-container')
    ).toHaveTextContent('First specimen')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().open).toBe(true)
    expect(
      rewardDialog().querySelector('#achievement-award-container')
    ).toHaveTextContent('Second specimen')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().open).toBe(false)
    // No duplicate delivery: exactly one showModal per card.
    expect(showModal).toHaveBeenCalledTimes(2)
    // No stale timers after the queue drained.
    expect(vi.getTimerCount()).toBe(0)
  })

  it('Strict Mode replay resumes a pre-hydration challenge batch: both cards display in order', async () => {
    // A challenge payload consumed by the first lifetime is dequeued card
    // by card: when the replay invalidates the drain mid-batch, the batch's
    // remaining cards must still be queued so the replayed lifetime can
    // resume them — no lost card, no duplicate, no stale timers.
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    window.__cetusNotificationBacklog = {
      achievements: [],
      challenges: [
        challengeUpdate({
          completedChallenges: [
            {
              id: 'c1',
              name: 'Warm Up',
              description: 'Play 2 games today',
              icon: '🎮',
              xpReward: 10,
            },
            {
              id: 'c2',
              name: 'Marathon',
              description: 'Play 5 games today',
              icon: '🏃',
              xpReward: 20,
            },
          ],
          xpEarned: 30,
          levelUp: true,
          newLevel: 3,
        }),
      ],
    }
    render(
      <StrictMode>
        <AppNotifications modal />
      </StrictMode>
    )

    expect(rewardDialog().open).toBe(true)
    expect(rewardDialog().querySelector('#challenge-name')).toHaveTextContent(
      'Warm Up'
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().open).toBe(true)
    expect(rewardDialog().querySelector('#challenge-name')).toHaveTextContent(
      'Marathon'
    )
    // Level-up is only flagged on the batch's last card.
    expect(screen.getByText(/LEVEL UP/i).parentElement).not.toHaveClass(
      'hidden'
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().open).toBe(false)
    // No duplicate delivery: exactly one showModal per card.
    expect(showModal).toHaveBeenCalledTimes(2)
    // No stale timers after the queue drained.
    expect(vi.getTimerCount()).toBe(0)
    showModal.mockRestore()
  })

  it('Strict Mode legacy replay keeps the two-card backlog on the legacy path', async () => {
    // The setup-time drain kick is modal-only: on a legacy Strict Mode
    // mount the replayed lifetime must NOT steal queued cards into the
    // never-mounted modal presentation — both cards display through the
    // legacy overlay path exactly as before the modal option existed.
    window.__cetusNotificationBacklog = {
      achievements: [
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ],
      challenges: [],
    }
    render(
      <StrictMode>
        <AppNotifications />
      </StrictMode>
    )

    expect(
      screen.getByRole('button', { name: 'Dismiss achievement' })
    ).toHaveTextContent('First specimen')

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss achievement' })
      )
    })
    // Exit ramp + the legacy 1s queue gap, then card 2 through the SAME
    // legacy path.
    await advance(16)
    await advance(700)
    await advance(500)
    await advance(1000)

    expect(
      screen.getByRole('button', { name: 'Dismiss achievement' })
    ).toHaveTextContent('Second specimen')
    expect(document.getElementById('achievement-award-overlay')).not.toBeNull()
    expect(
      document.querySelector('dialog[data-cetus-reward-dialog]')
    ).toBeNull()
  })

  it('achievement cards expose a visible Continue button that dismisses through the same path', async () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([achievement()])
    })

    expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().open).toBe(false)
    expect(
      screen.queryByRole('button', { name: 'Dismiss achievement' })
    ).not.toBeInTheDocument()
  })

  it('calls showModal once per card; Continue-less dismissal shows the next queued achievement in the same dialog', async () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    render(<AppNotifications modal />)
    act(() => {
      bridge()([
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ])
    })

    expect(showModal).toHaveBeenCalledTimes(1)
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss achievement' })
      )
    })
    // Entrance (rAF frame + 700ms), exit ramp (500ms), then the next card
    // opens in the SAME dialog.
    await advance(16)
    await advance(700)
    await advance(500)

    expect(showModal).toHaveBeenCalledTimes(2)
    expect(
      rewardDialog().querySelector('#achievement-award-container')
    ).toHaveTextContent('Second specimen')
    showModal.mockRestore()
  })

  it('shows a challenge arriving during an achievement only after the achievement is dismissed', async () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([achievement()])
    })
    act(() => {
      window.showChallengeComplete?.(challengeUpdate())
    })

    // The dialog shows the achievement; the challenge waits in its queue.
    expect(
      rewardDialog().querySelector('#achievement-award-container')
    ).not.toBeNull()
    expect(rewardDialog().querySelector('#challenge-complete-card')).toBeNull()

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss achievement' })
      )
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(
      rewardDialog().querySelector('#challenge-complete-card')
    ).not.toBeNull()
    expect(rewardDialog().querySelector('#challenge-name')).toHaveTextContent(
      'Warm Up'
    )
    // The dialog carries the challenge's accessible name and is the ONLY
    // modal: no nested dialog role/aria-modal inside it.
    expect(rewardDialog()).toHaveAccessibleName('Warm Up')
    expect(rewardDialog().querySelector('[role="dialog"]')).toBeNull()
    expect(rewardDialog().querySelector('[aria-modal]')).toBeNull()
  })

  it('starts the auto-dismiss timer only when the card is shown', async () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ])
    })

    // The first card auto-dismisses 5s after ITS show...
    await advance(16)
    await advance(700)
    await advance(5000)
    await advance(500)
    // ...and the queued card did NOT burn its timer while waiting: it
    // survives its own full 5s window after it actually shows.
    await advance(4999)
    expect(
      rewardDialog().querySelector('#achievement-award-container')
    ).toHaveTextContent('Second specimen')
    await advance(1)
    await advance(500)
    expect(rewardDialog().open).toBe(false)
    expect(
      screen.queryByRole('button', { name: 'Dismiss achievement' })
    ).not.toBeInTheDocument()
  })

  it('dismisses through the same path on dialog cancel (Escape)', async () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([achievement()])
    })

    // Native cancel listener (jsdom does not synthesize Escape-on-dialog).
    await act(async () => {
      rewardDialog().dispatchEvent(new Event('cancel'))
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().open).toBe(false)
    expect(
      screen.queryByRole('button', { name: 'Dismiss achievement' })
    ).not.toBeInTheDocument()
  })

  it('dismisses on a backdrop click', async () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([achievement()])
    })

    // A ::backdrop click targets the dialog element itself.
    await act(async () => {
      fireEvent.click(rewardDialog())
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().open).toBe(false)
  })

  it('Continue dismisses a challenge and the next batch card follows in the same dialog', async () => {
    render(<AppNotifications modal />)
    act(() => {
      window.showChallengeComplete?.(
        challengeUpdate({
          completedChallenges: [
            {
              id: 'c1',
              name: 'Warm Up',
              description: 'Play 2 games today',
              icon: '🎮',
              xpReward: 10,
            },
            {
              id: 'c2',
              name: 'Marathon',
              description: 'Play 5 games today',
              icon: '🏃',
              xpReward: 20,
            },
          ],
          xpEarned: 30,
          levelUp: true,
          newLevel: 3,
        })
      )
    })

    expect(
      rewardDialog().querySelector('#challenge-complete-card')
    ).not.toBeNull()
    expect(rewardDialog().querySelector('#challenge-name')).toHaveTextContent(
      'Warm Up'
    )
    // Level-up is only flagged on the last card of the batch.
    expect(screen.getByText(/LEVEL UP/i).parentElement).toHaveClass('hidden')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().querySelector('#challenge-name')).toHaveTextContent(
      'Marathon'
    )
    expect(screen.getByText(/LEVEL UP/i).parentElement).not.toHaveClass(
      'hidden'
    )
    expect(screen.getByText('3')).toHaveAttribute('id', 'new-level')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    await advance(500)
    expect(rewardDialog().open).toBe(false)
  })

  it('bumps the presentational data-seq display counter on every card', async () => {
    render(<AppNotifications modal />)
    act(() => {
      bridge()([
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ])
    })

    expect(rewardDialog().dataset.seq).toBe('1')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    // Entrance (rAF frame + 700ms), exit ramp (500ms), then the next
    // card activates in the SAME dialog with the counter bumped again.
    await advance(16)
    await advance(700)
    await advance(500)

    expect(rewardDialog().dataset.seq).toBe('2')
  })

  it('unmount during the entrance ramp cancels the card: nothing further shows and no timers stay pending', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    const { unmount } = render(<AppNotifications modal />)
    act(() => {
      bridge()([
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ])
    })
    // Card 1 shown; the entrance rAF has NOT fired yet — the fake-timer
    // queue holds it plus the 5s auto-dismiss timer.
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(2)
    // A cancelled card must never complete its presentation (close).
    const closeEvents: Event[] = []
    rewardDialog().addEventListener('close', event => closeEvents.push(event))

    unmount()
    // Let the cancelled routines run to their exits.
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      vi.runAllTimers()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(vi.getTimerCount()).toBe(0)
    // The queued card was NOT dequeued into the dead island.
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(closeEvents).toEqual([])
    expect(unhandled).toEqual([])
    process.off('unhandledRejection', onUnhandled)
    showModal.mockRestore()
  })

  it('unmount during the exit ramp cancels the card: nothing further shows and no timers stay pending', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    const { unmount } = render(<AppNotifications modal />)
    act(() => {
      bridge()([
        achievement(),
        achievement({ id: 'a2', name: 'Second specimen' }),
      ])
    })
    const closeEvents: Event[] = []
    rewardDialog().addEventListener('close', event => closeEvents.push(event))
    // Dismiss -> entrance completes -> the exit ramp timer is the only
    // pending timer: this is the suspended-at-the-exit state.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    })
    await advance(16)
    await advance(700)
    expect(vi.getTimerCount()).toBe(1)

    unmount()
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      vi.runAllTimers()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(vi.getTimerCount()).toBe(0)
    // The queued card was NOT dequeued into the dead island.
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(closeEvents).toEqual([])
    expect(unhandled).toEqual([])
    process.off('unhandledRejection', onUnhandled)
    showModal.mockRestore()
  })
})
