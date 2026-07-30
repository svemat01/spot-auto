import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SyncLock } from '../../src/operations/sync-lock';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) => await rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-lock-'));
  directories.push(directory);
  return directory;
}

describe('synchronization lock', () => {
  test('rejects a concurrent active lock and permits acquisition after release', async () => {
    const directory = await temporaryDirectory();
    const active = new SyncLock(directory, 1, { now: () => new Date(), processExists: () => true });
    const release = (await active.acquire('test')).unwrap();
    const second = await active.acquire('test');
    expect(second.isErr() && second.error._tag).toBe('SyncAlreadyRunningError');
    await release();
    expect((await active.acquire('test')).isOk()).toBe(true);
  });

  test('reclaims only an old lock whose recorded process is gone', async () => {
    const directory = await temporaryDirectory();
    const then = new Date('2026-01-01T00:00:00.000Z');
    const old = new SyncLock(directory, 60_000, { now: () => then, processExists: () => false });
    const release = (await old.acquire('test')).unwrap();
    const lockPath = join(directory, 'sync.lock');
    await utimes(lockPath, new Date(0), new Date(0));
    const newer = new SyncLock(directory, 60_000, {
      now: () => new Date('2026-01-02T00:00:00.000Z'),
      processExists: () => false,
    });
    expect((await newer.acquire('reclaimed')).isOk()).toBe(true);
    await release();
  });

  test('does not reclaim an old lock while its process is still alive', async () => {
    const directory = await temporaryDirectory();
    const old = new SyncLock(directory, 1, {
      now: () => new Date('2026-01-01T00:00:00.000Z'),
      processExists: () => true,
    });
    const release = (await old.acquire('test')).unwrap();
    await utimes(join(directory, 'sync.lock'), new Date(0), new Date(0));
    const contender = new SyncLock(directory, 1, {
      now: () => new Date('2026-01-02T00:00:00.000Z'),
      processExists: () => true,
    });
    expect((await contender.acquire('test')).isErr()).toBe(true);
    await release();
  });
});
