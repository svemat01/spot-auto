import { constants } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';

import { Result, type Result as ResultType } from 'better-result';

import { requiredSpotifyScopes } from '../auth/authenticate';
import type { CredentialStore } from '../auth/credential-store';
import type { ConfigV1 } from '../config/schema';
import type { AppError } from '../shared/errors';
import { AuthRequiredError, ConfigValidationError } from '../shared/errors';
import { parsePlaylistId, parseShowId } from '../spotify/ids';
import type { SpotifyClient } from '../spotify/types';

export type DoctorCheck = {
  name: string;
  status: 'ok' | 'warning';
  message: string;
};
export type DoctorReport = {
  version: 1;
  status: 'healthy' | 'warning';
  spotifyUserId: string;
  checks: readonly DoctorCheck[];
};

export async function runDoctor(input: {
  config: ConfigV1;
  credentials: CredentialStore;
  spotify: SpotifyClient;
  stateDir: string;
}): Promise<ResultType<DoctorReport, AppError>> {
  const credentials = await input.credentials.read();
  if (credentials.isErr()) return Result.err(credentials.error);
  if (credentials.value === null) {
    return Result.err(
      new AuthRequiredError({
        message: 'Spotify authorization is required. Run spotauto auth.',
        reason: 'missing-credentials',
      }),
    );
  }
  const storedCredentials = credentials.value;
  const missingScopes = requiredSpotifyScopes.filter(
    (scope) => !storedCredentials.grantedScopes.includes(scope),
  );
  if (missingScopes.length > 0) {
    return Result.err(
      new AuthRequiredError({
        message: `Spotify authorization is missing required scopes: ${missingScopes.join(', ')}. Run spotauto auth.`,
        reason: 'missing-scopes',
      }),
    );
  }
  const user = await input.spotify.getCurrentUser();
  if (user.isErr()) return Result.err(user.error);
  const playlistId = parsePlaylistId(input.config.playlist.id);
  if (playlistId.isErr()) return Result.err(playlistId.error);
  const playlist = await input.spotify.getPlaylist(playlistId.value);
  if (playlist.isErr()) return Result.err(playlist.error);
  if (playlist.value.ownerId !== user.value.id && !playlist.value.collaborative) {
    return Result.err(
      new ConfigValidationError({
        issues: ['playlist.id'],
        message: 'Target playlist is not owned by the authenticated user and is not collaborative.',
      }),
    );
  }
  const checks: DoctorCheck[] = [
    {
      name: 'credentials',
      status: 'ok',
      message: 'Spotify credentials and required scopes are available.',
    },
    {
      name: 'spotify-user',
      status: 'ok',
      message: `Authenticated as ${user.value.displayName ?? user.value.id}.`,
    },
    {
      name: 'playlist',
      status: 'ok',
      message: `Playlist ${playlist.value.name} is accessible and writable.`,
    },
  ];
  for (const show of input.config.shows) {
    const showId = parseShowId(show.source);
    if (showId.isErr()) return Result.err(showId.error);
    const episodes = await input.spotify.getShowEpisodes(showId.value, {
      limit: 1,
      offset: 0,
      ...(input.config.spotify.market === undefined ? {} : { market: input.config.spotify.market }),
    });
    if (episodes.isErr()) return Result.err(episodes.error);
    const playbackAvailable = episodes.value.items.some(
      (episode) => episode.resumePoint !== undefined,
    );
    checks.push({ name: `show:${showId.value}`, status: 'ok', message: 'Show is accessible.' });
    if (!playbackAvailable)
      checks.push({
        name: `playback:${showId.value}`,
        status: 'warning',
        message:
          'Spotify did not return playback position; episodes will remain eligible as unknown.',
      });
  }
  const state = await Result.tryPromise({
    try: async () => {
      await mkdir(input.stateDir, { recursive: true, mode: 0o700 });
      await access(input.stateDir, constants.W_OK);
    },
    catch: () =>
      new ConfigValidationError({
        issues: [input.stateDir],
        message: 'State directory is not writable.',
      }),
  });
  if (state.isErr()) return Result.err(state.error);
  checks.push({ name: 'state-directory', status: 'ok', message: 'State directory is writable.' });
  if (
    input.config.notifications.enabled &&
    input.config.notifications.webhookCredential === undefined
  )
    checks.push({
      name: 'notifications',
      status: 'warning',
      message: 'Notifications are enabled but webhookCredential is not configured.',
    });
  if (input.config.web.enabled && input.config.web.externalUrl === undefined)
    checks.push({
      name: 'web',
      status: 'warning',
      message: 'Web management is enabled without an external URL; hosted OAuth is unavailable.',
    });
  return Result.ok({
    version: 1,
    status: checks.some((check) => check.status === 'warning') ? 'warning' : 'healthy',
    spotifyUserId: user.value.id,
    checks,
  });
}
