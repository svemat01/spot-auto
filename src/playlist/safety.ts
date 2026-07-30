import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { PlaylistSafetyError } from '../shared/errors';
import type { PlaylistPlan } from './types';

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
  return Result.ok(plan);
}
