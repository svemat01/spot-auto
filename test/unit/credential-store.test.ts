import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FileCredentialStore } from '../../src/auth/credential-store';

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
