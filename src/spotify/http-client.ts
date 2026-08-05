import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

import type { TokenManager } from '../auth/token-manager';
import type { AppError } from '../shared/errors';
import {
  SpotifyHttpError,
  SpotifyNetworkError,
  SpotifyPermissionError,
  SpotifyQuotaExceededError,
  SpotifyRateLimitError,
  SpotifyResourceNotFoundError,
  SpotifyResponseValidationError,
} from '../shared/errors';
import { type SpotifyEpisodeUri, type SpotifyPlaylistId, type SpotifyShowId } from './ids';
import type {
  CreatePlaylistInput,
  PlaylistSnapshot,
  SpotifyClient,
  SpotifyEpisodePage,
  SpotifyPlaylist,
  SpotifyPlaylistItem,
  SpotifyUser,
  UpdatePlaylistDetailsInput,
} from './types';

export type Fetch = typeof globalThis.fetch;
export type SpotifyRequestPolicy = {
  timeoutMs: number;
  maxRateLimitRetries: number;
  maxServerRetries: number;
  delay: (milliseconds: number) => Promise<void>;
  jitter: () => number;
};

const defaultRequestPolicy: SpotifyRequestPolicy = {
  timeoutMs: 20_000,
  maxRateLimitRetries: 2,
  maxServerRetries: 2,
  delay: async (milliseconds) => await new Promise((resolve) => setTimeout(resolve, milliseconds)),
  jitter: () => Math.floor(Math.random() * 250),
};
const userSchema = v.object({ id: v.string(), display_name: v.optional(v.nullable(v.string())) });
const episodeSchema = v.object({
  id: v.string(),
  uri: v.string(),
  name: v.string(),
  release_date: v.string(),
  show: v.optional(v.object({ name: v.optional(v.string()) })),
  resume_point: v.optional(
    v.object({ fully_played: v.optional(v.boolean()), resume_position_ms: v.optional(v.number()) }),
  ),
  is_playable: v.optional(v.boolean(), true),
});
const episodePageSchema = v.object({ items: v.array(episodeSchema), next: v.nullable(v.string()) });
const playlistSchema = v.object({
  id: v.string(),
  name: v.string(),
  description: v.optional(v.nullable(v.string())),
  owner: v.object({ id: v.string() }),
  public: v.nullable(v.boolean()),
  collaborative: v.boolean(),
  snapshot_id: v.optional(v.string()),
});
const itemsSchema = v.object({
  items: v.array(
    v.object({
      item: v.nullable(
        v.object({
          uri: v.optional(v.string()),
          type: v.optional(v.string()),
          name: v.optional(v.string()),
          show: v.optional(v.object({ name: v.optional(v.string()) })),
        }),
      ),
    }),
  ),
  next: v.nullable(v.string()),
});
const snapshotSchema = v.object({ snapshot_id: v.string() });

function validation<T>(
  endpoint: string,
  schema: v.BaseSchema<unknown, T, v.BaseIssue<unknown>>,
  input: unknown,
): ResultType<T, SpotifyResponseValidationError> {
  const checked = v.safeParse(schema, input);
  return checked.success
    ? Result.ok(checked.output)
    : Result.err(
        new SpotifyResponseValidationError({
          endpoint,
          issues: checked.issues.map((issue) => issue.message),
          message: `Spotify returned an unexpected response for ${endpoint}`,
        }),
      );
}

function parseRetryAfter(value: string | null): number {
  if (value === null) return 1_000;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1_000) : 1_000;
}

function quotaExceeded(body: string): boolean {
  const lowercase = body.toLocaleLowerCase();
  if (lowercase.includes('quota_exceeded') || lowercase.includes('quota exceeded')) return true;
  try {
    const parsed: unknown = JSON.parse(body);
    const serialized = JSON.stringify(parsed).toLocaleLowerCase();
    return serialized.includes('quota_exceeded') || serialized.includes('quota exceeded');
  } catch {
    return false;
  }
}

function safeExcerpt(body: string): string {
  return body
    .replace(
      /\b(access_token|refresh_token|authorization)(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,\s}\]]+)/gi,
      '$1$2[REDACTED]',
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function spotifyErrorDetails(body: string): { message?: string; reason?: string } {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof parsed.error === 'object' &&
      parsed.error !== null &&
      'message' in parsed.error
    )
      return {
        ...(typeof parsed.error.message === 'string'
          ? { message: safeExcerpt(parsed.error.message) }
          : {}),
        ...('reason' in parsed.error && typeof parsed.error.reason === 'string'
          ? { reason: safeExcerpt(parsed.error.reason) }
          : {}),
      };
  } catch {
    // Error bodies are untrusted and may not be JSON.
  }
  return {};
}

export class SpotifyHttpClient implements SpotifyClient {
  constructor(
    private readonly fetch: Fetch,
    private readonly tokenManager: TokenManager,
    private readonly policy: SpotifyRequestPolicy = defaultRequestPolicy,
  ) {}
  private async request(
    path: string,
    init: RequestInit = {},
    signal?: AbortSignal,
    retriable = true,
  ): Promise<ResultType<unknown, AppError>> {
    let rateLimitRetries = 0;
    let serverRetries = 0;
    let refreshed = false;
    for (;;) {
      const token = await this.tokenManager.getAccessToken();
      if (token.isErr()) return token;
      const headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${token.value}`);
      headers.set('content-type', 'application/json');
      const response = await Result.tryPromise({
        try: async () =>
          await this.fetch(`https://api.spotify.com/v1${path}`, {
            ...init,
            headers,
            signal:
              signal === undefined
                ? AbortSignal.timeout(this.policy.timeoutMs)
                : AbortSignal.any([signal, AbortSignal.timeout(this.policy.timeoutMs)]),
          }),
        catch: () =>
          new SpotifyNetworkError({
            message: 'Spotify request failed or timed out',
            method: init.method ?? 'GET',
            path,
          }),
      });
      if (response.isErr()) return response;
      if (response.value.status === 401 && !refreshed) {
        const refresh = await this.tokenManager.refresh();
        if (refresh.isErr()) return Result.err(refresh.error);
        refreshed = true;
        continue;
      }
      if (response.value.status === 429) {
        const body = await response.value.text();
        if (quotaExceeded(body))
          return Result.err(
            new SpotifyQuotaExceededError({
              message: 'Spotify Development Mode quota has been exhausted',
            }),
          );
        const retryAfterMs = parseRetryAfter(response.value.headers.get('retry-after'));
        if (rateLimitRetries < this.policy.maxRateLimitRetries) {
          rateLimitRetries += 1;
          await this.policy.delay(retryAfterMs + this.policy.jitter());
          continue;
        }
        return Result.err(
          new SpotifyRateLimitError({
            message: 'Spotify rate limit persisted after retries',
            retryAfterMs,
          }),
        );
      }
      if (
        response.value.status >= 500 &&
        retriable &&
        serverRetries < this.policy.maxServerRetries
      ) {
        const delay = 250 * 2 ** serverRetries + this.policy.jitter();
        serverRetries += 1;
        await this.policy.delay(delay);
        continue;
      }
      const text = await response.value.text();
      const spotifyError = spotifyErrorDetails(text);
      const spotifyMessage = spotifyError.message;
      const excerpt = safeExcerpt(text);
      if (response.value.status === 403)
        return Result.err(
          new SpotifyPermissionError({
            message: `Spotify denied this operation: ${(spotifyMessage ?? excerpt) || 'check scopes, playlist ownership, and collaboration.'}`,
            status: 403,
          }),
        );
      if (response.value.status === 404)
        return Result.err(
          new SpotifyResourceNotFoundError({
            message: `Spotify resource not found: ${path}`,
            resource: path,
          }),
        );
      if (!response.value.ok) {
        const requestId = response.value.headers.get('x-request-id');
        return Result.err(
          new SpotifyHttpError({
            message: `Spotify HTTP ${response.value.status} ${init.method ?? 'GET'} ${path}: ${spotifyMessage ?? excerpt}${spotifyError.reason === undefined ? '' : ` (reason: ${spotifyError.reason})`}`,
            method: init.method ?? 'GET',
            path,
            status: response.value.status,
            ...(spotifyMessage === undefined ? {} : { spotifyMessage }),
            ...(spotifyError.reason === undefined ? {} : { spotifyReason: spotifyError.reason }),
            ...(requestId === null ? {} : { requestId }),
          }),
        );
      }
      if (text === '') return Result.ok(undefined);
      return Result.try({
        try: () => JSON.parse(text) as unknown,
        catch: () =>
          new SpotifyResponseValidationError({
            endpoint: path,
            issues: ['invalid JSON'],
            message: 'Spotify returned invalid JSON',
          }),
      });
    }
  }
  async getCurrentUser(signal?: AbortSignal): Promise<ResultType<SpotifyUser, AppError>> {
    const raw = await this.request('/me', {}, signal);
    return raw
      .andThen((body) => validation('/me', userSchema, body))
      .map((value) => ({
        id: value.id,
        ...(value.display_name === null || value.display_name === undefined
          ? {}
          : { displayName: value.display_name }),
      }));
  }
  async getShowEpisodes(
    showId: SpotifyShowId,
    options: { limit: number; offset: number; market?: string; signal?: AbortSignal },
  ): Promise<ResultType<SpotifyEpisodePage, AppError>> {
    const params = new URLSearchParams({
      limit: String(options.limit),
      offset: String(options.offset),
    });
    if (options.market !== undefined) params.set('market', options.market);
    const raw = await this.request(
      `/shows/${showId}/episodes?${params.toString()}`,
      {},
      options.signal,
    );
    return raw
      .andThen((body) => validation('/shows/{id}/episodes', episodePageSchema, body))
      .map((page) => ({
        items: page.items.map((item) => ({
          id: item.id,
          uri: item.uri as SpotifyEpisodeUri,
          name: item.name,
          releaseDate: item.release_date,
          ...(item.show?.name === undefined ? {} : { showName: item.show.name }),
          ...(item.resume_point === undefined
            ? {}
            : {
                resumePoint: {
                  ...(item.resume_point.fully_played === undefined
                    ? {}
                    : { fullyPlayed: item.resume_point.fully_played }),
                  ...(item.resume_point.resume_position_ms === undefined
                    ? {}
                    : { resumePositionMs: item.resume_point.resume_position_ms }),
                },
              }),
          isPlayable: item.is_playable,
        })),
        next: page.next,
      }));
  }
  async getPlaylist(
    playlistId: SpotifyPlaylistId,
    signal?: AbortSignal,
  ): Promise<ResultType<SpotifyPlaylist, AppError>> {
    const raw = await this.request(`/playlists/${playlistId}`, {}, signal);
    return raw
      .andThen((body) => validation('/playlists/{id}', playlistSchema, body))
      .map((value) => ({
        id: value.id as SpotifyPlaylistId,
        ownerId: value.owner.id,
        name: value.name,
        ...(value.description === undefined ? {} : { description: value.description }),
        public: value.public,
        collaborative: value.collaborative,
        ...(value.snapshot_id === undefined ? {} : { snapshotId: value.snapshot_id }),
      }));
  }
  async getAllPlaylistItems(
    playlistId: SpotifyPlaylistId,
    signal?: AbortSignal,
  ): Promise<ResultType<readonly SpotifyPlaylistItem[], AppError>> {
    const all: SpotifyPlaylistItem[] = [];
    for (let offset = 0; ; offset += 50) {
      const raw = await this.request(
        `/playlists/${playlistId}/items?limit=50&offset=${offset}&additional_types=episode`,
        {},
        signal,
      );
      if (raw.isErr()) return Result.err<readonly SpotifyPlaylistItem[], AppError>(raw.error);
      const page = validation('/playlists/{id}/items', itemsSchema, raw.value);
      if (page.isErr()) return Result.err<readonly SpotifyPlaylistItem[], AppError>(page.error);
      all.push(
        ...page.value.items.map((entry, index): SpotifyPlaylistItem => {
          const item = entry.item;
          const uri = item?.uri;
          const kind = uri?.startsWith('spotify:episode:')
            ? 'episode'
            : uri?.startsWith('spotify:track:')
              ? 'track'
              : item === null
                ? 'unavailable'
                : 'unknown';
          return {
            // Spotify can return null/unavailable items without a URI.  A stable
            // placeholder retains the occurrence in accounting while guaranteeing
            // it cannot be mistaken for a desired episode.
            uri: uri ?? `spotify:unavailable:${offset + index}`,
            kind,
            ...(item?.name === undefined ? {} : { title: item.name }),
            ...(item?.show?.name === undefined ? {} : { showName: item.show.name }),
          };
        }),
      );
      if (page.value.next === null) return Result.ok(all);
    }
  }
  async replacePlaylistItems(
    playlistId: SpotifyPlaylistId,
    uris: readonly SpotifyEpisodeUri[],
    signal?: AbortSignal,
  ): Promise<ResultType<PlaylistSnapshot, AppError>> {
    const raw = await this.request(
      `/playlists/${playlistId}/items`,
      { method: 'PUT', body: JSON.stringify({ uris }) },
      signal,
      false,
    );
    return raw
      .andThen((body) => validation('/playlists/{id}/items', snapshotSchema, body))
      .map((value) => ({ snapshotId: value.snapshot_id }));
  }
  async createPlaylist(
    input: CreatePlaylistInput,
    signal?: AbortSignal,
  ): Promise<ResultType<SpotifyPlaylist, AppError>> {
    const raw = await this.request(
      '/me/playlists',
      {
        method: 'POST',
        body: JSON.stringify({
          name: input.name,
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.public === undefined ? {} : { public: input.public }),
        }),
      },
      signal,
      false,
    );
    return raw
      .andThen((body) => validation('/me/playlists', playlistSchema, body))
      .map((value) => ({
        id: value.id as SpotifyPlaylistId,
        ownerId: value.owner.id,
        name: value.name,
        ...(value.description === undefined ? {} : { description: value.description }),
        public: value.public,
        collaborative: value.collaborative,
        ...(value.snapshot_id === undefined ? {} : { snapshotId: value.snapshot_id }),
      }));
  }
  async updatePlaylistDetails(
    playlistId: SpotifyPlaylistId,
    input: UpdatePlaylistDetailsInput,
    signal?: AbortSignal,
  ): Promise<ResultType<void, AppError>> {
    const result = await this.request(
      `/playlists/${playlistId}`,
      { method: 'PUT', body: JSON.stringify(input) },
      signal,
      false,
    );
    return result.map(() => undefined);
  }
}
