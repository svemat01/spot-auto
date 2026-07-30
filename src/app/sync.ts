import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { isNoop } from '../playlist/planner';
import { validatePlaylistPlan } from '../playlist/safety';
import type { AppError } from '../shared/errors';
import { parsePlaylistId } from '../spotify/ids';
import type { SpotifyClient } from '../spotify/types';
import { buildRemotePlaylistPlan } from './plan';

export type SyncResult = {
  status: 'updated' | 'unchanged';
  playlistId: string;
  previousCount: number;
  currentCount: number;
  added: number;
  removed: number;
  retained: number;
  snapshotId?: string;
};
export async function synchronize(
  spotify: SpotifyClient,
  config: ConfigV1,
  dryRun = false,
): Promise<ResultType<SyncResult, AppError>> {
  const playlistId = parsePlaylistId(config.playlist.id);
  if (playlistId.isErr()) return Result.err<SyncResult, AppError>(playlistId.error);
  const plan = await buildRemotePlaylistPlan(spotify, config);
  if (plan.isErr()) return Result.err<SyncResult, AppError>(plan.error);
  const safe = validatePlaylistPlan(plan.value, config.playlist);
  if (safe.isErr()) return Result.err<SyncResult, AppError>(safe.error);
  const base = {
    playlistId: playlistId.value,
    previousCount: safe.value.current.length,
    currentCount: safe.value.desired.length,
    added: safe.value.added.length,
    removed: safe.value.removed.length,
    retained: safe.value.retained.length,
  };
  if (dryRun || isNoop(safe.value)) return Result.ok({ status: 'unchanged', ...base });
  const applied = await spotify.replacePlaylistItems(
    playlistId.value,
    safe.value.desired.map((episode) => episode.uri),
  );
  return applied.map((snapshot) => ({
    status: 'updated' as const,
    ...base,
    snapshotId: snapshot.snapshotId,
  }));
}
