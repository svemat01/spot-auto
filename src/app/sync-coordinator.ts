import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { AuthRequiredMarker } from '../operations/auth-required-marker';
import { StatusStore } from '../operations/status-store';
import { SyncLock } from '../operations/sync-lock';
import { AuthRequiredError, type AppError } from '../shared/errors';
import type { SpotifyClient } from '../spotify/types';
import { synchronize, type SyncResult } from './sync';

export class SyncCoordinator {
  constructor(
    private readonly input: {
      config: ConfigV1;
      spotify: SpotifyClient;
      stateDir: string;
      runtimeDir: string;
    },
  ) {}

  async run(options: {
    source: 'cli' | 'web';
    dryRun?: boolean;
    onProgress?: (message: string) => void;
  }): Promise<ResultType<SyncResult, AppError>> {
    const dryRun = options.dryRun ?? false;
    const lock = new SyncLock(this.input.runtimeDir);
    const acquired = await lock.acquire(options.source);
    if (acquired.isErr()) return Result.err(acquired.error);
    const marker = new AuthRequiredMarker(this.input.stateDir);
    const status = new StatusStore(this.input.stateDir);
    try {
      const markerPresent = await marker.exists();
      if (markerPresent.isErr()) return Result.err(markerPresent.error);
      if (markerPresent.value) {
        const error = new AuthRequiredError({
          message: 'Spotify authorization is required. Run spotauto auth.',
          reason: 'auth-required-marker',
        });
        if (!dryRun) {
          const written = await status.write({
            version: 1,
            status: 'auth-required',
            message: error.message,
            reason: error.reason,
            errorTag: error._tag,
            completedAt: new Date().toISOString(),
          });
          if (written.isErr()) return Result.err(written.error);
        }
        return Result.err(error);
      }
      if (!dryRun) {
        const running = await status.write({
          version: 1,
          status: 'running',
          message: 'Synchronization is running',
          startedAt: new Date().toISOString(),
        });
        if (running.isErr()) return Result.err(running.error);
      }
      const result = await synchronize(this.input.spotify, this.input.config, {
        dryRun,
        ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      });
      if (result.isErr()) {
        if (!dryRun) {
          if (result.error._tag === 'AuthRequiredError') {
            const marked = await marker.create(result.error.reason);
            if (marked.isErr()) return Result.err(marked.error);
          }
          const written = await status.write({
            version: 1,
            status: result.error._tag === 'AuthRequiredError' ? 'auth-required' : 'failed',
            message: result.error.message,
            ...(result.error._tag === 'AuthRequiredError' ? { reason: result.error.reason } : {}),
            errorTag: result.error._tag,
            completedAt: new Date().toISOString(),
          });
          if (written.isErr()) return Result.err(written.error);
        }
        return Result.err(result.error);
      }
      if (!dryRun) {
        const cleared = await marker.clear();
        if (cleared.isErr()) return Result.err(cleared.error);
        const written = await status.write({
          version: 1,
          status: result.value.status === 'updated' ? 'success' : 'unchanged',
          message: result.value.status,
          playlistId: result.value.playlistId,
          previousCount: result.value.previousCount,
          currentCount: result.value.currentCount,
          added: result.value.added,
          removed: result.value.removed,
          retained: result.value.retained,
          completedAt: new Date().toISOString(),
        });
        if (written.isErr()) return Result.err(written.error);
      }
      return result;
    } finally {
      await acquired.value();
    }
  }
}
