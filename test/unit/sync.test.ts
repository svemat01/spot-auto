import { expect, test } from 'bun:test';

import { Result } from 'better-result';

import { synchronize } from '../../src/app/sync';
import type { ConfigV1 } from '../../src/config/schema';
import { SpotifyNetworkError } from '../../src/shared/errors';
import type { SpotifyClient } from '../../src/spotify/types';

const playlistId = '0123456789abcdefghijkl' as never;
const episodeUri = 'spotify:episode:episode-one' as never;
const showId = 'abcdefghijklmnopqrstuv' as never;

const config: ConfigV1 = {
  version: 2,
  spotify: { clientId: 'client' },
  playlist: {
    id: playlistId,
    maxItems: 50,
    ordering: {
      tiers: [{ name: 'remainder', tagsAny: [] }],
      sequence: { mode: 'smooth-weighted-fair', direction: 'newest-first' },
      inProgress: 'always',
      maxConsecutiveSameShow: 1,
      minimizeMoves: false,
      preserveInProgressPosition: false,
    },
    allowEmpty: false,
    exclusive: false,
    maxRemovalRatio: 0.8,
    updateDescription: true,
  },
  shows: [
    {
      key: 'show',
      source: showId,
      scanLimit: 1,
      allocation: { min: 0, target: 1, max: 1, weight: 1 },
      tags: [],
      eligibility: { includePlayed: false, excludeTitle: [] },
    },
  ],
  notifications: { enabled: false, duplicateSuppression: '24h', authReminderInterval: '72h' },
  web: { enabled: false, idleTimeout: '15m' },
};

test('an already-correct playlist is unchanged without mutation-only safety checks', async () => {
  let currentUserCalls = 0;
  let playlistCalls = 0;
  let replacementCalls = 0;
  let detailsCalls = 0;
  const spotify: SpotifyClient = {
    getCurrentUser: async () => {
      currentUserCalls += 1;
      return Result.ok({ id: 'user' });
    },
    getShowEpisodes: async () =>
      Result.ok({
        items: [
          {
            id: 'episode-one',
            uri: episodeUri,
            name: 'Episode one',
            releaseDate: '2026-07-30',
            isPlayable: true,
          },
        ],
        next: null,
      }),
    getPlaylist: async () => {
      playlistCalls += 1;
      return Result.ok({
        id: playlistId,
        ownerId: 'user',
        name: 'Playlist',
        public: false,
        collaborative: false,
      });
    },
    getAllPlaylistItems: async () => Result.ok([{ uri: episodeUri }]),
    replacePlaylistItems: async () => {
      replacementCalls += 1;
      return Result.ok({ snapshotId: 'snapshot' });
    },
    createPlaylist: async () => Result.err(new Error('not used') as never),
    updatePlaylistDetails: async () => {
      detailsCalls += 1;
      return Result.ok(undefined);
    },
  };

  const result = await synchronize(spotify, {
    ...config,
    playlist: { ...config.playlist, updateDescription: false },
  });

  expect(result.unwrap()).toMatchObject({ status: 'unchanged', previousCount: 1, currentCount: 1 });
  expect(currentUserCalls).toBe(0);
  expect(playlistCalls).toBe(0);
  expect(replacementCalls).toBe(0);
  expect(detailsCalls).toBe(0);
});

test('repairs an older Spotauto description without replacing matching playlist contents', async () => {
  let replacementCalls = 0;
  let description: string | undefined;
  const spotify: SpotifyClient = {
    getCurrentUser: async () => Result.ok({ id: 'user' }),
    getShowEpisodes: async () =>
      Result.ok({
        items: [
          {
            id: 'episode-one',
            uri: episodeUri,
            name: 'Episode one',
            releaseDate: '2026-07-30',
            isPlayable: true,
          },
        ],
        next: null,
      }),
    getPlaylist: async () =>
      Result.ok({
        id: playlistId,
        ownerId: 'user',
        name: 'Playlist',
        description: 'Your Spotauto queue',
        public: false,
        collaborative: false,
      }),
    getAllPlaylistItems: async () => Result.ok([{ uri: episodeUri }]),
    replacePlaylistItems: async () => {
      replacementCalls += 1;
      return Result.ok({ snapshotId: 'snapshot' });
    },
    createPlaylist: async () => Result.err(new Error('not used') as never),
    updatePlaylistDetails: async (_playlistId, input) => {
      description = input.description;
      return Result.ok(undefined);
    },
  };

  const result = await synchronize(spotify, config, {
    now: new Date('2026-08-05T12:00:00.000Z'),
  });

  expect(result.unwrap()).toMatchObject({ status: 'updated', previousCount: 1, currentCount: 1 });
  expect(replacementCalls).toBe(0);
  expect(description).toBe(
    'Spotauto queue: 1 episode from 1 show. Last playlist sync: 2026-08-05. Managed automatically; edit your config, not this playlist.',
  );
});

test('dry-run validates a changed exclusive playlist without replacing it', async () => {
  let replacementCalls = 0;
  let detailsCalls = 0;
  const spotify: SpotifyClient = {
    getCurrentUser: async () => Result.ok({ id: 'user' }),
    getShowEpisodes: async () =>
      Result.ok({
        items: [
          {
            id: 'episode-one',
            uri: episodeUri,
            name: 'Episode one',
            releaseDate: '2026-07-30',
            isPlayable: true,
          },
        ],
        next: null,
      }),
    getPlaylist: async () =>
      Result.ok({
        id: playlistId,
        ownerId: 'user',
        name: 'Playlist',
        public: false,
        collaborative: false,
      }),
    getAllPlaylistItems: async () => Result.ok([]),
    replacePlaylistItems: async () => {
      replacementCalls += 1;
      return Result.ok({ snapshotId: 'snapshot' });
    },
    createPlaylist: async () => Result.err(new Error('not used') as never),
    updatePlaylistDetails: async () => {
      detailsCalls += 1;
      return Result.ok(undefined);
    },
  };

  const result = await synchronize(
    spotify,
    { ...config, playlist: { ...config.playlist, exclusive: true } },
    { dryRun: true },
  );

  expect(result.unwrap()).toMatchObject({ status: 'would-update', added: 1, removed: 0 });
  expect(replacementCalls).toBe(0);
  expect(detailsCalls).toBe(0);
});

test('changed exclusive playlists are replaced once after ownership validation', async () => {
  let replacementCalls = 0;
  let description: string | undefined;
  const spotify: SpotifyClient = {
    getCurrentUser: async () => Result.ok({ id: 'user' }),
    getShowEpisodes: async () =>
      Result.ok({
        items: [
          {
            id: 'episode-one',
            uri: episodeUri,
            name: 'Episode one',
            releaseDate: '2026-07-30',
            isPlayable: true,
          },
        ],
        next: null,
      }),
    getPlaylist: async () =>
      Result.ok({
        id: playlistId,
        ownerId: 'user',
        name: 'Playlist',
        public: false,
        collaborative: false,
      }),
    getAllPlaylistItems: async () => Result.ok([]),
    replacePlaylistItems: async () => {
      replacementCalls += 1;
      return Result.ok({ snapshotId: 'snapshot' });
    },
    createPlaylist: async () => Result.err(new Error('not used') as never),
    updatePlaylistDetails: async (_playlistId, input) => {
      description = input.description;
      return Result.ok(undefined);
    },
  };

  const result = await synchronize(
    spotify,
    {
      ...config,
      playlist: { ...config.playlist, exclusive: true },
    },
    { now: new Date('2026-08-05T12:00:00.000Z') },
  );

  expect(result.unwrap()).toMatchObject({ status: 'updated', snapshotId: 'snapshot', added: 1 });
  expect(replacementCalls).toBe(1);
  expect(description).toBe(
    'Spotauto queue: 1 episode from 1 show. Last playlist sync: 2026-08-05. Managed automatically; edit your config, not this playlist.',
  );
});

test('reconciles an ambiguous replacement error without retrying the mutation', async () => {
  let itemReads = 0;
  let replacementCalls = 0;
  const spotify: SpotifyClient = {
    getCurrentUser: async () => Result.ok({ id: 'user' }),
    getShowEpisodes: async () =>
      Result.ok({
        items: [
          {
            id: 'episode-one',
            uri: episodeUri,
            name: 'Episode one',
            releaseDate: '2026-07-30',
            isPlayable: true,
          },
        ],
        next: null,
      }),
    getPlaylist: async () =>
      Result.ok({
        id: playlistId,
        ownerId: 'user',
        name: 'Playlist',
        public: false,
        collaborative: false,
      }),
    getAllPlaylistItems: async () => {
      itemReads += 1;
      return Result.ok(itemReads < 3 ? [] : [{ uri: episodeUri }]);
    },
    replacePlaylistItems: async () => {
      replacementCalls += 1;
      return Result.err(
        new SpotifyNetworkError({ message: 'timed out', method: 'PUT', path: '/playlists/items' }),
      );
    },
    createPlaylist: async () => Result.err(new Error('not used') as never),
    updatePlaylistDetails: async () => Result.ok(undefined),
  };

  const result = await synchronize(spotify, {
    ...config,
    playlist: { ...config.playlist, exclusive: true },
  });

  const applied = result.unwrap();
  expect(applied.status).toBe('updated');
  expect(applied.snapshotId).toBeUndefined();
  expect(applied.warnings.map((warning) => warning.code)).toContain('mutation-reconciled');
  expect(replacementCalls).toBe(1);
});
