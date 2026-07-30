import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { StatusStore } from '../../src/operations/status-store';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) => await rm(directory, { recursive: true, force: true })),
  );
});

test('returns never-run when no status file exists', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-status-'));
  directories.push(directory);
  expect((await new StatusStore(directory).read()).unwrap().status).toBe('never-run');
});
