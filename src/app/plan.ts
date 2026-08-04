import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import { fetchEpisodeCandidates } from '../playlist/fetch-candidates';
import { buildPlaylistPlan } from '../playlist/planner';
import { validatePlaylistPlan } from '../playlist/safety';
import type { PlaylistEntry, PlaylistPlan } from '../playlist/types';
import type { AppError } from '../shared/errors';
import { parsePlaylistId } from '../spotify/ids';
import type { SpotifyClient } from '../spotify/types';

export type BuildRemotePlaylistPlanOptions = {
  now?: Date;
  onProgress?: (message: string) => void;
  /** Include remote ownership/collaboration checks for user-visible previews. */
  includeSafetyChecks?: boolean;
};

export async function buildRemotePlaylistPlan(
  spotify: SpotifyClient,
  config: ConfigV1,
  options: BuildRemotePlaylistPlanOptions = {},
): Promise<ResultType<PlaylistPlan, AppError>> {
  const playlistId = parsePlaylistId(config.playlist.id);
  if (playlistId.isErr()) return Result.err<PlaylistPlan, AppError>(playlistId.error);
  const onProgress = options.onProgress;
  const now = options.now ?? new Date();
  const fetchCurrent = async () => {
    onProgress?.('Fetching current playlist items...');
    return await spotify.getAllPlaylistItems(playlistId.value);
  };
  const fetchCandidates = async () => {
    onProgress?.('Scanning episodes from configured shows...');
    return await fetchEpisodeCandidates(spotify, config, onProgress);
  };
  const [current, candidates] =
    onProgress === undefined
      ? await Promise.all([fetchCurrent(), fetchCandidates()])
      : [await fetchCurrent(), await fetchCandidates()];
  if (current.isErr()) return Result.err<PlaylistPlan, AppError>(current.error);
  if (candidates.isErr()) return Result.err<PlaylistPlan, AppError>(candidates.error);
  onProgress?.('Computing playlist plan...');
  const plan = buildPlaylistPlan(config, current.value, candidates.value.candidates, now);
  const validated = validatePlaylistPlan(plan, config.playlist);
  let safety = validated.isOk()
    ? { status: 'safe' as const }
    : {
        status: 'blocked' as const,
        reason: validated.error.reason,
        message: validated.error.message,
      };
  if (options.includeSafetyChecks && safety.status === 'safe') {
    const [user, playlist] = await Promise.all([
      spotify.getCurrentUser(),
      spotify.getPlaylist(playlistId.value),
    ]);
    if (user.isErr()) return Result.err(user.error);
    if (playlist.isErr()) return Result.err(playlist.error);
    if (playlist.value.ownerId !== user.value.id && !playlist.value.collaborative)
      safety = {
        status: 'blocked',
        reason: 'not-writable',
        message: 'Target playlist is not owned by the current user and is not collaborative.',
      };
  }
  const candidateByUri = new Map<string, (typeof candidates.value.candidates)[number]>(
    candidates.value.candidates.map((candidate) => [candidate.uri, candidate]),
  );
  const enrichEntry = (entry: PlaylistEntry): PlaylistEntry => {
    const candidate = candidateByUri.get(entry.uri);
    const nickname =
      entry.nickname ??
      candidate?.nickname ??
      (candidate === undefined ? undefined : config.shows[candidate.showIndex]?.nickname);
    const showName = entry.showName ?? candidate?.showName;
    if (nickname === undefined && showName === undefined) return entry;
    return {
      ...entry,
      ...(nickname === undefined ? {} : { nickname }),
      ...(showName === undefined ? {} : { showName }),
    };
  };
  return Result.ok({
    ...plan,
    safety,
    removed: plan.removed.map(enrichEntry),
    warnings: candidates.value.scanLimitedShowIndices.map((showIndex) => ({
      code: 'scan-limit',
      message: `${config.shows[showIndex]?.nickname ?? `Show ${showIndex + 1}`} has additional episodes beyond its scanLimit.`,
    })),
  });
}
