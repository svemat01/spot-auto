import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { fetchEpisodeCandidates } from '../playlist/fetch-candidates';
import { buildPlaylistPlan } from '../playlist/planner';
import type { PlaylistPlan } from '../playlist/types';
import type { AppError } from '../shared/errors';
import { parsePlaylistId } from '../spotify/ids';
import type { SpotifyClient } from '../spotify/types';

export async function buildRemotePlaylistPlan(
  spotify: SpotifyClient,
  config: ConfigV1,
  now = new Date(),
): Promise<ResultType<PlaylistPlan, AppError>> {
  const playlistId = parsePlaylistId(config.playlist.id);
  if (playlistId.isErr()) return Result.err<PlaylistPlan, AppError>(playlistId.error);
  const [current, candidates] = await Promise.all([
    spotify.getAllPlaylistItems(playlistId.value),
    fetchEpisodeCandidates(spotify, config),
  ]);
  if (current.isErr()) return Result.err<PlaylistPlan, AppError>(current.error);
  if (candidates.isErr()) return Result.err<PlaylistPlan, AppError>(candidates.error);
  return Result.ok(buildPlaylistPlan(config, current.value, candidates.value, now));
}
