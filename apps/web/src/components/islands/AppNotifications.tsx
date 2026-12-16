import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
} from 'react'
import type { AchievementNotification } from '@cetus/shared/achievements'
import type { ChallengeUpdatesPayload } from '@cetus/shared/api-dto'
import { cn } from '@cetus/ui'
// Deep paths: these components ship a stylesheet, so importing them
// through the barrel would attach that CSS to every barrel consumer.
import { AchievementAwardCard } from '@cetus/ui/components/achievement-award'
import { ChallengeCompleteCard } from '@cetus/ui/components/challenge-complete'
import {
  getRewardReducedMotion,
  onRewardReducedMotionChange,
} from '@/lib/reducedMotion'
import { REWARD_DIALOG_OPEN_EVENT } from '@/lib/rewardEvents'
import './AppNotifications.css'

/**
 * Web-owned notification island (HPA-379 Stage 4). One mount per page,
 * either in AppLayout's default notifications slot or a game page's
 * `slot="notifications"` fragment. Owns the achievement and
 * challenge-complete queues and registers the `window.showAchievementAward`
 * / `window.showChallengeComplete` bridge consumed by the score service and
 * game initializers; the globals are removed again on unmount.
 */
interface ChallengeView {
  challenge: ChallengeUpdatesPayload['completedChallenges'][number]
  levelUp: boolean
  newLevel?: number
}

/** The card currently presented in the modal reward dialog. */
type ModalReward =
  | { kind: 'achievement'; achievement: AchievementNotification }
  | { kind: 'challenge'; view: ChallengeView }

export interface AppNotificationsProps {
  /**
   * Present rewards in ONE native modal dialog instead of the legacy
   * fixed overlays (standard-shell routes, opt-in via AppLayout's
   * `rewardModal`). Default false keeps the legacy div presentation
   * byte-identical for the remaining legacy routes that observe its ids,
   * classes and styles.
   */
  modal?: boolean
}

export function AppNotifications({ modal = false }: AppNotificationsProps) {
  // --- Modal reward presentation (standard-shell routes only) ---
  // ONE persistent dialog serializes both queues: achievements drain
  // first, then each challenge payload card-by-card, re-checking both
  // queues after every card. The card markup inside is the same the
  // legacy overlays render (same ids and classes), so styling and
  // identifiers survive the presentation switch.
  const [modalReward, setModalReward] = useState<ModalReward | null>(null)
  const [reducedMotion, setReducedMotion] = useState(false)
  const reducedMotionRef = useRef(reducedMotion)
  const enteredModalRewardRef = useRef<ModalReward | null>(null)
  const rewardDialogRef = useRef<HTMLDialogElement | null>(null)
  const rewardContainerRef = useRef<HTMLDivElement | null>(null)

  // Route-scoped reduced motion announced by the mounted game island (2048
  // forwards its effective in-mount value; other routes keep baseline).
  // Rewards stay static while the scoped value is true.
  useEffect(() => {
    const sync = (value: boolean | null) => setReducedMotion(value === true)
    sync(getRewardReducedMotion())
    return onRewardReducedMotionChange(sync)
  }, [])

  useEffect(() => {
    reducedMotionRef.current = reducedMotion
  }, [reducedMotion])

  const rewardBusyRef = useRef(false)
  const rewardGenerationRef = useRef(0)
  const dismissRewardRef = useRef<(() => void) | null>(null)
  const rewardCardDoneRef = useRef<(() => void) | null>(null)
  // Disconnects the parked presentable-wait's MutationObserver and
  // releases its promise; set only while a wait is parked.
  const rewardWaitCleanupRef = useRef<(() => void) | null>(null)

  const dismissReward = useCallback(() => {
    dismissRewardRef.current?.()
  }, [])

  const showReward = useCallback((reward: ModalReward) => {
    // The queue parks until the presentation effect has shown, animated
    // and closed the card — resolution happens after dialog.close(), so
    // the next showModal can never race the previous card's exit.
    return new Promise<void>(resolve => {
      rewardCardDoneRef.current = resolve
      setModalReward(reward)
    })
  }, [])

  // A reward is presentable unless a standard-shell game is ACTIVELY
  // RUNNING: on shell routes the persistent game-sheet dialog is open
  // in every non-running phase (Start / Pause / Help / Records /
  // Results) and closed only during live play, so a closed sheet means
  // gameplay owns the keyboard and the board. Opening the modal reward
  // then would block steering (any open dialog owns game keys) while
  // the run keeps moving — the previous run's late reward could kill
  // the current one. Queue until the sheet opens (run stopped: death,
  // pause, …) or the route has no game sheet at all. Observed via
  // MutationObserver so no timer drives the wait.
  const rewardPresentable = (): boolean => {
    const sheet = document.querySelector<HTMLDialogElement>(
      'dialog[data-game-sheet]'
    )
    return !sheet || sheet.open
  }

  const waitForRewardPresentable = useCallback(
    (generation: number) =>
      new Promise<void>(resolve => {
        if (rewardPresentable()) {
          resolve()
          return
        }
        let cleanup: (() => void) | null = null
        const observer = new MutationObserver(() => {
          if (
            generation !== rewardGenerationRef.current ||
            rewardPresentable()
          ) {
            cleanup?.()
          }
        })
        cleanup = () => {
          observer.disconnect()
          if (rewardWaitCleanupRef.current === cleanup) {
            rewardWaitCleanupRef.current = null
          }
          resolve()
        }
        rewardWaitCleanupRef.current = cleanup
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['open'],
        })
      }),
    []
  )

  const processRewardQueue = useCallback(async () => {
    // A card is awaiting (or finishing) its presentation — never dequeue
    // a second reward behind it. After a Strict Mode replay this wait
    // belongs to the previous lifetime's card; the replayed lifetime
    // presents that card and the queue resumes from its completion kick.
    if (rewardCardDoneRef.current) {
      return
    }
    if (rewardBusyRef.current) {
      return
    }
    rewardBusyRef.current = true
    // Capture the generation at drain start: if this lifetime is
    // invalidated mid-drain (unmount or a Strict Mode replay), the checks
    // below go stale and the drain exits without dequeuing another reward.
    const generation = rewardGenerationRef.current
    while (
      generation === rewardGenerationRef.current &&
      (achievementQueueRef.current.length > 0 ||
        challengeQueueRef.current.length > 0)
    ) {
      // Park BEFORE dequeuing while a run is live: the card stays in
      // its queue (resumable after a Strict Mode replay, never burned
      // by auto-dismiss timers), and steering stays with the player.
      // The presentable fast path stays synchronous (no await) so
      // ordinary stacked presentation is unchanged.
      if (!rewardPresentable()) {
        await waitForRewardPresentable(generation)
        if (generation !== rewardGenerationRef.current) {
          break
        }
      }
      const nextAchievement = achievementQueueRef.current.shift()
      if (nextAchievement) {
        await showReward({
          kind: 'achievement',
          achievement: nextAchievement,
        })
        if (generation !== rewardGenerationRef.current) {
          break
        }
      }
      const headChallenge = challengeQueueRef.current[0]
      if (headChallenge) {
        const completedChallenges = Array.isArray(
          headChallenge.completedChallenges
        )
          ? headChallenge.completedChallenges
          : []
        if (completedChallenges.length === 0) {
          challengeQueueRef.current.shift()
          continue
        }
        const [next, ...remaining] = completedChallenges
        const isLast = remaining.length === 0
        // Take ONE card per iteration — a batch's remaining cards stay in
        // the queue, so an invalidated drain (Strict Mode replay) leaves
        // them resumable by the replacement drain; the payload is only
        // dequeued once its last card has been taken.
        if (isLast) {
          challengeQueueRef.current.shift()
        } else {
          challengeQueueRef.current[0] = {
            ...headChallenge,
            completedChallenges: remaining,
          }
        }
        await showReward({
          kind: 'challenge',
          view: {
            challenge: next,
            levelUp: isLast ? headChallenge.levelUp : false,
            newLevel: isLast ? headChallenge.newLevel : undefined,
          },
        })
        if (generation !== rewardGenerationRef.current) {
          break
        }
      }
    }
    // Only the CURRENT generation's drain may clear the busy flag — an
    // invalidated drain must not clobber the flag of the drain that
    // replaced it (cleanup already reset it for the new lifetime).
    if (generation === rewardGenerationRef.current) {
      rewardBusyRef.current = false
    }
  }, [showReward, waitForRewardPresentable])

  // Per-lifetime drain ownership. Cleanup invalidates the CURRENT
  // generation and releases the queue wait as cancelled, so an in-flight
  // drain exits without dequeuing another reward (a plain resolve would
  // make it present the next card against nothing); it also clears the
  // busy flag so the new lifetime never inherits a stuck queue. Setup
  // kicks the drain on EVERY modal lifetime — a Strict Mode replay
  // (setup -> cleanup -> setup without unmounting) finds no backlog to
  // re-consume, so without this kick rewards stranded by the invalidated
  // drain would wait for the next notification. MODAL ONLY: in legacy
  // mode a kick would steal the legacy queues' next cards into the never
  // mounted modal presentation, losing them. The pending-card gate inside
  // processRewardQueue keeps that kick from dequeuing behind a card whose
  // presentation is still outstanding (the released-but-set wait ref is
  // the signal); that card's presentation completes under the new
  // lifetime and its completion kick resumes the queue there.
  useEffect(() => {
    if (modal) {
      void processRewardQueue()
    }
    return () => {
      rewardGenerationRef.current += 1
      // Parked mid-run with no further mutation coming, the wait's
      // observer would otherwise stay attached to documentElement for
      // the page's life; disconnect it and release the drain (the
      // generation bump above makes it exit without dequeuing).
      rewardWaitCleanupRef.current?.()
      rewardWaitCleanupRef.current = null
      rewardCardDoneRef.current?.()
      rewardBusyRef.current = false
    }
  }, [modal, processRewardQueue])

  // Modal lifecycle: identical pacing to the legacy overlay (entrance
  // ramp -> dismissal wait -> exit ramp), but showModal() starts it and
  // close() ends it — the close event is what lets a deferred game sheet
  // open (GameSheet's foreign-dialog deferral). All card timers start
  // only after showModal() actually happened, so a queued reward never
  // burns its auto-dismiss while waiting.
  useEffect(() => {
    if (!modalReward) {
      return
    }
    const dialog = rewardDialogRef.current
    if (!dialog) {
      return
    }
    const container = rewardContainerRef.current
    const skipMotion = reducedMotionRef.current
    // Once this card's presentation lifecycle starts, later effective
    // reduced-motion flips must never re-apply the hidden entrance classes.
    enteredModalRewardRef.current = modalReward

    let cancelled = false
    let autoDismissTimer: number | undefined
    let entranceFrame = 0
    let entranceTimer: number | undefined
    let exitTimer: number | undefined
    let resolveEntrance: (() => void) | null = null
    let resolveExit: (() => void) | null = null
    let resolveDismissed: (() => void) | null = null
    // Presentational-only display marker: a monotonic counter bumped on
    // every card activation, so E2E can tell a NEW display from the same
    // card still exiting even when both cards share a display name.
    dialog.dataset.seq = String(Number(dialog.dataset.seq ?? '0') + 1)
    document.dispatchEvent(new CustomEvent(REWARD_DIALOG_OPEN_EVENT))
    dialog.showModal()

    const dismissed = new Promise<void>(resolve => {
      let resolved = false
      const resolveOnce = () => {
        if (!resolved) {
          resolved = true
          resolve()
        }
      }
      resolveDismissed = resolveOnce
      autoDismissTimer = window.setTimeout(resolveOnce, 5000)
      dismissRewardRef.current = () => {
        window.clearTimeout(autoDismissTimer)
        resolveOnce()
      }
    })

    const run = async () => {
      // Challenge cards run no entrance/exit animation (their container
      // carries no ref or transition styles — legacy dismissal cleared
      // the card immediately on Continue), so skip both waits for them
      // instead of holding the dialog open for ramps that never play.
      const isChallenge = modalReward.kind === 'challenge'
      if (!isChallenge && !skipMotion) {
        await new Promise<void>(resolve => {
          resolveEntrance = resolve
          entranceFrame = requestAnimationFrame(() => {
            if (cancelled) {
              return
            }
            if (container) {
              container.style.transform = 'scale(1)'
              container.style.opacity = '1'
            }
            entranceTimer = window.setTimeout(resolve, 700)
          })
        })
      } else if (!isChallenge && container) {
        container.style.transform = ''
        container.style.opacity = ''
      }
      await dismissed
      if (cancelled) {
        return
      }
      if (!isChallenge && !reducedMotionRef.current) {
        if (container) {
          container.style.transform = 'scale(0.9)'
          container.style.opacity = '0'
        }
        await new Promise<void>(resolve => {
          resolveExit = resolve
          exitTimer = window.setTimeout(resolve, 500)
        })
      }
      if (cancelled) {
        return
      }
      dialog.close()
      setModalReward(null)
      rewardCardDoneRef.current?.()
      rewardCardDoneRef.current = null
      // Card boundary: the live drain resumes through the resolved wait
      // above; after a Strict Mode replay that drain is dead, so this
      // kick restarts the queue for the remaining rewards under the new
      // lifetime (no-op while a drain is already running).
      void processRewardQueue()
    }

    void run()

    return () => {
      cancelled = true
      dismissRewardRef.current = null
      // Unmount must settle EVERY pending wait so both routines run to
      // their cancelled exits instead of suspending forever: the
      // dismissal wait, the entrance ramp (frame not yet fired) and the
      // exit ramp (timer just cleared). It must also cancel ALL scheduled
      // card work — a card dismissed before its first frame can otherwise
      // still mutate its detached container. The queue wait is released
      // as cancelled by the mount-scope effect above, so the drain exits
      // without dequeuing another reward.
      resolveDismissed?.()
      resolveEntrance?.()
      resolveExit?.()
      if (autoDismissTimer !== undefined) {
        window.clearTimeout(autoDismissTimer)
      }
      if (entranceFrame) {
        cancelAnimationFrame(entranceFrame)
      }
      if (entranceTimer !== undefined) {
        window.clearTimeout(entranceTimer)
      }
      if (exitTimer !== undefined) {
        window.clearTimeout(exitTimer)
      }
    }
  }, [modalReward, processRewardQueue])

  // Escape: native cancel never silently closes the reward; it goes
  // through the same dismissal path (native listener — jsdom and React
  // delegation are not guaranteed to deliver dialog cancel synthetically,
  // same as GameSheet).
  useEffect(() => {
    const dialog = rewardDialogRef.current
    if (!dialog) {
      return
    }
    const onCancel = (event: Event) => {
      event.preventDefault()
      dismissReward()
    }
    dialog.addEventListener('cancel', onCancel)
    return () => {
      dialog.removeEventListener('cancel', onCancel)
    }
  }, [dismissReward])

  // --- Achievement award queue (port of the AchievementAward controller) ---
  const [achievement, setAchievement] =
    useState<AchievementNotification | null>(null)
  const achievementQueueRef = useRef<AchievementNotification[]>([])
  const achievementBusyRef = useRef(false)
  const dismissAchievementRef = useRef<(() => void) | null>(null)
  const awardOverlayRef = useRef<HTMLDivElement | null>(null)
  const awardBackdropRef = useRef<HTMLDivElement | null>(null)
  const awardContainerRef = useRef<HTMLDivElement | null>(null)

  const processAchievementQueue = useCallback(() => {
    const next = achievementQueueRef.current.shift()
    if (!next) {
      achievementBusyRef.current = false
      return
    }

    achievementBusyRef.current = true
    setAchievement(next)
  }, [])

  const enqueueAchievements = useCallback(
    (achievements: AchievementNotification[]) => {
      if (!achievements || achievements.length === 0) {
        return
      }
      achievementQueueRef.current.push(...achievements)
      if (modal) {
        void processRewardQueue()
        return
      }
      if (!achievementBusyRef.current) {
        processAchievementQueue()
      }
    },
    [modal, processAchievementQueue, processRewardQueue]
  )

  // Single-achievement lifecycle: animate in, wait for dismissal (click,
  // Enter/Space or the 5s auto-dismiss), animate out, pace the queue.
  useEffect(() => {
    if (!achievement) {
      return
    }
    const overlay = awardOverlayRef.current
    const backdrop = awardBackdropRef.current
    const container = awardContainerRef.current
    if (!overlay || !backdrop || !container) {
      return
    }

    let cancelled = false
    const skipMotion = reducedMotionRef.current
    let autoDismissTimer: number | undefined
    overlay.style.display = 'flex'

    // Start listening for dismissal before the entrance animation so clicks
    // during the entrance are accepted (parity with the previous controller).
    const dismissed = new Promise<void>(resolve => {
      let resolved = false
      const resolveOnce = () => {
        if (!resolved) {
          resolved = true
          resolve()
        }
      }
      autoDismissTimer = window.setTimeout(resolveOnce, 5000)
      dismissAchievementRef.current = () => {
        window.clearTimeout(autoDismissTimer)
        resolveOnce()
      }
    })

    const run = async () => {
      if (skipMotion) {
        backdrop.style.opacity = '1'
        container.style.transform = 'scale(1)'
        container.style.opacity = '1'
      } else {
        await new Promise<void>(resolve => {
          requestAnimationFrame(() => {
            backdrop.style.opacity = '1'
            container.style.transform = 'scale(1)'
            container.style.opacity = '1'
            setTimeout(resolve, 700)
          })
        })
      }
      await dismissed
      if (cancelled) {
        return
      }
      if (!reducedMotionRef.current) {
        backdrop.style.opacity = '0'
        container.style.transform = 'scale(0.9)'
        container.style.opacity = '0'
        await new Promise(resolve => setTimeout(resolve, 500))
        if (cancelled) {
          return
        }
      }
      overlay.style.display = 'none'
      setAchievement(null)
      setTimeout(() => {
        processAchievementQueue()
      }, 1000)
    }

    void run()

    return () => {
      cancelled = true
      dismissAchievementRef.current = null
      if (autoDismissTimer !== undefined) {
        window.clearTimeout(autoDismissTimer)
      }
    }
  }, [achievement, processAchievementQueue])

  const dismissCurrentAchievement = useCallback(() => {
    dismissAchievementRef.current?.()
  }, [])

  // --- Challenge complete queue (port of the ChallengeComplete controller) ---
  const [challengeView, setChallengeView] = useState<ChallengeView | null>(null)
  const challengeQueueRef = useRef<ChallengeUpdatesPayload[]>([])
  const challengeBusyRef = useRef(false)
  const challengeCardRef = useRef<HTMLDivElement | null>(null)
  const resolveChallengeDismissRef = useRef<(() => void) | null>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)

  const dismissChallenge = useCallback(() => {
    setChallengeView(null)
    const resolver = resolveChallengeDismissRef.current
    resolveChallengeDismissRef.current = null
    resolver?.()
  }, [])

  const processChallengeQueue = useCallback(async () => {
    while (challengeQueueRef.current.length > 0) {
      const data = challengeQueueRef.current[0]
      const completedChallenges = Array.isArray(data.completedChallenges)
        ? data.completedChallenges
        : []
      if (!completedChallenges.length) {
        challengeQueueRef.current.shift()
        continue
      }

      challengeBusyRef.current = true
      for (let i = 0; i < completedChallenges.length; i++) {
        const challenge = completedChallenges[i]
        const isLast = i === completedChallenges.length - 1
        setChallengeView({
          challenge,
          levelUp: isLast ? data.levelUp : false,
          newLevel: isLast ? data.newLevel : undefined,
        })
        await new Promise<void>(resolve => {
          resolveChallengeDismissRef.current = resolve
        })
      }

      challengeQueueRef.current.shift()
      setChallengeView(null)
    }
    challengeBusyRef.current = false
  }, [])

  const enqueueChallenge = useCallback(
    (challengeUpdates: ChallengeUpdatesPayload) => {
      // Parity with the AppLayout stub: a nullish payload would sit at the
      // queue head and throw in processChallengeQueue, never shifted off.
      if (!challengeUpdates) {
        return
      }
      challengeQueueRef.current.push(challengeUpdates)
      if (modal) {
        void processRewardQueue()
        return
      }
      if (!challengeBusyRef.current) {
        void processChallengeQueue()
      }
    },
    [modal, processChallengeQueue, processRewardQueue]
  )

  // Focus management, focus trap and keyboard dismissal while a challenge
  // card is showing.
  useEffect(() => {
    if (!challengeView) {
      return
    }

    previouslyFocusedRef.current = document.activeElement as HTMLElement | null

    const handleKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        dismissChallenge()
        return
      }
      if (event.key !== 'Tab') {
        return
      }

      const card = challengeCardRef.current
      const focusable = card
        ? Array.from(
            card.querySelectorAll<HTMLElement>(
              'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
            )
          ).filter(
            el =>
              !el.hasAttribute('disabled') &&
              el.getAttribute('aria-hidden') !== 'true' &&
              el.offsetParent !== null
          )
        : []
      if (focusable.length === 0) {
        event.preventDefault()
        card?.focus()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || !card?.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !card?.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeydown)
    const frame = requestAnimationFrame(() => {
      const target =
        challengeCardRef.current?.querySelector<HTMLElement>(
          '#challenge-continue'
        ) ?? challengeCardRef.current
      target?.focus()
    })

    return () => {
      document.removeEventListener('keydown', handleKeydown)
      cancelAnimationFrame(frame)
      const previous = previouslyFocusedRef.current
      previouslyFocusedRef.current = null
      if (
        previous &&
        document.contains(previous) &&
        typeof previous.focus === 'function'
      ) {
        previous.focus()
      }
    }
  }, [challengeView, dismissChallenge])

  // Auto-dismiss the challenge card after 5 seconds.
  useEffect(() => {
    if (!challengeView) {
      return
    }
    const timer = window.setTimeout(() => dismissChallenge(), 5000)
    return () => window.clearTimeout(timer)
  }, [challengeView, dismissChallenge])

  const handleChallengeOverlayClick = (event: MouseEvent<HTMLDivElement>) => {
    // Dismiss whenever the click lands outside the card (overlay, backdrop,
    // or the centering wrapper). Clicks inside the card are preserved.
    if (
      challengeCardRef.current &&
      !challengeCardRef.current.contains(event.target as Node)
    ) {
      dismissChallenge()
    }
  }

  const handleRewardDialogClick = (event: MouseEvent<HTMLDialogElement>) => {
    // A native ::backdrop click lands on the dialog element itself; card
    // clicks bubble with a different target and are preserved.
    if (event.target === rewardDialogRef.current) {
      dismissReward()
    }
  }

  // The dialog carries the active reward's accessible name — it is the
  // single modal exposed to assistive technology (no nested dialog role
  // on the card inside).
  const rewardDialogLabel = modalReward
    ? modalReward.kind === 'achievement'
      ? modalReward.achievement.name
      : modalReward.view.challenge.name
    : undefined
  const modalCardEntered =
    modalReward !== null && enteredModalRewardRef.current === modalReward

  // Window bridge: take over from the AppLayout inline stubs, replay any
  // calls that arrived before hydration (the backlog the stubs fill), and
  // clean up on unmount so there is never a second owner of these globals.
  useEffect(() => {
    const backlog = window.__cetusNotificationBacklog
    window.showAchievementAward = enqueueAchievements
    window.showChallengeComplete = enqueueChallenge
    if (backlog) {
      delete window.__cetusNotificationBacklog
      if (backlog.achievements.length > 0) {
        enqueueAchievements(backlog.achievements)
      }
      backlog.challenges.forEach(enqueueChallenge)
    }
    return () => {
      delete window.showAchievementAward
      delete window.showChallengeComplete
    }
  }, [enqueueAchievements, enqueueChallenge])

  return (
    <>
      {!modal && (
        <>
          {/* Achievement Award Overlay */}
          <div
            ref={awardOverlayRef}
            id="achievement-award-overlay"
            className={cn(
              'fixed inset-0 z-50 flex items-center justify-center pointer-events-none',
              reducedMotion && 'reward-reduced-motion'
            )}
            data-reduced-motion={reducedMotion ? 'true' : undefined}
            style={{ display: 'none' }}
          >
            {/* Backdrop */}
            <div
              ref={awardBackdropRef}
              id="achievement-award-backdrop"
              className="absolute inset-0 bg-black/70 backdrop-blur-sm opacity-0 transition-opacity duration-500 pointer-events-none"
            />

            {/* Achievement Award Container */}
            <div
              ref={awardContainerRef}
              id="achievement-award-container"
              className="relative mx-4 transform scale-75 opacity-0 transition-all duration-700 ease-out pointer-events-auto flex items-center justify-center"
            >
              {achievement && (
                <AchievementAwardCard
                  achievement={achievement}
                  onDismiss={dismissCurrentAchievement}
                />
              )}
            </div>
          </div>

          {/* Challenge Complete Overlay */}
          <div
            id="challenge-complete-overlay"
            className={cn(
              'fixed inset-0 z-50',
              !challengeView && 'hidden',
              reducedMotion && 'reward-reduced-motion'
            )}
            data-reduced-motion={reducedMotion ? 'true' : undefined}
            aria-hidden={!challengeView}
            onClick={handleChallengeOverlayClick}
          >
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              data-overlay-backdrop="true"
            />
            <div className="relative flex items-center justify-center min-h-screen p-4">
              {challengeView && (
                <div
                  id="challenge-complete-card"
                  ref={challengeCardRef}
                  className="relative max-w-md w-full"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="challenge-name"
                  tabIndex={-1}
                >
                  <ChallengeCompleteCard
                    challenge={challengeView.challenge}
                    levelUp={challengeView.levelUp}
                    newLevel={challengeView.newLevel}
                    onContinue={dismissChallenge}
                  />
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {modal && (
        <dialog
          ref={rewardDialogRef}
          data-cetus-reward-dialog=""
          /* The spec's overlay ids stay present in the modal presentation
             (final review F7): the dialog carries the ACTIVE overlay's id
             and an inert element carries achievement-award-backdrop. The
             legacy div presentation is unchanged and this remains the one
             notification owner. */
          id={
            modalReward?.kind === 'achievement'
              ? 'achievement-award-overlay'
              : modalReward?.kind === 'challenge'
                ? 'challenge-complete-overlay'
                : undefined
          }
          aria-label={rewardDialogLabel}
          onClick={handleRewardDialogClick}
          data-reduced-motion={reducedMotion ? 'true' : undefined}
          className={cn(
            'm-auto bg-transparent backdrop:bg-black/70 backdrop:backdrop-blur-sm',
            reducedMotion && 'reward-reduced-motion'
          )}
        >
          {modalReward?.kind === 'achievement' && (
            <>
              {/* Visual dimming stays on the dialog's ::backdrop; this
                  element only carries the legacy backdrop id. */}
              <div
                id="achievement-award-backdrop"
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
              />
              <div
                ref={rewardContainerRef}
                id="achievement-award-container"
                className={cn(
                  'relative mx-4 pointer-events-auto flex flex-col items-center justify-center',
                  !reducedMotion && 'transition-all duration-700 ease-out',
                  !reducedMotion &&
                    !modalCardEntered &&
                    'transform scale-75 opacity-0'
                )}
              >
                <AchievementAwardCard
                  achievement={modalReward.achievement}
                  onDismiss={dismissReward}
                />
                {/* Modal presentation always exposes a visible Continue
                    button (parity with the challenge card); the card itself
                    stays a click/Enter dismiss target. */}
                <button
                  type="button"
                  className="mt-4 px-5 py-2 rounded-full bg-cetus-accent text-white font-semibold shadow-lg shadow-cetus-accent/40 hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-cetus-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent transition"
                  onClick={dismissReward}
                >
                  Continue
                </button>
              </div>
            </>
          )}
          {modalReward?.kind === 'challenge' && (
            // The dialog itself is the only modal — no nested dialog role.
            <div
              id="challenge-complete-card"
              className="relative max-w-md w-full"
              tabIndex={-1}
            >
              <ChallengeCompleteCard
                challenge={modalReward.view.challenge}
                levelUp={modalReward.view.levelUp}
                newLevel={modalReward.view.newLevel}
                onContinue={dismissReward}
              />
            </div>
          )}
        </dialog>
      )}
    </>
  )
}

export default AppNotifications
