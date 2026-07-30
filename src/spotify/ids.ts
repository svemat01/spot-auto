import { Result, type Result as ResultType } from 'better-result';

import { ConfigValidationError } from '../shared/errors';

type Brand<T, Name extends string> = T & { readonly __brand: Name };
export type SpotifyShowId = Brand<string, 'SpotifyShowId'>;
export type SpotifyPlaylistId = Brand<string, 'SpotifyPlaylistId'>;
export type SpotifyEpisodeUri = Brand<string, 'SpotifyEpisodeUri'>;

const idPattern = /^[A-Za-z0-9]{22}$/;

function parseId(
  input: string,
  type: 'show' | 'playlist',
): ResultType<string, ConfigValidationError> {
  const trimmed = input.trim();
  if (idPattern.test(trimmed)) return Result.ok(trimmed);
  const uri = new RegExp(`^spotify:${type}:([A-Za-z0-9]{22})$`).exec(trimmed);
  if (uri?.[1] !== undefined) return Result.ok(uri[1]);
  try {
    const url = new URL(trimmed);
    const parts = url.pathname.split('/').filter(Boolean);
    if (
      url.hostname === 'open.spotify.com' &&
      parts[0] === type &&
      parts[1] !== undefined &&
      idPattern.test(parts[1])
    ) {
      return Result.ok(parts[1]);
    }
  } catch {
    /* validation below */
  }
  return Result.err(
    new ConfigValidationError({
      issues: [input],
      message: `Expected a Spotify ${type} ID, URI, or open.spotify.com URL`,
    }),
  );
}

export function parseShowId(input: string): ResultType<SpotifyShowId, ConfigValidationError> {
  return parseId(input, 'show').map((id) => id as SpotifyShowId);
}
export function parsePlaylistId(
  input: string,
): ResultType<SpotifyPlaylistId, ConfigValidationError> {
  return parseId(input, 'playlist').map((id) => id as SpotifyPlaylistId);
}
export function episodeUri(id: string): SpotifyEpisodeUri {
  return `spotify:episode:${id}` as SpotifyEpisodeUri;
}
