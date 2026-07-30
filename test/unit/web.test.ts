import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Result } from 'better-result';

import { StatusStore } from '../../src/operations/status-store';
import { validateManagementBinding } from '../../src/web/serve';
import { createManagementHandler } from '../../src/web/server';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) => await rm(directory, { recursive: true, force: true })),
  );
});

test('management handler protects the dashboard and exposes health', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-'));
  directories.push(stateDir);
  const statusStore = new StatusStore(stateDir);
  await statusStore.write({ version: 1, status: 'never-run', message: 'No sync has run yet.' });
  const handler = createManagementHandler({
    statusStore,
    managementToken: 'secret',
    secureCookies: true,
    operations: {
      plan: async () =>
        Result.ok({
          current: [],
          desired: [],
          added: [],
          removed: [],
          retained: [],
          excluded: [],
          warnings: [],
        }),
      sync: async () => Result.ok({ status: 'unchanged', added: 0, removed: 0 }),
    },
  });
  expect((await handler(new Request('http://spotauto/health'))).status).toBe(200);
  expect((await handler(new Request('http://spotauto/'))).status).toBe(401);
  expect(
    (
      await handler(
        new Request('http://spotauto/plan', {
          method: 'POST',
          body: new URLSearchParams({ csrf: 'wrong' }),
        }),
      )
    ).status,
  ).toBe(401);
});

test('management UI requires a token beyond loopback', () => {
  expect(() =>
    validateManagementBinding(
      { host: '0.0.0.0', idleTimeout: '15m', secureCookies: false },
      undefined,
    ),
  ).toThrow();
  expect(() =>
    validateManagementBinding(
      { host: '127.0.0.1', idleTimeout: '15m', secureCookies: false },
      undefined,
    ),
  ).not.toThrow();
  expect(() =>
    validateManagementBinding(
      { host: '0.0.0.0', idleTimeout: '15m', secureCookies: true },
      'token',
    ),
  ).not.toThrow();
});
