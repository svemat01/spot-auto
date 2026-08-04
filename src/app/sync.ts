import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { managedPlaylistDescription } from '../playlist/description';
import { isNoop } from '../playlist/planner';
import { validatePlaylistPlan } from '../playlist/safety';
import type {
  ExcludedEpisode,
  PlannedEpisode,
  PlaylistEntry,
  PlanWarning,
} from '../playlist/types';
import { PlaylistSafetyError, type AppError } from '../shared/errors';
import { parsePlaylistId } from '../spotify/ids';
import type { SpotifyClient } from '../spotify/types';
import { buildRemotePlaylistPlan, type BuildRemotePlaylistPlanOptions } from './plan';

export type EpisodeSummary = {
  uri: string;
  title?: string;
  releaseDate?: string;
  playback?: PlannedEpisode['playback'];
  showIndex?: number;
};

export type SyncResult = {
  status: 'updated' | 'unchanged' | 'would-update';
  playlistId: string;
  previousCount: number;
  currentCount: number;
  added: number;
  removed: number;
  retained: number;
  moved: number;
  snapshotId?: string;
  addedEpisodes: readonly PlannedEpisode[];
  removedEpisodes: readonly PlaylistEntry[];
  retainedEpisodes: readonly PlannedEpisode[];
  desiredOrder: readonly PlannedEpisode[];
  excluded: readonly (ExcludedEpisode & { reason: ExcludedEpisode['reason'] })[];
  warnings: readonly PlanWarning[];
};

function summarizePlan(plan: {
  added: readonly PlannedEpisode[];
  removed: readonly PlaylistEntry[];
  retained: readonly PlannedEpisode[];
  desired: readonly PlannedEpisode[];
  excluded: readonly ExcludedEpisode[];
  warnings: readonly PlanWarning[];
}): Pick<
  SyncResult,
  | 'addedEpisodes'
  | 'removedEpisodes'
  | 'retainedEpisodes'
  | 'desiredOrder'
  | 'excluded'
  | 'warnings'
> {
  return {
    addedEpisodes: plan.added,
    removedEpisodes: plan.removed,
    retainedEpisodes: plan.retained,
    desiredOrder: plan.desired,
    excluded: plan.excluded,
    warnings: plan.warnings,
  };
}

export type SynchronizeOptions = BuildRemotePlaylistPlanOptions & {
  dryRun?: boolean;
};

export async function synchronize(
  spotify: SpotifyClient,
  config: ConfigV1,
  options: SynchronizeOptions = {},
): Promise<ResultType<SyncResult, AppError>> {
  const dryRun = options.dryRun ?? false;
  return await Result.gen(async function* () {
    const playlistId = yield* parsePlaylistId(config.playlist.id);
    const plan = yield* Result.await(
      buildRemotePlaylistPlan(spotify, config, {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      }),
    );
    const episodeDetails = summarizePlan(plan);
    const base = {
      playlistId,
      previousCount: plan.current.length,
      currentCount: plan.desired.length,
      added: plan.added.length,
      removed: plan.removed.length,
      retained: plan.retained.length,
      moved: plan.moved?.length ?? 0,
      ...episodeDetails,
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
    if (dryRun) return Result.ok({ status: 'would-update' as const, ...base });
    // Spotify replacement has no compare-and-swap precondition. Re-read the full
    // remote sequence immediately before mutation rather than overwriting a manual
    // edit made while candidates were being scanned.
    const latest = yield* Result.await(spotify.getAllPlaylistItems(playlistId));
    if (
      latest.length !== plan.current.length ||
      latest.some((entry, index) => entry.uri !== plan.current[index]?.uri)
    )
      return Result.err(
        new PlaylistSafetyError({
          message: `Playlist changed after planning (snapshot ${playlist.snapshotId ?? 'unavailable'}). Re-run sync.`,
          reason: 'stale-plan',
        }),
      );
    const applied = yield* Result.await(
      spotify.replacePlaylistItems(
        playlistId,
        safe.desired.map((episode) => episode.uri),
      ),
    );
    // Metadata is deliberately last: a failed destructive mutation must never
    // leave the playlist advertising a plan that was not applied.
    if (config.playlist.updateDescription)
      yield* Result.await(
        spotify.updatePlaylistDetails(playlistId, { description: managedPlaylistDescription }),
      );
    return Result.ok({
      status: 'updated' as const,
      ...base,
      snapshotId: applied.snapshotId,
    });
  });
}
