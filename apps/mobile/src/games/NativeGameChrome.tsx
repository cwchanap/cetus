import { Badge, Button, Card, Heading } from '@cetus/ui'
import { ActivityIndicator, Text, View } from 'react-native'
import type {
  GameSessionActions,
  GameSessionCapabilities,
  GameSessionResult,
  GameSessionSnapshot,
} from '@cetus/app-core'
import { formatTime } from '@cetus/games/shared/utils'

import type { NativeGameProjection } from './registry'
import type { NativeRewardBanner } from './rewards'

/** Latest committed reward delivery shown in one mounted-account banner. */
export type { NativeRewardBanner } from './rewards'

export interface NativeGameChromeProps {
  snapshot: GameSessionSnapshot<NativeGameProjection>
  actions: GameSessionActions
  capabilities: GameSessionCapabilities
  rewardBanner: NativeRewardBanner | null
  /** Finished-run outcome label from the port (e.g. "Cleared"). */
  outcomeLabel?: string | null
  /** Sign-in destination for the 401 CTA (future scores only). */
  onSignIn?: () => void
  /** The host's identity-verified credential binding is still in flight:
   * every action is withheld for a truthful loading state — an enabled
   * Start would just sit there doing nothing. */
  bindingPending?: boolean
}

/**
 * Honest unconfirmed-save copy per public failure code. A NETWORK_ERROR may
 * have dropped before OR after the request was sent, and a server that
 * received it may still have committed — uncertain outcomes never claim
 * which. Received rejections are known not to have committed. Nothing ever
 * auto-retries: the single POST is all there was.
 */
function unconfirmedSaveMessage(code: GameSessionResult['saveCode']): string {
  switch (code) {
    case 'NETWORK_ERROR':
      return 'Score not confirmed — the connection failed. It may still have been saved.'
    case 'UNAUTHENTICATED':
      return 'Score not saved — you are signed out.'
    case 'SCORE_REJECTED':
      return 'Score not saved — the submission was rejected.'
    case 'SCORE_CONTEXT_UNAVAILABLE':
      // ONE shared public code, TWO honest sources: the host's fail-closed
      // credential binding (nothing was ever sent) and the server's
      // context-storage refusal (the request WAS sent, the save was
      // refused). The copy must be true for both — no transport claim in
      // either direction, no sign-out claim, and the sign-in CTA stays
      // bound to UNAUTHENTICATED only.
      return 'Score not saved — the account context needed to save was unavailable.'
    default:
      return code ? `Score not confirmed (${code})` : 'Score not confirmed'
  }
}

/**
 * Minimal shared native chrome: score, time, start/pause/reset/replay and
 * one result sheet plus one reward banner. Board rendering belongs to each
 * game's ported view — this is deliberately not a web GameScreen port.
 */
export function NativeGameChrome({
  snapshot,
  actions,
  capabilities,
  rewardBanner,
  outcomeLabel,
  onSignIn,
  bindingPending = false,
}: NativeGameChromeProps) {
  // Sudoku-style games count up via projected.clock; countdown games use
  // the session's timeRemaining snapshot.
  const time =
    typeof snapshot.projected.clock === 'number'
      ? snapshot.projected.clock
      : snapshot.timeRemaining
  const { status, result } = snapshot

  return (
    <View className="gap-3 p-4">
      <View className="flex-row items-center justify-between gap-2">
        <Badge variant="secondary" size="sm">
          Score {snapshot.score}
        </Badge>
        <Text
          testID="game-time"
          className="font-display text-base text-cetus-ink"
        >
          {formatTime(time)}
        </Text>
        <Badge variant="outline" size="sm">
          {status}
        </Badge>
      </View>

      {bindingPending ? (
        <View testID="host-binding" className="flex-row items-center gap-2">
          <ActivityIndicator size="small" />
          <Text className="font-sans text-sm text-cetus-ink-muted">
            Preparing game…
          </Text>
        </View>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          {status === 'idle' ? (
            <Button
              variant="primary"
              accessibilityLabel="Start game"
              onPress={actions.start}
            >
              Start
            </Button>
          ) : null}
          {status === 'running' && capabilities.pausable ? (
            <Button
              variant="outline"
              accessibilityLabel="Pause game"
              onPress={actions.pause}
            >
              Pause
            </Button>
          ) : null}
          {status === 'paused' && capabilities.pausable ? (
            <Button
              variant="primary"
              accessibilityLabel="Resume game"
              onPress={actions.resume}
            >
              Resume
            </Button>
          ) : null}
          {status !== 'idle' &&
          status !== 'finished' &&
          capabilities.resettable ? (
            <Button
              variant="ghost"
              accessibilityLabel="Reset game"
              onPress={actions.reset}
            >
              Reset
            </Button>
          ) : null}
          {status === 'finished' ? (
            <Button
              variant="primary"
              accessibilityLabel="Play again"
              onPress={actions.start}
            >
              Play again
            </Button>
          ) : null}
        </View>
      )}

      {rewardBanner ? (
        <Card variant="sci-fi" className="gap-1 p-3">
          <View testID="reward-banner" className="gap-0.5">
            {(rewardBanner.achievements ?? []).map(achievement => (
              <Text
                key={`achievement-${achievement.id}`}
                className="font-sans text-sm text-cetus-ink"
              >
                {achievement.icon} Achievement unlocked — {achievement.name}
              </Text>
            ))}
            {(rewardBanner.challenges?.completedChallenges ?? []).map(
              challenge => (
                <Text
                  key={`challenge-${challenge.id}`}
                  className="font-sans text-sm text-cetus-ink"
                >
                  {challenge.icon} Challenge complete — {challenge.name}
                </Text>
              )
            )}
          </View>
        </Card>
      ) : null}

      {status === 'finished' && result ? (
        <Card variant="sci-fi" className="gap-2 p-4">
          <Heading level={5} variant="section" align="center">
            Run complete
          </Heading>
          {outcomeLabel ? (
            <Text
              testID="result-outcome"
              className="text-center font-display text-lg text-cetus-ink"
            >
              {outcomeLabel}
            </Text>
          ) : null}
          <Text
            testID="final-score"
            className="text-center font-display text-2xl text-cetus-ink"
          >
            {result.score}
          </Text>
          {result.saveStatus === 'pending' ? (
            <Text
              testID="result-save-status"
              className="text-center font-sans text-xs text-cetus-ink-muted"
            >
              Saving score…
            </Text>
          ) : null}
          {result.saveStatus === 'saved' ? (
            <Text
              testID="result-save-status"
              className="text-center font-sans text-xs text-cetus-ink-muted"
            >
              Score saved
            </Text>
          ) : null}
          {result.saveStatus === 'unconfirmed' ? (
            <>
              <Text
                testID="result-save-status"
                className="text-center font-sans text-xs text-cetus-ink-muted"
              >
                {unconfirmedSaveMessage(result.saveCode)}
              </Text>
              {/* The 401 CTA promises future scores only — the finished
                  run was never saved and is never re-submitted. */}
              {result.saveCode === 'UNAUTHENTICATED' && onSignIn ? (
                <Button
                  variant="outline"
                  accessibilityLabel="Sign in to save future scores"
                  onPress={onSignIn}
                >
                  Sign in to save future scores
                </Button>
              ) : null}
            </>
          ) : null}
        </Card>
      ) : null}
    </View>
  )
}
