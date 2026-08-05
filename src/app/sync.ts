import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { isManagedPlaylistSummary, managedPlaylistDescription } from '../playlist/description';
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

function playlistDescription(
  plan: { desired: readonly PlannedEpisode[] },
  synchronizedAt: Date,
): string {
  return managedPlaylistDescription({
    episodeCount: plan.desired.length,
    showCount: new Set(plan.desired.map((episode) => episode.showId)).size,
    synchronizedAt,
  });
}

function descriptionWarning(error: AppError): PlanWarning {
  return {
    code: 'description-update-failed',
    message: `Spotauto could not write the managed playlist description: ${error.message}`,
  };
}

export async function synchronize(
  spotify: SpotifyClient,
  config: ConfigV1,
  options: SynchronizeOptions = {},
): Promise<ResultType<SyncResult, AppError>> {
  const dryRun = options.dryRun ?? false;
  return await Result.gen(async function* () {
    const playlistId = yield* parsePlaylistId(config.playlist.id);
    const synchronizedAt = options.now ?? new Date();
    const plan = yield* Result.await(
      buildRemotePlaylistPlan(spotify, config, {
        now: synchronizedAt,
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
    if (isNoop(plan)) {
      if (!config.playlist.updateDescription)
        return Result.ok({ status: 'unchanged' as const, ...base });
      const playlist = await spotify.getPlaylist(playlistId);
      if (playlist.isErr() || isManagedPlaylistSummary(playlist.value.description))
        return Result.ok({ status: 'unchanged' as const, ...base });
      const description = await spotify.updatePlaylistDetails(playlistId, {
        description: playlistDescription(plan, synchronizedAt),
      });
      return Result.ok({
        status: description.isOk() ? ('updated' as const) : ('unchanged' as const),
        ...base,
        ...(description.isOk()
          ? {}
          : { warnings: [...base.warnings, descriptionWarning(description.error)] }),
      });
    }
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
    const desiredUris = safe.desired.map((episode) => episode.uri);
    const mutation = await spotify.replacePlaylistItems(playlistId, desiredUris);
    let snapshotId: string | undefined;
    let mutationWarning: PlanWarning | undefined;
    if (mutation.isErr()) {
      // PUT is deliberately not retried. A timeout or 5xx can still mean Spotify
      // applied it, so reconcile the remote sequence before reporting an outcome.
      const reconciled = await spotify.getAllPlaylistItems(playlistId);
      if (reconciled.isErr())
        return Result.err(
          new PlaylistSafetyError({
            message: `Playlist replacement outcome is unknown: ${mutation.error.message}. Spotify could not be re-read.`,
            reason: 'unknown-outcome',
          }),
        );
      const appliedDespiteError =
        reconciled.value.length === desiredUris.length &&
        reconciled.value.every((entry, index) => entry.uri === desiredUris[index]);
      if (!appliedDespiteError) {
        const unchanged =
          reconciled.value.length === plan.current.length &&
          reconciled.value.every((entry, index) => entry.uri === plan.current[index]?.uri);
        if (unchanged) return Result.err(mutation.error);
        return Result.err(
          new PlaylistSafetyError({
            message: `Playlist replacement outcome is unknown: ${mutation.error.message}. Remote contents changed but do not match the plan.`,
            reason: 'unknown-outcome',
          }),
        );
      }
      mutationWarning = {
        code: 'mutation-reconciled',
        message:
          'Spotify reported a replacement error, but the desired playlist contents were applied.',
      };
    } else snapshotId = mutation.value.snapshotId;
    // Metadata is deliberately last: a failed destructive mutation must never
    // leave the playlist advertising a plan that was not applied.
    const description = config.playlist.updateDescription
      ? await spotify.updatePlaylistDetails(playlistId, {
          description: playlistDescription(plan, synchronizedAt),
        })
      : undefined;
    const descriptionFailure = description?.isErr()
      ? descriptionWarning(description.error)
      : undefined;
    const warnings = [
      ...base.warnings,
      ...(mutationWarning === undefined ? [] : [mutationWarning]),
      ...(descriptionFailure === undefined ? [] : [descriptionFailure]),
    ];
    return Result.ok({
      status: 'updated' as const,
      ...base,
      ...(snapshotId === undefined ? {} : { snapshotId }),
      ...(warnings.length === base.warnings.length ? {} : { warnings }),
    });
  });
}
