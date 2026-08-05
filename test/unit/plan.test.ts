import { expect, test } from 'bun:test';

import { Result } from 'better-result';

import { buildRemotePlaylistPlan } from '../../src/app/plan';
import type { ConfigV1 } from '../../src/config/schema';
import type { SpotifyClient } from '../../src/spotify/types';

const playlistId = '0123456789abcdefghijkl' as never;
const showId = 'abcdefghijklmnopqrstuv' as never;
const config: ConfigV1 = {
  version: 2,
  spotify: { clientId: 'client' },
  playlist: {
    id: playlistId,
    maxItems: 10,
    ordering: {
      tiers: [{ name: 'remainder', tagsAny: [] }],
      sequence: { mode: 'smooth-weighted-fair', direction: 'newest-first' },
      inProgress: 'always',
      maxConsecutiveSameShow: 1,
      minimizeMoves: false,
      preserveInProgressPosition: false,
    },
    allowEmpty: false,
    exclusive: true,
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

test('preview safety includes target playlist writability', async () => {
  const spotify: SpotifyClient = {
    getCurrentUser: async () => Result.ok({ id: 'current-user' }),
    getPlaylist: async () =>
      Result.ok({
        id: playlistId,
        ownerId: 'other-user',
        name: 'Playlist',
        public: false,
        collaborative: false,
      }),
    getAllPlaylistItems: async () => Result.ok([]),
    getShowEpisodes: async () =>
      Result.ok({
        items: [
          {
            id: 'episode',
            uri: 'spotify:episode:one' as never,
            name: 'Episode',
            releaseDate: '2026-07-30',
            isPlayable: true,
          },
        ],
        next: null,
      }),
    replacePlaylistItems: async () => Result.err(new Error('not used') as never),
    createPlaylist: async () => Result.err(new Error('not used') as never),
    updatePlaylistDetails: async () => Result.ok(undefined),
  };
  const plan = await buildRemotePlaylistPlan(spotify, config, { includeSafetyChecks: true });
  expect(plan.unwrap().safety).toMatchObject({ status: 'blocked', reason: 'not-writable' });
});
