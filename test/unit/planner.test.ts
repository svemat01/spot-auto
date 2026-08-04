import { describe, expect, test } from 'bun:test';

import type { ConfigV1 } from '../../src/config/schema';
import { fetchEpisodeCandidates } from '../../src/playlist/fetch-candidates';
import { buildPlaylistPlan } from '../../src/playlist/planner';
import type { EpisodeCandidate } from '../../src/playlist/types';
import type { SpotifyClient } from '../../src/spotify/types';

const spotifyId = '0123456789abcdefghijkl';
const uri = (name: string): EpisodeCandidate['uri'] =>
  `spotify:episode:${name}` as EpisodeCandidate['uri'];
const showId = spotifyId as EpisodeCandidate['showId'];

function config(strategy: ConfigV1['playlist']['strategy'], inProgressFirst = false): ConfigV1 {
  return {
    version: 1,
    spotify: { clientId: 'client' },
    playlist: {
      id: spotifyId,
      strategy,
      maxItems: 50,
      skipFullyPlayed: true,
      inProgressFirst,
      allowEmpty: false,
      exclusive: true,
      maxRemovalRatio: 0.8,
      updateDescription: true,
    },
    shows: [
      {
        source: spotifyId,
        take: 5,
        scanLimit: 2,
        priority: 'low',
        excludeTitle: [],
        includePlayed: false,
      },
      {
        source: spotifyId,
        take: 5,
        scanLimit: 2,
        priority: 'high',
        excludeTitle: [],
        includePlayed: false,
      },
    ],
    notifications: { enabled: false, duplicateSuppression: '24h', authReminderInterval: '72h' },
    web: { enabled: false, idleTimeout: '15m' },
  };
}
function episode(
  name: string,
  showIndex: number,
  date: string,
  playback: EpisodeCandidate['playback'] = 'unplayed',
  priority: EpisodeCandidate['priority'] = showIndex === 0 ? 'low' : 'high',
): EpisodeCandidate {
  return {
    uri: uri(name),
    showId,
    showIndex,
    title: name,
    releaseDate: date,
    playback,
    available: true,
    priority,
  };
}

describe('planning strategies', () => {
  const candidates = [
    episode('a-old', 0, '2026-01-01'),
    episode('a-new', 0, '2026-01-03'),
    episode('b-old', 1, '2026-01-02'),
    episode('b-new', 1, '2026-01-04', 'in-progress'),
  ];
  test('orders grouped, chronological, oldest-first, and in-progress-first deterministically', () => {
    const names = (strategy: ConfigV1['playlist']['strategy']) =>
      buildPlaylistPlan(config(strategy), [], candidates, new Date()).desired.map(
        (value) => value.title,
      );
    expect(names('grouped')).toEqual(['a-new', 'a-old', 'b-new', 'b-old']);
    expect(names('chronological')).toEqual(['b-new', 'a-new', 'b-old', 'a-old']);
    expect(names('oldest-first')).toEqual(['a-old', 'b-old', 'a-new', 'b-new']);
    expect(names('in-progress-first')).toEqual(['b-new', 'a-new', 'b-old', 'a-old']);
  });
  test('uses weighted round-robin without starving a low-priority show', () => {
    const ordered = buildPlaylistPlan(
      config('round-robin'),
      [],
      candidates,
      new Date(),
    ).desired.map((value) => value.title);
    expect(ordered).toEqual(['a-new', 'b-new', 'b-old', 'a-old']);
  });
  test('interleaves normal-priority shows instead of grouping them', () => {
    const normalConfig = config('round-robin');
    normalConfig.shows = [
      {
        source: spotifyId,
        take: 2,
        scanLimit: 2,
        priority: 'normal',
        excludeTitle: [],
        includePlayed: false,
      },
      {
        source: spotifyId,
        take: 2,
        scanLimit: 2,
        priority: 'normal',
        excludeTitle: [],
        includePlayed: false,
      },
    ];
    const ordered = buildPlaylistPlan(
      normalConfig,
      [],
      [
        episode('a-new', 0, '2026-01-03', 'unplayed', 'normal'),
        episode('a-old', 0, '2026-01-01', 'unplayed', 'normal'),
        episode('b-new', 1, '2026-01-04', 'unplayed', 'normal'),
        episode('b-old', 1, '2026-01-02', 'unplayed', 'normal'),
      ],
      new Date(),
    ).desired.map((value) => value.title);
    expect(ordered).toEqual(['a-new', 'b-new', 'a-old', 'b-old']);
  });
  test('keeps round-robin interleaving when inProgressFirst is enabled', () => {
    const inProgressConfig = config('round-robin', true);
    inProgressConfig.shows = [
      {
        source: spotifyId,
        take: 2,
        scanLimit: 2,
        priority: 'normal',
        excludeTitle: [],
        includePlayed: false,
      },
      {
        source: spotifyId,
        take: 2,
        scanLimit: 2,
        priority: 'normal',
        excludeTitle: [],
        includePlayed: false,
      },
    ];
    const ordered = buildPlaylistPlan(
      inProgressConfig,
      [],
      [
        episode('a-new', 0, '2026-01-03', 'in-progress', 'normal'),
        episode('a-old', 0, '2026-01-01', 'unplayed', 'normal'),
        episode('b-new', 1, '2026-01-04', 'unplayed', 'normal'),
        episode('b-old', 1, '2026-01-02', 'unplayed', 'normal'),
      ],
      new Date(),
    ).desired.map((value) => value.title);
    expect(ordered).toEqual(['a-new', 'b-new', 'a-old', 'b-old']);
  });
  test('stably prioritizes resumed episodes when configured', () => {
    const ordered = buildPlaylistPlan(
      config('oldest-first', true),
      [],
      candidates,
      new Date(),
    ).desired.map((value) => value.title);
    expect(ordered).toEqual(['b-new', 'a-old', 'b-old', 'a-new']);
  });
});

test('reports a show that has episodes beyond its scan limit', async () => {
  const client = {
    getShowEpisodes: async () => ({
      isErr: () => false,
      isOk: () => true,
      value: {
        items: [
          {
            id: 'episode',
            uri: uri('one'),
            name: 'One',
            releaseDate: '2026-01-01',
            isPlayable: true,
          },
        ],
        next: 'https://next',
      },
    }),
  } as unknown as SpotifyClient;
  const result = await fetchEpisodeCandidates(client, config('round-robin'));
  expect(result.unwrap().scanLimitedShowIndices).toEqual([0, 1]);
});
