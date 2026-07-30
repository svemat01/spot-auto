import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { managedPlaylistDescription } from '../playlist/description';
import { isNoop } from '../playlist/planner';
import { validatePlaylistPlan } from '../playlist/safety';
import { PlaylistSafetyError, type AppError } from '../shared/errors';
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
  return await Result.gen(async function* () {
    const playlistId = yield* parsePlaylistId(config.playlist.id);
    const plan = yield* Result.await(buildRemotePlaylistPlan(spotify, config));
    const base = {
      playlistId,
      previousCount: plan.current.length,
      currentCount: plan.desired.length,
      added: plan.added.length,
      removed: plan.removed.length,
      retained: plan.retained.length,
    };
    // A no-op never replaces playlist contents, so mutation-only safety checks (such as
    // exclusivity and empty replacements) must not turn it into a failure.
    if (isNoop(plan)) return Result.ok({ status: 'unchanged' as const, ...base });
    const safe = yield* validatePlaylistPlan(plan, config.playlist);
    const [userResult, playlistResult] = await Promise.all([
      spotify.getCurrentUser(),
      spotify.getPlaylist(playlistId),
    ]);
    const user = yield* userResult;
    const playlist = yield* playlistResult;
    if (playlist.ownerId !== user.id && !playlist.collaborative) {
      return Result.err(
        new PlaylistSafetyError({
          message: 'Target playlist is not owned by the current user and is not collaborative.',
          reason: 'not-writable',
        }),
      );
    }
    if (dryRun) return Result.ok({ status: 'unchanged' as const, ...base });
    if (config.playlist.updateDescription) {
      yield* Result.await(
        spotify.updatePlaylistDetails(playlistId, { description: managedPlaylistDescription }),
      );
    }
    const applied = yield* Result.await(
      spotify.replacePlaylistItems(
        playlistId,
        safe.desired.map((episode) => episode.uri),
      ),
    );
    return Result.ok({ status: 'updated' as const, ...base, snapshotId: applied.snapshotId });
  });
}
