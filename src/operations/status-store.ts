import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

import { atomicJsonWrite } from '../shared/atomic-write';
import { StatusStoreError } from '../shared/errors';

export type OperationalStatus = {
  version: 1;
  status: 'never-run' | 'success' | 'unchanged' | 'auth-required' | 'failed' | 'running';
  message: string;
  reason?: string;
  startedAt?: string;
  completedAt?: string;
  playlistId?: string;
  previousCount?: number;
  currentCount?: number;
  added?: number;
  removed?: number;
  retained?: number;
  managementUrl?: string;
  errorTag?: string;
};
export class StatusStore {
  private readonly path: string;
  constructor(stateDir: string) {
    this.path = join(stateDir, 'status.json');
  }
  async read(): Promise<ResultType<OperationalStatus, StatusStoreError>> {
    try {
      return Result.ok(JSON.parse(await readFile(this.path, 'utf8')) as OperationalStatus);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? Result.ok({ version: 1, status: 'never-run', message: 'No sync has run yet.' })
        : Result.err(new StatusStoreError({ message: 'Could not read operational status' }));
    }
  }
  async write(status: OperationalStatus): Promise<ResultType<void, StatusStoreError>> {
    const result = await atomicJsonWrite(this.path, status);
    return result.mapError(
      () => new StatusStoreError({ message: 'Could not write operational status' }),
    );
  }
}
