import { Result, type Result as ResultType } from 'better-result';

import { AuthRequiredMarker } from '../operations/auth-required-marker';
import { StatusStore } from '../operations/status-store';
import { type AppError, type StatusStoreError } from '../shared/errors';

export async function persistAuthRequired(
  stateDir: string,
  error: AppError,
  now = new Date(),
): Promise<ResultType<void, StatusStoreError>> {
  if (error._tag !== 'AuthRequiredError') return Result.ok(undefined);
  const marker = await new AuthRequiredMarker(stateDir).create(error.reason);
  if (marker.isErr()) return marker;
  return await new StatusStore(stateDir).write({
    version: 1,
    status: 'auth-required',
    message: error.message,
    reason: error.reason,
    errorTag: error._tag,
    completedAt: now.toISOString(),
  });
}
