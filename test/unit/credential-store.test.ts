import { expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Result } from 'better-result';

import {
  EnvironmentCredentialStore,
  FileCredentialStore,
  PrioritizedCredentialStore,
  SystemdCredentialStore,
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

test('writable credentials take precedence over immutable bootstrap credentials', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-system-credentials-'));
  try {
    const fileStore = new FileCredentialStore(join(directory, 'credentials.json'));
    expect((await fileStore.write({ ...credentials, clientId: 'file-client' })).isOk()).toBe(true);
    await writeFile(
      join(directory, 'spotify-credentials'),
      JSON.stringify({ ...credentials, clientId: 'systemd-client' }),
    );
    const systemdFirst = new PrioritizedCredentialStore(
      [new EnvironmentCredentialStore(), new SystemdCredentialStore(directory)],
      fileStore,
    );
    expect((await systemdFirst.read()).unwrap()?.clientId).toBe('file-client');

    const environmentFirst = new PrioritizedCredentialStore(
      [
        new EnvironmentCredentialStore(
          JSON.stringify({ ...credentials, clientId: 'environment-client' }),
        ),
        new SystemdCredentialStore(directory),
      ],
      fileStore,
    );
    expect((await environmentFirst.read()).unwrap()?.clientId).toBe('file-client');
    expect(
      (
        await environmentFirst.write({
          ...credentials,
          clientId: 'written-client',
        })
      ).isOk(),
    ).toBe(true);
    expect((await fileStore.read()).unwrap()?.clientId).toBe('written-client');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('credential stores expose their effective source and writability', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-credential-source-'));
  try {
    const file = new FileCredentialStore(join(directory, 'credentials.json'));
    await file.write(credentials);
    expect((await file.readWithSource()).unwrap()).toMatchObject({
      source: 'file',
      writable: true,
    });

    const environment = new EnvironmentCredentialStore(JSON.stringify(credentials));
    expect((await environment.readWithSource()).unwrap()).toMatchObject({
      source: 'environment',
      writable: false,
    });

    await writeFile(join(directory, 'spotify-credentials'), JSON.stringify(credentials));
    const systemd = new SystemdCredentialStore(directory);
    expect((await systemd.readWithSource()).unwrap()).toMatchObject({
      source: 'systemd',
      writable: false,
    });

    const prioritized = new PrioritizedCredentialStore([environment, systemd], file);
    expect((await prioritized.readWithSource()).unwrap()).toMatchObject({
      source: 'file',
      writable: true,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
