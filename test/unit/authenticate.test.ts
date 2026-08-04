import { describe, expect, test } from 'bun:test';

import { Result, type Result as ResultType } from 'better-result';

import { authorizeLoopback, beginHostedAuthorization } from '../../src/auth/authenticate';
import type { CredentialStore, StoredCredentials } from '../../src/auth/credential-store';
import {
  AuthDeniedError,
  AuthStateMismatchError,
  type CredentialStoreError,
} from '../../src/shared/errors';

class MemoryCredentialStore implements CredentialStore {
  readonly writes: StoredCredentials[] = [];
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    return Result.ok(null);
  }
  async write(credentials: StoredCredentials): Promise<ResultType<void, CredentialStoreError>> {
    this.writes.push(credentials);
    return Result.ok(undefined);
  }
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.ok(undefined);
  }
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return input instanceof Request ? input.url : input.toString();
}

describe('loopback PKCE authorization', () => {
  test('exchanges, verifies, and persists only after success', async () => {
    const store = new MemoryCredentialStore();
    const requests: string[] = [];
    const result = await authorizeLoopback({
      clientId: 'client-id',
      store,
      fetcher: (async (input: Parameters<typeof fetch>[0]) => {
        const url = requestUrl(input);
        requests.push(url);
        if (url.includes('/api/token')) {
          return response({
            access_token: 'access',
            refresh_token: 'refresh',
            expires_in: 3600,
            scope:
              'user-read-private playlist-read-private playlist-modify-private playlist-modify-public user-read-playback-position',
          });
        }
        return response({ id: 'spotify-user' });
      }) as typeof fetch,
      callback: async (state) => Result.ok({ code: 'code', state }),
      onAuthorizationUrl: () => undefined,
    });
    expect(result.isOk()).toBe(true);
    expect(store.writes).toHaveLength(1);
    expect(store.writes[0]?.spotifyUserId).toBe('spotify-user');
    const expiry = new Date(store.writes[0]?.refreshTokenExpiresAt ?? '').getTime();
    expect(expiry - Date.now()).toBeGreaterThan(180 * 86_400_000);
    expect(expiry - Date.now()).toBeLessThanOrEqual(184 * 86_400_000);
    expect(requests).toEqual([
      'https://accounts.spotify.com/api/token',
      'https://api.spotify.com/v1/me',
    ]);
  });

  test('does not open a browser when a callback seam is provided', async () => {
    let spawned = false;
    const originalSpawn = Bun.spawn;
    Bun.spawn = ((options: { cmd?: string[] }) => {
      if (options.cmd?.[0] === 'open' || options.cmd?.[0] === 'xdg-open') spawned = true;
      return originalSpawn(options as never);
    }) as typeof Bun.spawn;

    try {
      const store = new MemoryCredentialStore();
      const result = await authorizeLoopback({
        clientId: 'client-id',
        store,
        callback: async (state) => Result.ok({ code: 'code', state }),
        fetcher: (async (input: Parameters<typeof fetch>[0]) => {
          const url = requestUrl(input);
          if (url.includes('/api/token')) {
            return response({
              access_token: 'access',
              refresh_token: 'refresh',
              expires_in: 3600,
              scope:
                'user-read-private playlist-read-private playlist-modify-private playlist-modify-public user-read-playback-position',
            });
          }
          return response({ id: 'spotify-user' });
        }) as typeof fetch,
        onAuthorizationUrl: () => undefined,
      });
      expect(result.isOk()).toBe(true);
      expect(spawned).toBe(false);
    } finally {
      Bun.spawn = originalSpawn;
    }
  });

  test('rejects callback state mismatch without exchanging or writing', async () => {
    const store = new MemoryCredentialStore();
    let calls = 0;
    const result = await authorizeLoopback({
      clientId: 'client-id',
      store,
      fetcher: (async () => {
        calls += 1;
        return response({});
      }) as unknown as typeof fetch,
      callback: async () => Result.err(new AuthStateMismatchError({ message: 'state mismatch' })),
      onAuthorizationUrl: () => undefined,
    });
    expect(result.isErr()).toBe(true);
    expect(result.isErr() && result.error._tag).toBe('AuthStateMismatchError');
    expect(calls).toBe(0);
    expect(store.writes).toHaveLength(0);
  });

  test('times out without writing credentials', async () => {
    const store = new MemoryCredentialStore();
    const result = await authorizeLoopback({
      clientId: 'client-id',
      store,
      timeoutMs: 1,
      callback: async () => new Promise(() => undefined),
      onAuthorizationUrl: () => undefined,
    });
    expect(result.isErr() && result.error._tag).toBe('AuthCallbackTimeoutError');
    expect(store.writes).toHaveLength(0);
  });

  test('propagates an authorization denial without exchanging credentials', async () => {
    const store = new MemoryCredentialStore();
    const result = await authorizeLoopback({
      clientId: 'client-id',
      store,
      callback: async () => Result.err(new AuthDeniedError({ message: 'access_denied' })),
      onAuthorizationUrl: () => undefined,
    });
    expect(result.isErr() && result.error._tag).toBe('AuthDeniedError');
    expect(store.writes).toHaveLength(0);
  });

  test('rejects malformed token and user responses before writing credentials', async () => {
    const tokenStore = new MemoryCredentialStore();
    const malformedToken = await authorizeLoopback({
      clientId: 'client-id',
      store: tokenStore,
      callback: async (state) => Result.ok({ code: 'code', state }),
      fetcher: (async () => response({ access_token: 42 })) as unknown as typeof fetch,
      onAuthorizationUrl: () => undefined,
    });
    expect(malformedToken.isErr() && malformedToken.error._tag).toBe(
      'SpotifyResponseValidationError',
    );
    expect(tokenStore.writes).toHaveLength(0);

    const userStore = new MemoryCredentialStore();
    const malformedUser = await authorizeLoopback({
      clientId: 'client-id',
      store: userStore,
      callback: async (state) => Result.ok({ code: 'code', state }),
      fetcher: (async (input: Parameters<typeof fetch>[0]) =>
        requestUrl(input).includes('/api/token')
          ? response({
              access_token: 'access',
              refresh_token: 'refresh',
              expires_in: 3600,
              scope:
                'user-read-private playlist-read-private playlist-modify-private playlist-modify-public user-read-playback-position',
            })
          : response({ display_name: 'missing id' })) as typeof fetch,
      onAuthorizationUrl: () => undefined,
    });
    expect(malformedUser.isErr() && malformedUser.error._tag).toBe(
      'SpotifyResponseValidationError',
    );
    expect(userStore.writes).toHaveLength(0);
  });

  test('stops the loopback callback server after a terminal failure', async () => {
    let stopped = false;
    const result = await authorizeLoopback({
      clientId: 'client-id',
      store: new MemoryCredentialStore(),
      callback: async () => Result.err(new AuthDeniedError({ message: 'Denied' })),
      loopbackServer: {
        port: 12345,
        stop: async () => {
          stopped = true;
        },
      },
      onAuthorizationUrl: () => undefined,
    });
    expect(result.isErr() && result.error._tag).toBe('AuthDeniedError');
    expect(stopped).toBe(true);
  });
});

test('hosted authorization uses its configured redirect and rejects mismatched state before exchange', async () => {
  const store = new MemoryCredentialStore();
  let fetchCalls = 0;
  const session = await beginHostedAuthorization({
    clientId: 'client-id',
    store,
    redirectUri: 'https://spotauto.example.test/auth/callback',
    fetcher: (async (_input: Parameters<typeof fetch>[0]) => {
      fetchCalls += 1;
      return response({});
    }) as unknown as typeof fetch,
  });
  expect(session.authorizationUrl).toContain(
    encodeURIComponent('https://spotauto.example.test/auth/callback'),
  );
  const result = await session.complete({ code: 'code', state: 'wrong', error: null });
  expect(result.isErr() && result.error._tag).toBe('AuthStateMismatchError');
  expect(fetchCalls).toBe(0);
  expect(store.writes).toHaveLength(0);
});
