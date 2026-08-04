import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { PlaylistSafetyError } from '../shared/errors';
import type { PlaylistPlan } from './types';

/** Ratio checks are unreliable on tiny playlists (e.g. 3/3 = 100% removal). */
const MIN_REMOVAL_CHECK_SIZE = 5;

export function validatePlaylistPlan(
  plan: PlaylistPlan,
  playlist: ConfigV1['playlist'],
): ResultType<PlaylistPlan, PlaylistSafetyError> {
  if (!playlist.exclusive)
    return Result.err(
      new PlaylistSafetyError({
        message: 'v1 only replaces exclusive playlists',
        reason: 'non-exclusive',
      }),
    );
  if (plan.desired.length > 100)
    return Result.err(
      new PlaylistSafetyError({
        message: 'Spotify replacement is capped at 100 items',
        reason: 'too-many-items',
      }),
    );
  if (plan.desired.length === 0 && !playlist.allowEmpty)
    return Result.err(
      new PlaylistSafetyError({
        message: 'Refusing to replace playlist with no episodes',
        reason: 'empty-plan',
      }),
    );
  const unknownRemovals = plan.removed.filter(
    (item) => item.kind !== undefined && item.kind !== 'episode',
  );
  if (unknownRemovals.length > (playlist.maxUnknownRemovals ?? 0))
    return Result.err(
      new PlaylistSafetyError({
        message: `Refusing to remove ${unknownRemovals.length} non-episode or unavailable playlist items.`,
        reason: 'unknown-removals',
      }),
    );
  if (plan.current.length >= MIN_REMOVAL_CHECK_SIZE) {
    const removalRatio = plan.removed.length / plan.current.length;
    if (removalRatio > playlist.maxRemovalRatio)
      return Result.err(
        new PlaylistSafetyError({
          message: `Refusing to remove ${plan.removed.length} of ${plan.current.length} playlist items.`,
          reason: 'suspicious-removal-count',
        }),
      );
    const churnRatio =
      (plan.added.length + plan.removed.length) /
      Math.max(plan.current.length, plan.desired.length);
    if (playlist.maxChurnRatio !== undefined && churnRatio > playlist.maxChurnRatio)
      return Result.err(
        new PlaylistSafetyError({
          message: `Refusing playlist churn of ${(churnRatio * 100).toFixed(1)}%.`,
          reason: 'excessive-churn',
        }),
      );
  }
  if (playlist.minRetainedItems !== undefined && plan.retained.length < playlist.minRetainedItems)
    return Result.err(
      new PlaylistSafetyError({
        message: `Refusing plan retaining only ${plan.retained.length} items.`,
        reason: 'too-few-retained',
      }),
    );
  return Result.ok(plan);
}
