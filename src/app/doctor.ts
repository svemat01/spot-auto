import { constants } from 'node:fs';
import { access, mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

import { requiredSpotifyScopes } from '../auth/authenticate';
import type { CredentialStore } from '../auth/credential-store';
import type { ConfigV1 } from '../config/schema';
import { isManagedPlaylistDescription } from '../playlist/description';
import { readCredentialValue } from '../shared/credential-value';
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
  configPath?: string;
  runtimeDir?: string;
}): Promise<ResultType<DoctorReport, AppError>> {
  const credentials =
    input.credentials.readWithSource === undefined
      ? (await input.credentials.read()).map((value) => ({
          credentials: value,
          source: 'unknown' as const,
          writable: false,
        }))
      : await input.credentials.readWithSource();
  if (credentials.isErr()) return Result.err(credentials.error);
  if (credentials.value.credentials === null) {
    return Result.err(
      new AuthRequiredError({
        message: 'Spotify authorization is required. Run spotauto auth.',
        reason: 'missing-credentials',
      }),
    );
  }
  const storedCredentials = credentials.value.credentials;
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
  checks.push({
    name: 'credential-source',
    status: credentials.value.source === 'unknown' ? 'warning' : 'ok',
    message:
      credentials.value.source === 'unknown'
        ? 'Spotify credential source is unknown to this credential store.'
        : `Spotify credentials are read from ${credentials.value.source} (${credentials.value.writable ? 'writable' : 'read-only'}).`,
  });
  const items = await input.spotify.getAllPlaylistItems(playlistId.value);
  if (items.isErr()) return Result.err(items.error);
  const unsupportedItems = items.value.filter(
    (item) => item.kind !== undefined && item.kind !== 'episode',
  );
  checks.push(
    unsupportedItems.length === 0
      ? {
          name: 'playlist-items',
          status: 'ok',
          message: 'Playlist contains only managed episode items.',
        }
      : {
          name: 'playlist-items',
          status: 'warning',
          message: `Playlist contains ${unsupportedItems.length} non-episode or unavailable item(s); sync will refuse to remove them unless safety.maxUnknownRemovals allows it.`,
        },
  );
  if (
    input.config.playlist.updateDescription &&
    !isManagedPlaylistDescription(playlist.value.description)
  )
    checks.push({
      name: 'managed-description',
      status: 'warning',
      message: 'Playlist does not carry the current Spotauto managed description.',
    });
  if (storedCredentials.clientId !== input.config.spotify.clientId)
    checks.push({
      name: 'credential-client-id',
      status: 'warning',
      message:
        'Stored Spotify credentials belong to a different client ID; reauthorize this instance.',
    });
  if (storedCredentials.refreshTokenExpiresAt !== undefined) {
    const expiresAt = new Date(storedCredentials.refreshTokenExpiresAt).getTime();
    const remainingDays = Math.floor((expiresAt - Date.now()) / 86_400_000);
    checks.push(
      !Number.isFinite(expiresAt) || remainingDays < 0
        ? {
            name: 'refresh-token-expiry',
            status: 'warning',
            message: 'Spotify refresh token has expired.',
          }
        : remainingDays <= 30
          ? {
              name: 'refresh-token-expiry',
              status: 'warning',
              message: `Spotify refresh token expires in ${remainingDays} days.`,
            }
          : {
              name: 'refresh-token-expiry',
              status: 'ok',
              message: `Spotify refresh token expires in ${remainingDays} days.`,
            },
    );
  }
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
  const stateInfo = await stat(input.stateDir);
  if ((stateInfo.mode & 0o077) !== 0)
    checks.push({
      name: 'state-directory-mode',
      status: 'warning',
      message: 'State directory is accessible to group or other users; restrict it to mode 0700.',
    });
  if (process.getuid !== undefined && stateInfo.uid !== process.getuid())
    checks.push({
      name: 'state-directory-owner',
      status: 'warning',
      message: 'State directory is not owned by the current process user.',
    });
  if (input.configPath !== undefined && input.runtimeDir !== undefined) {
    const directories = [dirname(input.configPath), input.stateDir, input.runtimeDir];
    if (new Set(directories).size !== directories.length)
      checks.push({
        name: 'directory-separation',
        status: 'warning',
        message: 'Configuration, state, and runtime directories should be distinct.',
      });
    else {
      const runtime = await Result.tryPromise({
        try: async () => {
          await access(dirname(input.configPath!), constants.W_OK);
          await mkdir(input.runtimeDir!, { recursive: true, mode: 0o700 });
          await access(input.runtimeDir!, constants.W_OK);
        },
        catch: () =>
          new ConfigValidationError({
            issues: [input.runtimeDir!],
            message: 'Configuration or runtime directory is not writable.',
          }),
      });
      if (runtime.isErr()) return Result.err(runtime.error);
      checks.push({
        name: 'directory-separation',
        status: 'ok',
        message: 'Configuration, state, and runtime directories are distinct and writable.',
      });
    }
  }
  if (input.config.notifications.enabled) {
    const credential = input.config.notifications.webhookCredential;
    if (credential === undefined)
      checks.push({
        name: 'notifications',
        status: 'warning',
        message: 'Notifications are enabled but webhookCredential is not configured.',
      });
    else {
      const webhook = await readCredentialValue(credential);
      checks.push(
        webhook.isErr() || webhook.value === null
          ? {
              name: 'notifications',
              status: 'warning',
              message: `Notification credential “${credential}” is unavailable.`,
            }
          : {
              name: 'notifications',
              status: 'ok',
              message: 'Notification credential is available.',
            },
      );
    }
  }
  if (input.config.web.enabled) {
    const externalUrl = input.config.web.externalUrl;
    if (externalUrl === undefined)
      checks.push({
        name: 'web',
        status: 'warning',
        message: 'Web management is enabled without an external URL; hosted OAuth is unavailable.',
      });
    else if (!externalUrl.startsWith('https://'))
      checks.push({
        name: 'web',
        status: 'warning',
        message: 'Hosted management requires an HTTPS external URL.',
      });
    else if (input.config.web.managementTokenCredential === undefined)
      checks.push({
        name: 'web',
        status: 'warning',
        message: 'Hosted management requires managementTokenCredential before it can be served.',
      });
    else {
      const managementToken = await readCredentialValue(input.config.web.managementTokenCredential);
      checks.push(
        managementToken.isErr() || managementToken.value === null
          ? {
              name: 'web',
              status: 'warning',
              message: 'Management-token credential is unavailable.',
            }
          : {
              name: 'web',
              status: 'ok',
              message: 'Hosted management URL and credential are available.',
            },
      );
    }
  }
  return Result.ok({
    version: 1,
    status: checks.some((check) => check.status === 'warning') ? 'warning' : 'healthy',
    spotifyUserId: user.value.id,
    checks,
  });
}
