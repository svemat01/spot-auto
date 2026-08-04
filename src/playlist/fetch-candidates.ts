import { Result, type Result as ResultType } from 'better-result';

import type { ConfigV1 } from '../config/schema';
import type { AppError } from '../shared/errors';
import { parseShowId } from '../spotify/ids';
import type { SpotifyClient } from '../spotify/types';
import { classifyPlayback } from './playback-state';
import type { EpisodeCandidate } from './types';

export type EpisodeFetchResult = {
  candidates: readonly EpisodeCandidate[];
  scanLimitedShowIndices: readonly number[];
};

export async function fetchEpisodeCandidates(
  spotify: SpotifyClient,
  config: ConfigV1,
  onProgress?: (message: string) => void,
): Promise<ResultType<EpisodeFetchResult, AppError>> {
  const candidates: EpisodeCandidate[] = [];
  const scanLimitedShowIndices: number[] = [];
  for (const [showIndex, show] of config.shows.entries()) {
    onProgress?.(
      `Scanning ${show.nickname ?? `show ${showIndex + 1}`} (${showIndex + 1}/${config.shows.length})...`,
    );
    const id = parseShowId(show.source);
    if (id.isErr()) return Result.err<EpisodeFetchResult, AppError>(id.error);
    let offset = 0;
    while (offset < show.scanLimit) {
      const page = await spotify.getShowEpisodes(id.value, {
        limit: Math.min(50, show.scanLimit - offset),
        offset,
        ...(config.spotify.market === undefined ? {} : { market: config.spotify.market }),
      });
      if (page.isErr()) return Result.err<EpisodeFetchResult, AppError>(page.error);
      candidates.push(
        ...page.value.items.map((episode) => ({
          uri: episode.uri,
          showId: id.value,
          showIndex,
          title: episode.name,
          ...(show.nickname === undefined ? {} : { nickname: show.nickname }),
          ...(episode.showName === undefined ? {} : { showName: episode.showName }),
          releaseDate: episode.releaseDate,
          playback: classifyPlayback(
            episode.resumePoint === undefined
              ? undefined
              : {
                  ...(episode.resumePoint.fullyPlayed === undefined
                    ? {}
                    : { fully_played: episode.resumePoint.fullyPlayed }),
                  ...(episode.resumePoint.resumePositionMs === undefined
                    ? {}
                    : { resume_position_ms: episode.resumePoint.resumePositionMs }),
                },
          ),
          available: episode.isPlayable,
          priority: show.priority,
        })),
      );
      offset += page.value.items.length;
      if (page.value.next === null || page.value.items.length === 0) break;
      if (offset >= show.scanLimit) {
        scanLimitedShowIndices.push(showIndex);
        break;
      }
    }
  }
  return Result.ok({ candidates, scanLimitedShowIndices });
}
