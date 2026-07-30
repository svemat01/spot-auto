import { expect, test } from 'bun:test';

import { Result, type Result as ResultType } from 'better-result';

import type { CredentialStore, StoredCredentials } from '../../src/auth/credential-store';
import type { CredentialStoreError } from '../../src/shared/errors';
import { HostedAuthorizationSessions, hostedCallbackUrl } from '../../src/web/hosted-auth';

class MemoryCredentialStore implements CredentialStore {
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    return Result.ok(null);
  }
  async write(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.ok(undefined);
  }
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.ok(undefined);
  }
}

test('hosted callback URLs use only the configured HTTPS external URL', () => {
  expect(hostedCallbackUrl('https://spotauto.example.test/a?x=1').unwrap()).toBe(
    'https://spotauto.example.test/auth/callback',
  );
  expect(hostedCallbackUrl('http://attacker.example.test').isErr()).toBe(true);
});

test('hosted sessions rate limit starts, retain active state, and reject unknown callbacks', async () => {
  let now = 1_000;
  const sessions = new HostedAuthorizationSessions({
    clientId: 'client-id',
    store: new MemoryCredentialStore(),
    externalUrl: 'https://spotauto.example.test',
    clock: () => now,
  });
  const started = await sessions.start();
  expect(started.isOk()).toBe(true);
  expect(sessions.hasActiveSession()).toBe(true);
  expect((await sessions.start()).isErr()).toBe(true);
  const unknown = await sessions.complete({ code: 'code', error: null, state: 'unknown' });
  expect(unknown.isErr() && unknown.error._tag).toBe('AuthStateMismatchError');
  now += 10 * 60_000 + 1;
  expect(sessions.hasActiveSession()).toBe(false);
});
