/**
 * Typed HTTP client for the Cetus application API.
 *
 * One factory, one private request helper, shared TypeScript DTOs. There are
 * intentionally no Zod response parsers, retries, caches or middleware —
 * successful bodies are read as the canonical wire DTOs from
 * `@cetus/shared/api-dto`, and failures surface as {@link ApiClientError}.
 * The default (no `baseUrl`) client issues relative URLs for the web host; a
 * native host supplies an absolute base URL and a `getHeaders` session
 * provider.
 */

import type { GameID } from '@cetus/shared/games'
import type { ProfileUpdateInput } from '@cetus/shared/validations'
import type {
    AvatarUpdateResponse,
    BestScoreResponse,
    ChallengeXpResponse,
    ChallengesResponse,
    LeaderboardResponse,
    LoginRewardClaimResponse,
    LoginRewardStatusResponse,
    NotificationSettingsResponse,
    ScoreHistoryResponse,
    ScoreSubmitResponse,
    SettingsUpdateResponse,
    SuccessMessageResponse,
    UserOverviewResponse,
} from '@cetus/shared/api-dto'
import type { ScoreData, ScoreSubmissionResult } from '@cetus/shared/scores'

/** How an {@link ApiClientError} originated. */
export type ApiClientErrorKind =
    /** The server rejected the request: non-2xx, or a 2xx body whose `success` flag is not `true`. */
    | 'http'
    /** fetch itself rejected (offline, aborted, DNS…). */
    | 'network'
    /** 2xx response whose body was not valid JSON or not the expected shape. */
    | 'parse'

/** Error thrown by every non-score client operation on failure. */
export class ApiClientError extends Error {
    /** HTTP status; 0 for network failures. */
    readonly status: number
    readonly kind: ApiClientErrorKind
    /** Machine-readable `code` from a coded error body, when present. */
    readonly code: string | undefined
    /** Error text carried by the response body, when the server sent one. */
    readonly serverMessage: string | undefined

    constructor(
        message: string,
        status: number,
        kind: ApiClientErrorKind,
        code?: string,
        serverMessage?: string
    ) {
        super(message)
        this.name = 'ApiClientError'
        this.status = status
        this.kind = kind
        this.code = code
        this.serverMessage = serverMessage
    }
}

export interface ApiClientOptions {
    /** Absolute base URL; omit for web-relative requests. */
    baseUrl?: string
    /** Fetch implementation; defaults to the ambient global `fetch`. */
    fetchImpl?: typeof fetch
    /** Headers merged under every request's own headers (session cookie etc.). */
    getHeaders?: () => Record<string, string> | Promise<Record<string, string>>
}

export interface LeaderboardQuery {
    gameId?: GameID
    limit?: number
    mode?: string
    competitionKey?: string
}

export interface ApiRequestOptions {
    /** Propagated to fetch for stale-run/abort suppression. */
    signal?: AbortSignal
}

// Browsers cap keepalive bodies at 64 KiB across ALL in-flight requests,
// not per request. Keep one score save to half that shared quota.
const KEEPALIVE_BODY_BUDGET_BYTES = 32 * 1024

// Exact UTF-8 length without depending on TextEncoder, which is not part of
// every JS runtime bundled with the mobile app. String iteration yields code
// points; a lone surrogate is one element and correctly costs three bytes,
// matching TextEncoder's U+FFFD replacement.
function utf8ByteLength(text: string): number {
    let bytes = 0
    for (const char of text) {
        const codePoint = char.codePointAt(0) ?? 0
        if (codePoint < 0x80) {
            bytes += 1
        } else if (codePoint < 0x800) {
            bytes += 2
        } else if (codePoint < 0x10000) {
            bytes += 3
        } else {
            bytes += 4
        }
    }
    return bytes
}

export interface ApiClient {
    submitScore(data: ScoreData): Promise<ScoreSubmissionResult>
    getBestScore(gameId: GameID): Promise<BestScoreResponse>
    getScoreHistory(limit?: number): Promise<ScoreHistoryResponse>
    getLeaderboard(
        query?: LeaderboardQuery,
        options?: ApiRequestOptions
    ): Promise<LeaderboardResponse>
    getChallenges(options?: ApiRequestOptions): Promise<ChallengesResponse>
    getChallengeXp(): Promise<ChallengeXpResponse>
    getLoginRewardStatus(): Promise<LoginRewardStatusResponse>
    claimLoginReward(): Promise<LoginRewardClaimResponse>
    getSettings(): Promise<NotificationSettingsResponse>
    updateSettings(
        preferences: Partial<NotificationSettingsResponse>
    ): Promise<SettingsUpdateResponse>
    getUserOverview(): Promise<UserOverviewResponse>
    updateProfile(profile: ProfileUpdateInput): Promise<SuccessMessageResponse>
    uploadAvatar(avatar: FormData): Promise<AvatarUpdateResponse>
    deleteAvatar(): Promise<SuccessMessageResponse>
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
    const baseUrl = options.baseUrl?.replace(/\/+$/, '') ?? ''
    // Bind the ambient fetch lazily so hosts/tests can stub or shim
    // globalThis.fetch after the client is created.
    const fetchImpl =
        options.fetchImpl ??
        ((...args: Parameters<typeof fetch>) => fetch(...args))
    const getHeaders = options.getHeaders

    function url(path: string): string {
        return `${baseUrl}${path}`
    }

    async function headers(
        extra?: Record<string, string>
    ): Promise<Record<string, string>> {
        const base = getHeaders ? await getHeaders() : {}
        return extra ? { ...base, ...extra } : base
    }

    // Guarded unknown-body property read (same pattern as the coded
    // envelope handling in scoreService): a non-JSON or unexpectedly-shaped
    // body must not throw here.
    function errorFields(body: unknown): {
        message: string | undefined
        code: string | undefined
    } {
        if (body !== null && typeof body === 'object') {
            const { error, code } = body as {
                error?: unknown
                code?: unknown
            }
            return {
                message: typeof error === 'string' ? error : undefined,
                code: typeof code === 'string' ? code : undefined,
            }
        }
        return { message: undefined, code: undefined }
    }

    async function request<T>(
        method: string,
        path: string,
        init?: {
            body?: RequestInit['body']
            headers?: Record<string, string>
            signal?: AbortSignal
            /**
             * The endpoint's contract carries `success: true` — a 2xx body
             * without it is surfaced as an 'http' failure rather than being
             * trusted as the typed DTO.
             */
            expectSuccess?: boolean
            /** A 2xx body failing this check surfaces as a 'parse' error. */
            validateBody?: (body: unknown) => boolean
        }
    ): Promise<T> {
        // A throwing getHeaders provider is a host error, not a transport
        // failure — let it propagate rather than mislabeling it 'network'.
        let requestHeaders = await headers(init?.headers)
        // fetch generates the multipart boundary only when Content-Type is
        // absent; a host whose getHeaders defaults to JSON would clobber it,
        // so the header is stripped for FormData bodies.
        if (typeof FormData !== 'undefined' && init?.body instanceof FormData) {
            requestHeaders = { ...requestHeaders }
            for (const name of Object.keys(requestHeaders)) {
                if (name.toLowerCase() === 'content-type') {
                    delete requestHeaders[name]
                }
            }
        }
        let response: Response
        try {
            response = await fetchImpl(url(path), {
                method,
                headers: requestHeaders,
                body: init?.body,
                signal: init?.signal,
            })
        } catch (error) {
            // Caller-initiated aborts propagate as the fetch rejection
            // (AbortError) instead of surfacing as a network failure.
            if (init?.signal?.aborted) {
                throw error
            }
            throw new ApiClientError('Network error occurred', 0, 'network')
        }

        // Read the body once. An abort arriving while it streams in
        // propagates like an aborted fetch instead of being relabeled as a
        // parse or HTTP failure.
        let body: unknown = null
        try {
            body = await response.json()
        } catch (error) {
            if (init?.signal?.aborted) {
                throw error
            }
            if (response.ok) {
                throw new ApiClientError(
                    'Invalid JSON response',
                    response.status,
                    'parse'
                )
            }
        }

        if (!response.ok) {
            const { message, code } = errorFields(body)
            throw new ApiClientError(
                message ?? `Request failed with status ${response.status}`,
                response.status,
                'http',
                code,
                message
            )
        }

        if (
            init?.expectSuccess === true &&
            (body as { success?: unknown } | null)?.success !== true
        ) {
            const { message, code } = errorFields(body)
            throw new ApiClientError(
                message ?? 'Request failed',
                response.status,
                'http',
                code,
                message
            )
        }

        if (init?.validateBody && !init.validateBody(body)) {
            throw new ApiClientError(
                'Unexpected response body',
                response.status,
                'parse'
            )
        }

        return body as T
    }

    function jsonRequest<T>(
        method: string,
        path: string,
        body?: unknown,
        init?: { expectSuccess?: boolean }
    ): Promise<T> {
        return request<T>(method, path, {
            body: body === undefined ? undefined : JSON.stringify(body),
            headers: { 'Content-Type': 'application/json' },
            expectSuccess: init?.expectSuccess,
        })
    }

    function get<T>(path: string, signal?: AbortSignal): Promise<T> {
        return request<T>('GET', path, { signal })
    }

    return {
        async submitScore(data: ScoreData): Promise<ScoreSubmissionResult> {
            // As in request(): a throwing getHeaders provider is a host
            // error and propagates rather than reporting NETWORK_ERROR.
            const requestHeaders = await headers({
                'Content-Type': 'application/json',
            })
            try {
                const body = JSON.stringify(data)
                // Results can navigate away while this POST is pending.
                // keepalive lets the browser finish small score commits
                // through unload; oversized legacy gameData keeps the old
                // transport behavior rather than throwing before send.
                const keepalive =
                    utf8ByteLength(body) <= KEEPALIVE_BODY_BUDGET_BYTES
                const response = await fetchImpl(url('/api/scores'), {
                    method: 'POST',
                    headers: requestHeaders,
                    body,
                    ...(keepalive ? { keepalive: true } : {}),
                })

                if (!response.ok) {
                    let body: { code?: unknown } | null = null
                    try {
                        body = (await response.json()) as { code?: unknown }
                    } catch {
                        body = null
                    }

                    const code =
                        response.status === 401
                            ? 'UNAUTHENTICATED'
                            : body?.code === 'SCORE_CONTEXT_UNAVAILABLE'
                              ? body.code
                              : response.status >= 400 && response.status < 500
                                ? 'SCORE_REJECTED'
                                : undefined

                    if (response.status === 401) {
                        return {
                            success: false,
                            error: 'You must be logged in to save scores',
                            code,
                        }
                    } else if (response.status === 400) {
                        return {
                            success: false,
                            error: 'Invalid score data',
                            code,
                        }
                    } else {
                        return {
                            success: false,
                            error: 'Failed to save score',
                            code,
                        }
                    }
                }

                // The body is trusted only for its declared fields; `success`
                // stays runtime-checked so a nonconforming 2xx payload (e.g.
                // `{success:false}`) still surfaces as a failed submission.
                const result = (await response.json()) as Omit<
                    ScoreSubmitResponse,
                    'success'
                > & { success?: boolean }
                return {
                    success: result.success !== false,
                    newAchievements: result.newAchievements || [],
                    challengeUpdates: result.challengeUpdates,
                }
            } catch (_error) {
                return {
                    success: false,
                    error: 'Network error occurred',
                    code: 'NETWORK_ERROR',
                }
            }
        },

        getBestScore(gameId: GameID): Promise<BestScoreResponse> {
            return get(`/api/scores/best?gameId=${encodeURIComponent(gameId)}`)
        },

        getScoreHistory(limit: number = 10): Promise<ScoreHistoryResponse> {
            return get(`/api/scores/history?limit=${limit}`)
        },

        getLeaderboard(
            query: LeaderboardQuery = {},
            requestOptions?: ApiRequestOptions
        ): Promise<LeaderboardResponse> {
            const params = new URLSearchParams()
            if (query.gameId !== undefined) {
                params.set('gameId', query.gameId)
            }
            if (query.limit !== undefined) {
                params.set('limit', String(query.limit))
            }
            if (query.mode !== undefined) {
                params.set('mode', query.mode)
            }
            if (query.competitionKey !== undefined) {
                params.set('competitionKey', query.competitionKey)
            }
            const queryString = params.toString()
            return get(
                queryString
                    ? `/api/leaderboard?${queryString}`
                    : '/api/leaderboard',
                requestOptions?.signal
            )
        },

        getChallenges(
            options?: ApiRequestOptions
        ): Promise<ChallengesResponse> {
            return get('/api/challenges', options?.signal)
        },

        getChallengeXp(): Promise<ChallengeXpResponse> {
            return get('/api/challenges/xp')
        },

        getLoginRewardStatus(): Promise<LoginRewardStatusResponse> {
            return get('/api/login-rewards')
        },

        claimLoginReward(): Promise<LoginRewardClaimResponse> {
            return jsonRequest('POST', '/api/login-rewards/claim')
        },

        getSettings(): Promise<NotificationSettingsResponse> {
            return get('/api/settings')
        },

        updateSettings(
            preferences: Partial<NotificationSettingsResponse>
        ): Promise<SettingsUpdateResponse> {
            return jsonRequest('POST', '/api/settings', preferences, {
                expectSuccess: true,
            })
        },

        getUserOverview(): Promise<UserOverviewResponse> {
            return get('/api/user/profile')
        },

        updateProfile(
            profile: ProfileUpdateInput
        ): Promise<SuccessMessageResponse> {
            return jsonRequest('POST', '/api/user/profile', profile, {
                expectSuccess: true,
            })
        },

        uploadAvatar(avatar: FormData): Promise<AvatarUpdateResponse> {
            // No manual Content-Type: fetch sets the multipart boundary.
            return request('POST', '/api/user/avatar', {
                body: avatar,
                expectSuccess: true,
                validateBody: body =>
                    typeof (body as AvatarUpdateResponse | null)?.avatar ===
                    'string',
            })
        },

        deleteAvatar(): Promise<SuccessMessageResponse> {
            return request('DELETE', '/api/user/avatar', {
                expectSuccess: true,
            })
        },
    }
}
