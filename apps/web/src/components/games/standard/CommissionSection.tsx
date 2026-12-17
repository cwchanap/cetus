import { useEffect, useRef, type JSX } from 'react'
import { useRemoteData, type UseRemoteDataResult } from '@cetus/app-core'
import { createApiClient, type ApiClient } from '@cetus/api-client/api-client'
import type { UserChallengeProgress } from '@cetus/shared/challenges'
import { GAMES, type GameID } from '@cetus/shared/games'

const defaultClient: Pick<ApiClient, 'getChallenges'> = createApiClient()

function moveFocusOutOfCommissionError() {
  document.activeElement
    ?.closest('.std-commission .std-sheet-error')
    ?.closest('dialog[data-game-sheet]')
    ?.querySelector<HTMLElement>('.std-sheet-title')
    ?.focus({ preventScroll: true })
}

export interface UseGameCommissionOptions {
  gameId: GameID
  signedIn: boolean
  recordsOpen: boolean
  /** Version counter from useRunRecords; a change means a score save settled. */
  saveSettledVersion: number
  client?: Pick<ApiClient, 'getChallenges'>
}

export type UseGameCommissionResult = UseRemoteDataResult<
  UserChallengeProgress[]
>

/**
 * Today's game-related commissions for the Records sheet (HPA-1291): one
 * separate useRemoteData request keyed by game ID and signed-in state,
 * enabled only while signed in with Records open. The hook's own abort,
 * generation and refresh behavior are reused; a failed request never
 * affects the leaderboard request.
 */
export function useGameCommission({
  gameId,
  signedIn,
  recordsOpen,
  saveSettledVersion,
  client = defaultClient,
}: UseGameCommissionOptions): UseGameCommissionResult {
  const commission = useRemoteData<UserChallengeProgress[]>(
    async signal => {
      const data = await client.getChallenges({ signal })
      if (!Array.isArray(data?.challenges)) {
        throw new Error('Unexpected challenges response shape')
      }
      return data.challenges
        .filter(challenge => !challenge.gameId || challenge.gameId === gameId)
        .map(challenge => ({
          ...challenge,
          completedAt:
            challenge.completedAt === null
              ? null
              : new Date(challenge.completedAt),
        }))
    },
    ['records', 'commission', gameId, signedIn],
    signedIn && recordsOpen
  )

  const { refresh } = commission
  const previousSaveSettledVersion = useRef(saveSettledVersion)
  useEffect(() => {
    if (saveSettledVersion === previousSaveSettledVersion.current) {
      return
    }
    previousSaveSettledVersion.current = saveSettledVersion
    if (signedIn && recordsOpen) {
      moveFocusOutOfCommissionError()
      refresh()
    }
  }, [refresh, recordsOpen, saveSettledVersion, signedIn])

  return commission
}

export type CommissionSectionProps = UseGameCommissionOptions

/**
 * Shared "Today's commission" Records section (HPA-1291): eligible games
 * (Tetris, Bejeweled, 2048) render it after the leaderboard and before Back.
 * Guests get a sign-in prompt without a request; signed-in players see
 * loading, game-related commissions, the empty catalogue hint, or a
 * retryable error that leaves the rest of Records untouched and keeps
 * focus inside the sheet when the error unmounts.
 */
export function CommissionSection({
  gameId,
  signedIn,
  recordsOpen,
  saveSettledVersion,
  client,
}: CommissionSectionProps): JSX.Element {
  const commission = useGameCommission({
    gameId,
    signedIn,
    recordsOpen,
    saveSettledVersion,
    client,
  })
  const gameName = GAMES.find(game => game.id === gameId)?.name ?? 'this game'
  const challenges = commission.data

  const retry = () => {
    moveFocusOutOfCommissionError()
    commission.refresh()
  }
  const commissionStatus = !signedIn
    ? ''
    : commission.loading
      ? challenges === undefined
        ? 'Loading today’s commissions…'
        : 'Refreshing today’s commissions…'
      : challenges !== undefined
        ? challenges.length === 0
          ? `No ${gameName} commissions today.`
          : 'Today’s commissions loaded.'
        : ''

  return (
    <section className="std-commission" aria-label="Today's commission">
      <div className="sr-only" role="status" aria-live="polite">
        {commissionStatus}
      </div>
      <div className="std-sheet-top">
        <span className="std-kicker">Today's commission</span>
        {commission.loading && challenges !== undefined ? (
          <span className="std-label">Refreshing…</span>
        ) : null}
      </div>
      {!signedIn ? (
        <>
          <p className="std-help-content">
            Sign in to track daily commissions and earn XP.
          </p>
          <a href="/login" className="std-commission-signin">
            Sign in to track daily commissions
          </a>
        </>
      ) : (
        <>
          {commission.error !== null && (
            <div className="std-sheet-error" role="status">
              Commissions are unavailable.{' '}
              <button type="button" onClick={retry}>
                Retry
              </button>
            </div>
          )}
          {commission.loading && challenges === undefined ? (
            <p className="std-help-content">Loading today’s commissions…</p>
          ) : challenges !== undefined ? (
            challenges.length === 0 ? (
              <p className="std-help-content">
                No {gameName} commissions today. Explore the catalogue for
                today’s challenges.
              </p>
            ) : (
              <div className="std-commission-list">
                {challenges.map(challenge => {
                  const progress =
                    challenge.targetValue > 0
                      ? Math.min(
                          100,
                          (challenge.currentValue / challenge.targetValue) * 100
                        )
                      : 0
                  return (
                    <article
                      key={challenge.challengeId}
                      className="std-commission-card"
                    >
                      <div className="std-commission-head">
                        <span aria-hidden="true">{challenge.icon}</span>
                        <span className="std-commission-name">
                          {challenge.name}
                        </span>
                        <span className="std-label std-commission-xp">
                          +{challenge.xpReward} XP
                        </span>
                      </div>
                      <p className="std-help-content">
                        {challenge.description}
                      </p>
                      <progress
                        max={100}
                        value={progress}
                        aria-label={`${challenge.name} progress`}
                      />
                      <p className="std-label">
                        {challenge.completed
                          ? 'Completed'
                          : `${challenge.currentValue} / ${challenge.targetValue}`}
                      </p>
                    </article>
                  )
                })}
              </div>
            )
          ) : null}
        </>
      )}
    </section>
  )
}
