import { describe, expect, test } from 'bun:test';

import { Result, type Result as ResultType } from 'better-result';

import type { CredentialStore, StoredCredentials } from '../../src/auth/credential-store';
import { TokenManager } from '../../src/auth/token-manager';
import type { CredentialStoreError } from '../../src/shared/errors';
import { SpotifyHttpClient, type SpotifyRequestPolicy } from '../../src/spotify/http-client';
import type { SpotifyPlaylistId, SpotifyShowId } from '../../src/spotify/ids';

class TestCredentialStore implements CredentialStore {
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    return Result.ok({
      version: 1,
      clientId: 'client',
      refreshToken: 'refresh',
      grantedScopes: [],
      authorizedAt: '2026-01-01T00:00:00.000Z',
    });
  }
  async write(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.ok(undefined);
  }
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.ok(undefined);
  }
}

function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return input instanceof Request ? input.url : input.toString();
}

const immediatePolicy: SpotifyRequestPolicy = {
  timeoutMs: 50,
  maxRateLimitRetries: 2,
  maxServerRetries: 2,
  delay: async () => undefined,
  jitter: () => 0,
};

function spotify(fetcher: typeof fetch): SpotifyHttpClient {
  return new SpotifyHttpClient(
    fetcher,
    new TokenManager('client', new TestCredentialStore(), fetcher),
    immediatePolicy,
  );
}

describe('Spotify HTTP client', () => {
  test('refreshes once after a 401 and retries the original request', async () => {
    let apiCalls = 0;
    let tokenCalls = 0;
    const client = spotify((async (input) => {
      if (requestUrl(input).includes('accounts.spotify.com')) {
        tokenCalls += 1;
        return json({ access_token: `token-${tokenCalls}`, expires_in: 3600 });
      }
      apiCalls += 1;
      return apiCalls === 1
        ? json({ error: { status: 401, message: 'expired' } }, 401)
        : json({ id: 'user' });
    }) as typeof fetch);
    const result = await client.getCurrentUser();
    expect(result.unwrap()).toEqual({ id: 'user' });
    expect(tokenCalls).toBe(2);
    expect(apiCalls).toBe(2);
  });

  test('returns typed validation errors for invalid success payloads', async () => {
    const client = spotify((async (input) =>
      requestUrl(input).includes('accounts.spotify.com')
        ? json({ access_token: 'token', expires_in: 3600 })
        : json({ display_name: 'missing id' })) as typeof fetch);
    const result = await client.getCurrentUser();
    expect(result.isErr() && result.error._tag).toBe('SpotifyResponseValidationError');
  });

  test('honours rate limit retries and detects structured quota exhaustion', async () => {
    let apiCalls = 0;
    const limited = spotify((async (input) => {
      if (requestUrl(input).includes('accounts.spotify.com'))
        return json({ access_token: 'token', expires_in: 3600 });
      apiCalls += 1;
      return apiCalls === 1
        ? json({ error: { status: 429, message: 'slow down' } }, 429, { 'retry-after': '0' })
        : json({ id: 'user' });
    }) as typeof fetch);
    expect((await limited.getCurrentUser()).unwrap()).toEqual({ id: 'user' });
    const quota = spotify((async (input) =>
      requestUrl(input).includes('accounts.spotify.com')
        ? json({ access_token: 'token', expires_in: 3600 })
        : json({ error: { reason: 'quota_exceeded' } }, 429)) as typeof fetch);
    const result = await quota.getCurrentUser();
    expect(result.isErr() && result.error._tag).toBe('SpotifyQuotaExceededError');
  });

  test('does not retry a non-idempotent playlist replacement after 5xx', async () => {
    let mutations = 0;
    const client = spotify((async (input, init) => {
      if (requestUrl(input).includes('accounts.spotify.com'))
        return json({ access_token: 'token', expires_in: 3600 });
      if (init?.method === 'PUT') mutations += 1;
      return json({ error: { status: 503, message: 'unavailable' } }, 503);
    }) as typeof fetch);
    const result = await client.replacePlaylistItems(
      '0123456789abcdefghijkl' as SpotifyPlaylistId,
      [],
    );
    expect(result.isErr() && result.error._tag).toBe('SpotifyHttpError');
    expect(mutations).toBe(1);
  });

  test('retries idempotent reads after temporary 5xx responses', async () => {
    let apiCalls = 0;
    const client = spotify((async (input) => {
      if (requestUrl(input).includes('accounts.spotify.com'))
        return json({ access_token: 'token', expires_in: 3600 });
      apiCalls += 1;
      return apiCalls === 1
        ? json({ error: { status: 503, message: 'unavailable' } }, 503)
        : json({ id: 'user' });
    }) as typeof fetch);
    expect((await client.getCurrentUser()).unwrap()).toEqual({ id: 'user' });
    expect(apiCalls).toBe(2);
  });

  test('maps permissions, missing resources, and network failures to typed errors', async () => {
    const permission = spotify((async (input) =>
      requestUrl(input).includes('accounts.spotify.com')
        ? json({ access_token: 'token', expires_in: 3600 })
        : json({ error: { status: 403, message: 'Missing scope' } }, 403)) as typeof fetch);
    const missing = spotify((async (input) =>
      requestUrl(input).includes('accounts.spotify.com')
        ? json({ access_token: 'token', expires_in: 3600 })
        : json({ error: { status: 404, message: 'Not found' } }, 404)) as typeof fetch);
    const unavailable = spotify((async (input) => {
      if (requestUrl(input).includes('accounts.spotify.com'))
        return json({ access_token: 'token', expires_in: 3600 });
      throw new Error('network unavailable');
    }) as typeof fetch);
    const permissionResult = await permission.getCurrentUser();
    const missingResult = await missing.getCurrentUser();
    const unavailableResult = await unavailable.getCurrentUser();
    expect(permissionResult.isErr() && permissionResult.error._tag).toBe('SpotifyPermissionError');
    expect(missingResult.isErr() && missingResult.error._tag).toBe('SpotifyResourceNotFoundError');
    expect(unavailableResult.isErr() && unavailableResult.error._tag).toBe('SpotifyNetworkError');
  });

  test('preserves a safe excerpt for malformed error bodies without exposing tokens', async () => {
    const client = spotify(
      (async (_input: Parameters<typeof fetch>[0]) =>
        new Response('upstream error access_token=very-secret-value', {
          status: 502,
        })) as unknown as typeof fetch,
    );
    const result = await client.getCurrentUser();
    expect(result.isErr()).toBe(true);
    if (result.isErr() && result.error._tag === 'SpotifyHttpError') {
      expect(result.error.message).toContain('access_token=[REDACTED]');
      expect(result.error.message).not.toContain('very-secret-value');
      expect(result.error.status).toBe(502);
    }
  });

  test('reports the endpoint and Spotify reason for a structured client error', async () => {
    const client = spotify((async (input) =>
      requestUrl(input).includes('accounts.spotify.com')
        ? json({ access_token: 'token', expires_in: 3600 })
        : json(
            { error: { status: 400, message: 'Bad request', reason: 'INVALID_DESCRIPTION' } },
            400,
          )) as typeof fetch);
    const result = await client.updatePlaylistDetails(
      '0123456789abcdefghijkl' as SpotifyPlaylistId,
      { description: 'Queue' },
    );
    expect(result.isErr()).toBe(true);
    if (result.isErr() && result.error._tag === 'SpotifyHttpError') {
      expect(result.error.message).toBe(
        'Spotify HTTP 400 PUT /playlists/0123456789abcdefghijkl: Bad request (reason: INVALID_DESCRIPTION)',
      );
      expect(result.error.spotifyReason).toBe('INVALID_DESCRIPTION');
    }
  });

  test('maps all required playlist and episode endpoints through current items routes', async () => {
    const calls: { url: string; method: string; body: string | null }[] = [];
    const playlistId = '0123456789abcdefghijkl' as SpotifyPlaylistId;
    const showId = 'abcdefghijkl0123456789' as SpotifyShowId;
    const client = spotify((async (input, init) => {
      const url = requestUrl(input);
      if (url.includes('accounts.spotify.com'))
        return json({ access_token: 'token', expires_in: 3600 });
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : null,
      });
      const parsed = new URL(url);
      if (parsed.pathname.endsWith(`/shows/${showId}/episodes`))
        return json({
          items: [
            {
              id: 'episode',
              uri: 'spotify:episode:episode',
              name: 'Episode',
              release_date: '2026-01-01',
              resume_point: { fully_played: false, resume_position_ms: 100 },
              is_playable: false,
            },
          ],
          next: null,
        });
      if (parsed.pathname.endsWith(`/playlists/${playlistId}/items`)) {
        if (init?.method === 'PUT') return json({ snapshot_id: 'snapshot' });
        return parsed.searchParams.get('offset') === '0'
          ? json({
              items: [
                { item: { uri: 'spotify:episode:first' } },
                { item: { uri: 'spotify:track:ignored' } },
                { item: null },
              ],
              next: 'next',
            })
          : json({ items: [{ item: { uri: 'spotify:episode:second' } }], next: null });
      }
      if (parsed.pathname.endsWith(`/playlists/${playlistId}`)) {
        if (init?.method === 'PUT') return new Response('', { status: 204 });
        return json({
          id: playlistId,
          name: 'Playlist',
          owner: { id: 'user' },
          public: false,
          collaborative: false,
        });
      }
      if (parsed.pathname.endsWith('/me/playlists'))
        return json({
          id: playlistId,
          name: 'New playlist',
          owner: { id: 'user' },
          public: false,
          collaborative: false,
        });
      throw new Error(`Unexpected Spotify API request: ${url}`);
    }) as typeof fetch);
    expect(
      (await client.getShowEpisodes(showId, { limit: 10, offset: 5, market: 'SE' })).unwrap(),
    ).toEqual({
      items: [
        {
          id: 'episode',
          uri: 'spotify:episode:episode' as never,
          name: 'Episode',
          releaseDate: '2026-01-01',
          resumePoint: { fullyPlayed: false, resumePositionMs: 100 },
          isPlayable: false,
        },
      ],
      next: null,
    });
    expect((await client.getPlaylist(playlistId)).unwrap().ownerId).toBe('user');
    expect((await client.getAllPlaylistItems(playlistId)).unwrap()).toEqual([
      { uri: 'spotify:episode:first', kind: 'episode' },
      { uri: 'spotify:track:ignored', kind: 'track' },
      { uri: 'spotify:unavailable:2', kind: 'unavailable' },
      { uri: 'spotify:episode:second', kind: 'episode' },
    ]);
    expect(
      (
        await client.replacePlaylistItems(playlistId, [
          'spotify:episode:first' as never,
          'spotify:episode:second' as never,
        ])
      ).unwrap(),
    ).toEqual({ snapshotId: 'snapshot' });
    expect(
      (
        await client.createPlaylist({
          name: 'New playlist',
          description: 'Managed',
          public: false,
        })
      ).unwrap().name,
    ).toBe('New playlist');
    expect(
      (await client.updatePlaylistDetails(playlistId, { name: 'Renamed', public: false })).isOk(),
    ).toBe(true);
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      `GET /v1/shows/${showId}/episodes`,
      `GET /v1/playlists/${playlistId}`,
      `GET /v1/playlists/${playlistId}/items`,
      `GET /v1/playlists/${playlistId}/items`,
      `PUT /v1/playlists/${playlistId}/items`,
      'POST /v1/me/playlists',
      `PUT /v1/playlists/${playlistId}`,
    ]);
    expect(calls[4]?.body).toBe(
      JSON.stringify({ uris: ['spotify:episode:first', 'spotify:episode:second'] }),
    );
    expect(calls[5]?.body).toBe(
      JSON.stringify({ name: 'New playlist', description: 'Managed', public: false }),
    );
  });
});
