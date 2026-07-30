import { expect, test } from 'bun:test';

import { Result, type Result as ResultType } from 'better-result';

import type { CredentialStore, StoredCredentials } from '../../src/auth/credential-store';
import { TokenManager } from '../../src/auth/token-manager';
import { CredentialStoreError } from '../../src/shared/errors';

const credentials: StoredCredentials = {
  version: 1,
  clientId: 'client',
  refreshToken: 'old-refresh-token',
  grantedScopes: ['playlist-read-private'],
  authorizedAt: '2026-01-01T00:00:00Z',
};

test('does not use a rotated refresh token when persistence fails', async () => {
  const store: CredentialStore = {
    read: async () => Result.ok(credentials),
    write: async (): Promise<ResultType<void, CredentialStoreError>> =>
      Result.err(new CredentialStoreError({ message: 'disk is read-only' })),
    remove: async () => Result.ok(undefined),
  };
  const manager = new TokenManager(
    'client',
    store,
    (async () =>
      new Response(
        JSON.stringify({
          access_token: 'access-token',
          refresh_token: 'new-refresh-token',
          expires_in: 3600,
        }),
        { headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch,
  );
  const result = await manager.refresh();
  expect(result.isErr() && result.error._tag).toBe('CredentialStoreError');
});
