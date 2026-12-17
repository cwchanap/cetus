import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@cetus/api-client/api-client'
import { ChallengeType } from '@cetus/shared/challenges'
import type {
  ChallengeProgressResponse,
  ChallengesResponse,
} from '@cetus/shared/api-dto'
import { GameID } from '@cetus/shared/games'
import { CommissionSection } from './CommissionSection'

function challenge(
  overrides: Partial<ChallengeProgressResponse> = {}
): ChallengeProgressResponse {
  return {
    challengeId: 'score_bejeweled_200',
    name: 'Gem Hunter',
    description: 'Score 200+ points in Bejeweled',
    icon: '💎',
    type: ChallengeType.SCORE_TARGET,
    gameId: GameID.BEJEWELED,
    targetValue: 200,
    currentValue: 50,
    xpReward: 50,
    difficulty: 'medium',
    completed: false,
    completedAt: null,
    ...overrides,
  }
}

function response(
  challenges: ReturnType<typeof challenge>[]
): ChallengesResponse {
  return {
    challenges,
    xp: 120,
    level: 2,
    xpProgress: 20,
    xpToNextLevel: 80,
    streak: 1,
    resetIn: 3600,
    date: '2026-12-15',
  }
}

function makeClient() {
  return {
    getChallenges: vi.fn<NonNullable<ApiClient['getChallenges']>>(),
  }
}

describe('CommissionSection', () => {
  it('renders a sign-in prompt for guests and never requests commissions', () => {
    const client = makeClient()
    render(
      <CommissionSection
        gameId={GameID.BEJEWELED}
        signedIn={false}
        recordsOpen
        saveSettledVersion={0}
        client={client}
      />
    )
    expect(screen.getByText("Today's commission")).toBeInTheDocument()
    expect(
      screen.getByText('Sign in to track daily commissions and earn XP.')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', {
        name: 'Sign in to track daily commissions',
      })
    ).toHaveAttribute('href', '/login')
    expect(client.getChallenges).not.toHaveBeenCalled()
  })

  it('stays idle while signed in but Records is closed', () => {
    const client = makeClient()
    render(
      <CommissionSection
        gameId={GameID.BEJEWELED}
        signedIn
        recordsOpen={false}
        saveSettledVersion={0}
        client={client}
      />
    )
    expect(client.getChallenges).not.toHaveBeenCalled()
    expect(screen.queryByText(/loading/i)).not.toBeInTheDocument()
  })

  it('loads game-related commissions when signed in with Records open', async () => {
    const client = makeClient()
    client.getChallenges.mockResolvedValue(
      response([
        challenge(),
        challenge({
          challengeId: 'play_2_games',
          name: 'Warm Up',
          description: 'Play 2 games today',
          icon: '🎮',
          type: ChallengeType.PLAY_GAMES,
          gameId: undefined,
          targetValue: 2,
          currentValue: 2,
          xpReward: 30,
          completed: true,
        }),
        challenge({
          challengeId: 'score_tetris_100',
          name: 'Tetris Starter',
          description: 'Score 100+ in Tetris',
          icon: '🔲',
          gameId: GameID.TETRIS,
        }),
      ])
    )
    render(
      <CommissionSection
        gameId={GameID.BEJEWELED}
        signedIn
        recordsOpen
        saveSettledVersion={0}
        client={client}
      />
    )
    await waitFor(() => {
      expect(screen.getByText('Gem Hunter')).toBeInTheDocument()
    })
    expect(screen.getByText('Warm Up')).toBeInTheDocument()
    expect(screen.queryByText('Tetris Starter')).not.toBeInTheDocument()
    expect(screen.getByText('+50 XP')).toBeInTheDocument()
    expect(screen.getByText('50 / 200')).toBeInTheDocument()
    expect(screen.getByText('Completed')).toBeInTheDocument()
    expect(client.getChallenges).toHaveBeenCalledTimes(1)
    const [options] = client.getChallenges.mock.calls[0]
    expect(options?.signal).toBeInstanceOf(AbortSignal)
  })

  it('renders the empty message when only other games have commissions', async () => {
    const client = makeClient()
    client.getChallenges.mockResolvedValue(
      response([
        challenge({
          challengeId: 'score_tetris_100',
          name: 'Tetris Starter',
          gameId: GameID.TETRIS,
        }),
      ])
    )
    render(
      <CommissionSection
        gameId={GameID.BEJEWELED}
        signedIn
        recordsOpen
        saveSettledVersion={0}
        client={client}
      />
    )
    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('aria-live', 'polite')
    await waitFor(() => {
      expect(
        screen.getByText(
          'No Bejeweled commissions today. Explore the catalogue for today’s challenges.'
        )
      ).toBeInTheDocument()
    })
    expect(status).toHaveTextContent('No Bejeweled commissions today.')
    expect(screen.queryByText('Tetris Starter')).not.toBeInTheDocument()
  })

  it('announces loading and completion in one persistent polite status without reading the cards', async () => {
    const client = makeClient()
    let resolveRequest!: (value: ChallengesResponse) => void
    client.getChallenges.mockImplementation(
      () =>
        new Promise<ChallengesResponse>(resolve => {
          resolveRequest = resolve
        })
    )
    render(
      <CommissionSection
        gameId={GameID.BEJEWELED}
        signedIn
        recordsOpen
        saveSettledVersion={0}
        client={client}
      />
    )
    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('aria-live', 'polite')
    expect(status).toHaveTextContent('Loading today’s commissions…')

    await act(async () => {
      resolveRequest(response([challenge()]))
    })
    await waitFor(() => {
      expect(screen.getByText('Gem Hunter')).toBeInTheDocument()
    })
    expect(status).toHaveTextContent('Today’s commissions loaded.')
    expect(status).not.toHaveTextContent('Gem Hunter')
  })

  it('moves focus to the sheet heading when Retry unmounts and keeps it there after success', async () => {
    const client = makeClient()
    let resolveRequest!: (value: ChallengesResponse) => void
    client.getChallenges
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(
        () =>
          new Promise<ChallengesResponse>(resolve => {
            resolveRequest = resolve
          })
      )
    render(
      <dialog open data-game-sheet="">
        <h2 className="std-sheet-title" tabIndex={-1}>
          Records
        </h2>
        <CommissionSection
          gameId={GameID.BEJEWELED}
          signedIn
          recordsOpen
          saveSettledVersion={0}
          client={client}
        />
      </dialog>
    )
    const retry = await screen.findByRole('button', { name: 'Retry' })
    const heading = screen.getByRole('heading', { name: 'Records' })
    retry.focus()
    expect(retry).toHaveFocus()

    fireEvent.click(retry)
    expect(heading).toHaveFocus()
    await act(async () => {
      resolveRequest(response([challenge()]))
    })
    await waitFor(() => {
      expect(screen.getByText('Gem Hunter')).toBeInTheDocument()
    })
    expect(heading).toHaveFocus()
  })

  it('moves focus to the sheet heading when a save-triggered refresh unmounts Retry', async () => {
    const client = makeClient()
    let resolveRequest!: (value: ChallengesResponse) => void
    client.getChallenges
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(
        () =>
          new Promise<ChallengesResponse>(resolve => {
            resolveRequest = resolve
          })
      )
    const renderSheet = (saveSettledVersion: number) => (
      <dialog open data-game-sheet="">
        <h2 className="std-sheet-title" tabIndex={-1}>
          Records
        </h2>
        <CommissionSection
          gameId={GameID.BEJEWELED}
          signedIn
          recordsOpen
          saveSettledVersion={saveSettledVersion}
          client={client}
        />
      </dialog>
    )
    const { rerender } = render(renderSheet(0))
    const retry = await screen.findByRole('button', { name: 'Retry' })
    const heading = screen.getByRole('heading', { name: 'Records' })
    retry.focus()
    expect(retry).toHaveFocus()

    rerender(renderSheet(1))
    await waitFor(() => {
      expect(client.getChallenges).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Retry' })
      ).not.toBeInTheDocument()
    })
    expect(heading).toHaveFocus()

    await act(async () => {
      resolveRequest(response([challenge()]))
    })
    await waitFor(() => {
      expect(screen.getByText('Gem Hunter')).toBeInTheDocument()
    })
    expect(heading).toHaveFocus()
  })

  it('shows a retryable error and a successful refresh renders the cards', async () => {
    const client = makeClient()
    client.getChallenges
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response([challenge()]))
    render(
      <CommissionSection
        gameId={GameID.BEJEWELED}
        signedIn
        recordsOpen
        saveSettledVersion={0}
        client={client}
      />
    )
    await waitFor(() => {
      expect(
        screen.getByText('Commissions are unavailable.')
      ).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(screen.getByText('Gem Hunter')).toBeInTheDocument()
    })
    expect(client.getChallenges).toHaveBeenCalledTimes(2)
    expect(
      screen.queryByText('Commissions are unavailable.')
    ).not.toBeInTheDocument()
  })

  it('rejects an unexpected challenges payload as a retryable error', async () => {
    const client = makeClient()
    client.getChallenges.mockResolvedValue({} as ChallengesResponse)
    render(
      <CommissionSection
        gameId={GameID.BEJEWELED}
        signedIn
        recordsOpen
        saveSettledVersion={0}
        client={client}
      />
    )
    await waitFor(() => {
      expect(
        screen.getByText('Commissions are unavailable.')
      ).toBeInTheDocument()
    })
  })
})
