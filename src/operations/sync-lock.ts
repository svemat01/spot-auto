import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

import { atomicJsonWrite } from '../shared/atomic-write';
import { SyncAlreadyRunningError } from '../shared/errors';

type LockMetadata = { pid: number; startedAt: string; source: string };
type SyncLockDependencies = {
  now: () => Date;
  processExists: (pid: number) => boolean;
};

const defaultDependencies: SyncLockDependencies = {
  now: () => new Date(),
  processExists: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
};

export class SyncLock {
  private readonly path: string;
  constructor(
    runtimeDir: string,
    private readonly staleAfterMs = 6 * 60 * 60 * 1_000,
    private readonly dependencies: SyncLockDependencies = defaultDependencies,
  ) {
    this.path = join(runtimeDir, 'sync.lock');
  }

  async acquire(source: string): Promise<ResultType<() => Promise<void>, SyncAlreadyRunningError>> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    if (await this.tryCreate(source))
      return Result.ok(async () => await rm(this.path, { recursive: true, force: true }));
    if (!(await this.isStale())) {
      return Result.err(
        new SyncAlreadyRunningError({
          message: 'Another synchronization is already running',
          lockPath: this.path,
        }),
      );
    }
    await rm(this.path, { recursive: true, force: true });
    if (!(await this.tryCreate(source))) {
      return Result.err(
        new SyncAlreadyRunningError({
          message: 'Another synchronization is already running',
          lockPath: this.path,
        }),
      );
    }
    return Result.ok(async () => await rm(this.path, { recursive: true, force: true }));
  }

  private async tryCreate(source: string): Promise<boolean> {
    try {
      await mkdir(this.path, { recursive: false, mode: 0o700 });
      const written = await atomicJsonWrite(join(this.path, 'metadata.json'), {
        pid: process.pid,
        startedAt: this.dependencies.now().toISOString(),
        source,
      } satisfies LockMetadata);
      if (written.isErr()) {
        await rm(this.path, { recursive: true, force: true });
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private async isStale(): Promise<boolean> {
    try {
      const [metadataText, information] = await Promise.all([
        readFile(join(this.path, 'metadata.json'), 'utf8'),
        stat(this.path),
      ]);
      const metadata = JSON.parse(metadataText) as Partial<LockMetadata>;
      if (typeof metadata.pid !== 'number') return false;
      const age = this.dependencies.now().getTime() - information.mtime.getTime();
      return age >= this.staleAfterMs && !this.dependencies.processExists(metadata.pid);
    } catch {
      return false;
    }
  }
}
