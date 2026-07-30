import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readCredentialValue } from '../../src/shared/credential-value';

const directories: string[] = [];
const originalCredentialsDirectory = process.env['CREDENTIALS_DIRECTORY'];
const originalOverride = process.env['SPOTAUTO_CREDENTIAL_WEBHOOK_TOKEN'];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) => await rm(directory, { recursive: true, force: true })),
  );
  if (originalCredentialsDirectory === undefined) delete process.env['CREDENTIALS_DIRECTORY'];
  else process.env['CREDENTIALS_DIRECTORY'] = originalCredentialsDirectory;
  if (originalOverride === undefined) delete process.env['SPOTAUTO_CREDENTIAL_WEBHOOK_TOKEN'];
  else process.env['SPOTAUTO_CREDENTIAL_WEBHOOK_TOKEN'] = originalOverride;
});

test('resolves explicit environment credential overrides before systemd credentials', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-credentials-'));
  directories.push(directory);
  process.env['CREDENTIALS_DIRECTORY'] = directory;
  await Bun.write(join(directory, 'webhook-token'), 'from-file\n');
  expect((await readCredentialValue('webhook-token')).unwrap()).toBe('from-file');
  process.env['SPOTAUTO_CREDENTIAL_WEBHOOK_TOKEN'] = 'from-environment';
  expect((await readCredentialValue('webhook-token')).unwrap()).toBe('from-environment');
});
