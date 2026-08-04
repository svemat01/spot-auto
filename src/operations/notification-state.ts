import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

import { atomicJsonWrite } from '../shared/atomic-write';
import { StatusStoreError } from '../shared/errors';

export type NotificationState = {
  version: 1;
  lastFingerprint?: string;
  lastSentAt?: string;
  unresolvedFailure?: string;
};
const notificationStateSchema = v.strictObject({
  version: v.literal(1),
  lastFingerprint: v.optional(v.string()),
  lastSentAt: v.optional(v.string()),
  unresolvedFailure: v.optional(v.string()),
});
export class NotificationStateStore {
  constructor(private readonly path: string) {}
  static inStateDirectory(stateDir: string): NotificationStateStore {
    return new NotificationStateStore(join(stateDir, 'notification-state.json'));
  }
  async read(): Promise<ResultType<NotificationState, StatusStoreError>> {
    try {
      const parsed = v.safeParse(
        notificationStateSchema,
        JSON.parse(await readFile(this.path, 'utf8')),
      );
      return parsed.success
        ? Result.ok(parsed.output as NotificationState)
        : Result.err(
            new StatusStoreError({
              message: 'Notification state has invalid structure or version',
            }),
          );
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? Result.ok({ version: 1 })
        : Result.err(new StatusStoreError({ message: 'Could not read notification state' }));
    }
  }
  async write(state: NotificationState): Promise<ResultType<void, StatusStoreError>> {
    return (await atomicJsonWrite(this.path, state)).mapError(
      () => new StatusStoreError({ message: 'Could not write notification state' }),
    );
  }
}
