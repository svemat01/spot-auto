import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

import type { TokenManager } from '../auth/token-manager';
import type { AppError } from '../shared/errors';
import {
  AuthRequiredError,
  SpotifyHttpError,
  SpotifyNetworkError,
  SpotifyPermissionError,
  SpotifyQuotaExceededError,
  SpotifyRateLimitError,
  SpotifyResourceNotFoundError,
  SpotifyResponseValidationError,
} from '../shared/errors';
import {
  episodeUri,
  type SpotifyEpisodeUri,
  type SpotifyPlaylistId,
  type SpotifyShowId,
} from './ids';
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
const userSchema = v.object({ id: v.string(), display_name: v.optional(v.nullable(v.string())) });
const episodeSchema = v.object({
  id: v.string(),
  uri: v.string(),
  name: v.string(),
  release_date: v.string(),
  resume_point: v.optional(
    v.object({ fully_played: v.optional(v.boolean()), resume_position_ms: v.optional(v.number()) }),
  ),
  is_playable: v.optional(v.boolean(), true),
});
const episodePageSchema = v.object({ items: v.array(episodeSchema), next: v.nullable(v.string()) });
const playlistSchema = v.object({
  id: v.string(),
  name: v.string(),
  owner: v.object({ id: v.string() }),
  public: v.nullable(v.boolean()),
  collaborative: v.boolean(),
});
const itemsSchema = v.object({
  items: v.array(v.object({ item: v.nullable(v.object({ uri: v.string() })) })),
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
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SpotifyHttpClient implements SpotifyClient {
  constructor(
    private readonly fetch: Fetch,
    private readonly tokenManager: TokenManager,
  ) {}
  private async request(
    path: string,
    init: RequestInit = {},
    signal?: AbortSignal,
    retriable = true,
  ): Promise<ResultType<unknown, AppError>> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const token = await this.tokenManager.getAccessToken();
      if (token.isErr()) return token;
      const response = await Result.tryPromise({
        try: async () =>
          await this.fetch(`https://api.spotify.com/v1${path}`, {
            ...init,
            headers: {
              authorization: `Bearer ${token.value}`,
              'content-type': 'application/json',
              ...init.headers,
            },
            signal:
              signal === undefined
                ? AbortSignal.timeout(20_000)
                : AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          }),
        catch: () =>
          new SpotifyNetworkError({
            message: 'Spotify request failed or timed out',
            method: init.method ?? 'GET',
            path,
          }),
      });
      if (response.isErr()) return response;
      if (response.value.status === 401 && attempt === 0) {
        const refresh = await this.tokenManager.refresh();
        if (refresh.isErr())
          return Result.err(
            new AuthRequiredError({ message: refresh.error.message, reason: 'refresh-failed' }),
          );
        continue;
      }
      if (response.value.status === 429) {
        const body = await response.value.text();
        if (body.includes('quota') || body.includes('Quota'))
          return Result.err(
            new SpotifyQuotaExceededError({
              message: 'Spotify Development Mode quota has been exhausted',
            }),
          );
        const retryAfterMs = Math.max(
          0,
          Number(response.value.headers.get('retry-after') ?? '1') * 1_000,
        );
        if (attempt < 2) {
          await sleep(retryAfterMs + Math.floor(Math.random() * 250));
          continue;
        }
        return Result.err(
          new SpotifyRateLimitError({
            message: 'Spotify rate limit persisted after retries',
            retryAfterMs,
          }),
        );
      }
      if (response.value.status >= 500 && retriable && attempt < 2) {
        await sleep(250 * 2 ** attempt + Math.floor(Math.random() * 100));
        continue;
      }
      if (response.value.status === 403)
        return Result.err(
          new SpotifyPermissionError({
            message:
              'Spotify denied this operation; check scopes, playlist ownership, and collaboration.',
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
      const text = await response.value.text();
      if (!response.value.ok) {
        const requestId = response.value.headers.get('x-request-id');
        return Result.err(
          new SpotifyHttpError({
            message: `Spotify HTTP ${response.value.status}: ${text.slice(0, 300)}`,
            method: init.method ?? 'GET',
            path,
            status: response.value.status,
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
    return Result.err(
      new SpotifyHttpError({
        message: 'Spotify request exhausted retries',
        method: init.method ?? 'GET',
        path,
        status: 503,
      }),
    );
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
    const raw = await this.request(`/shows/${showId}/episodes?${params}`, {}, options.signal);
    return raw
      .andThen((body) => validation('/shows/{id}/episodes', episodePageSchema, body))
      .map((page) => ({
        items: page.items.map((item) => ({
          id: item.id,
          uri: (item.uri as SpotifyEpisodeUri) ?? episodeUri(item.id),
          name: item.name,
          releaseDate: item.release_date,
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
        public: value.public,
        collaborative: value.collaborative,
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
        ...page.value.items.flatMap((entry) =>
          entry.item === null || !entry.item.uri.startsWith('spotify:episode:')
            ? []
            : [{ uri: entry.item.uri as SpotifyEpisodeUri }],
        ),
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
      `/users/${input.userId}/playlists`,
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
      .andThen((body) => validation('/users/{id}/playlists', playlistSchema, body))
      .map((value) => ({
        id: value.id as SpotifyPlaylistId,
        ownerId: value.owner.id,
        name: value.name,
        public: value.public,
        collaborative: value.collaborative,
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
