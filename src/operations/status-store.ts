import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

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
const statusSchema = v.strictObject({
  version: v.literal(1),
  status: v.picklist(['never-run', 'success', 'unchanged', 'auth-required', 'failed', 'running']),
  message: v.string(),
  reason: v.optional(v.string()),
  startedAt: v.optional(v.string()),
  completedAt: v.optional(v.string()),
  playlistId: v.optional(v.string()),
  previousCount: v.optional(v.number()),
  currentCount: v.optional(v.number()),
  added: v.optional(v.number()),
  removed: v.optional(v.number()),
  retained: v.optional(v.number()),
  managementUrl: v.optional(v.string()),
  errorTag: v.optional(v.string()),
});
export class StatusStore {
  private readonly path: string;
  constructor(stateDir: string) {
    this.path = join(stateDir, 'status.json');
  }
  async read(): Promise<ResultType<OperationalStatus, StatusStoreError>> {
    try {
      const parsed = v.safeParse(statusSchema, JSON.parse(await readFile(this.path, 'utf8')));
      return parsed.success
        ? Result.ok(parsed.output as OperationalStatus)
        : Result.err(
            new StatusStoreError({
              message: 'Operational status has invalid structure or version',
            }),
          );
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
