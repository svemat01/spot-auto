import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { persistAuthRequired } from '../../src/app/auth-failure';
import { StatusStore } from '../../src/operations/status-store';
import { AuthRequiredError } from '../../src/shared/errors';

test('persists a marker and actionable status for a required authorization', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-auth-failure-'));
  try {
    const error = new AuthRequiredError({
      message: 'Run spotauto auth.',
      reason: 'missing-credentials',
    });
    expect(
      (await persistAuthRequired(stateDir, error, new Date('2026-01-01T00:00:00Z'))).isOk(),
    ).toBe(true);
    expect(await readFile(join(stateDir, 'auth-required'), 'utf8')).toBe('missing-credentials\n');
    expect((await new StatusStore(stateDir).read()).unwrap()).toMatchObject({
      status: 'auth-required',
      errorTag: 'AuthRequiredError',
      reason: 'missing-credentials',
    });
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
