import { expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Result } from 'better-result';

import {
  EnvironmentCredentialStore,
  FileCredentialStore,
  type StoredCredentials,
} from '../../src/auth/credential-store';
import type { CredentialStoreError } from '../../src/shared/errors';

const credentials: StoredCredentials = {
  version: 1,
  clientId: 'client-id',
  refreshToken: 'refresh-token',
  grantedScopes: ['user-read-private'],
  authorizedAt: '2026-07-30T00:00:00.000Z',
  spotifyUserId: 'spotify-user',
};

function expectCredentialError(result: Result<unknown, CredentialStoreError>): void {
  expect(result.isErr()).toBe(true);
  if (result.isErr()) expect(result.error._tag).toBe('CredentialStoreError');
}

test('file credentials treat an absent file as no authorization and remove idempotently', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-credentials-'));
  try {
    const store = new FileCredentialStore(join(directory, 'credentials.json'));
    expect((await store.read()).unwrap()).toBeNull();
    expect((await store.remove()).isOk()).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('file credentials validate persisted data and reject malformed data', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-credentials-'));
  const path = join(directory, 'credentials.json');
  try {
    const store = new FileCredentialStore(path);
    expect((await store.write(credentials)).isOk()).toBe(true);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(credentials);
    expect((await store.read()).unwrap()).toEqual(credentials);

    await writeFile(path, '{invalid json');
    expectCredentialError(await store.read());
    await writeFile(path, JSON.stringify({ version: 2 }));
    expectCredentialError(await store.read());

    await chmod(path, 0o000);
    const unreadable = await store.read();
    if (process.platform !== 'win32' && process.getuid?.() !== 0) expectCredentialError(unreadable);
  } finally {
    await chmod(path, 0o600).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

test('environment credentials validate content and remain read-only', async () => {
  const valid = new EnvironmentCredentialStore(JSON.stringify(credentials));
  expect((await valid.read()).unwrap()).toEqual(credentials);
  expectCredentialError(await valid.write());
  expectCredentialError(await valid.remove());
  expectCredentialError(await new EnvironmentCredentialStore('{bad').read());
  expectCredentialError(
    await new EnvironmentCredentialStore(JSON.stringify({ version: 2 })).read(),
  );
});
