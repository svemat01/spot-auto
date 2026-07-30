import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

import { SyncAlreadyRunningError } from '../shared/errors';

export class SyncLock {
  private readonly path: string;
  constructor(runtimeDir: string) {
    this.path = join(runtimeDir, 'sync.lock');
  }
  async acquire(source: string): Promise<ResultType<() => Promise<void>, SyncAlreadyRunningError>> {
    const made = await Result.tryPromise({
      try: async () => {
        await mkdir(this.path, { recursive: false });
      },
      catch: () =>
        new SyncAlreadyRunningError({
          message: 'Another synchronization is already running',
          lockPath: this.path,
        }),
    });
    if (made.isErr()) return Result.err<() => Promise<void>, SyncAlreadyRunningError>(made.error);
    await Bun.write(
      join(this.path, 'metadata.json'),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), source }),
    );
    return Result.ok(async () => {
      await rm(this.path, { recursive: true, force: true });
    });
  }
}
