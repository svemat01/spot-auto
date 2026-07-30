import { access, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

import { atomicWrite } from '../shared/atomic-write';
import { StatusStoreError } from '../shared/errors';

export class AuthRequiredMarker {
  private readonly path: string;
  constructor(stateDir: string) {
    this.path = join(stateDir, 'auth-required');
  }
  async exists(): Promise<ResultType<boolean, StatusStoreError>> {
    try {
      await access(this.path);
      return Result.ok(true);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? Result.ok(false)
        : Result.err(new StatusStoreError({ message: 'Could not inspect auth-required marker.' }));
    }
  }
  async create(reason: string): Promise<ResultType<void, StatusStoreError>> {
    const written = await atomicWrite(this.path, `${reason}\n`);
    return written.mapError(
      () => new StatusStoreError({ message: 'Could not write auth-required marker.' }),
    );
  }
  async clear(): Promise<ResultType<void, StatusStoreError>> {
    try {
      await unlink(this.path);
      return Result.ok(undefined);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? Result.ok(undefined)
        : Result.err(new StatusStoreError({ message: 'Could not remove auth-required marker.' }));
    }
  }
}
