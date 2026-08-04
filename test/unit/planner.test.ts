import { describe, expect, test } from 'bun:test';

import type { Config } from '../../src/config/schema';
import { fetchEpisodeCandidates } from '../../src/playlist/fetch-candidates';
import { buildPlaylistPlan } from '../../src/playlist/planner';
import type { EpisodeCandidate } from '../../src/playlist/types';
import type { SpotifyClient } from '../../src/spotify/types';

const spotifyId = '0123456789abcdefghijkl';
const uri = (name: string): EpisodeCandidate['uri'] =>
  `spotify:episode:${name}` as EpisodeCandidate['uri'];
const showId = spotifyId as EpisodeCandidate['showId'];

function config(overrides: Partial<Config['playlist']['ordering']> = {}): Config {
  return {
    version: 2,
    spotify: { clientId: 'client' },
    playlist: {
      id: spotifyId,
      maxItems: 50,
      allowEmpty: false,
      exclusive: true,
      maxRemovalRatio: 0.8,
      updateDescription: true,
      ordering: {
        tiers: [
          { name: 'resume', playback: 'in-progress', tagsAny: [] },
          { name: 'fresh', playback: 'unplayed', tagsAny: [] },
          { name: 'remainder', tagsAny: [] },
        ],
        minimizeMoves: false,
        preserveInProgressPosition: false,
        ...overrides,
      },
    },
    shows: [
      {
        key: 'a',
        source: spotifyId,
        scanLimit: 2,
        allocation: { min: 0, target: 2, max: 2, weight: 1 },
        tags: [],
        eligibility: { includePlayed: false, excludeTitle: [] },
      },
      {
        key: 'b',
        source: spotifyId,
        scanLimit: 2,
        allocation: { min: 0, target: 2, max: 2, weight: 2 },
        tags: [],
        eligibility: { includePlayed: false, excludeTitle: [] },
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
): EpisodeCandidate {
  return {
    uri: uri(name),
    showId,
    showIndex,
    title: name,
    releaseDate: date,
    playback,
    available: true,
  };
}

describe('declarative ordering', () => {
  const candidates = [
    episode('a-old', 0, '2026-01-01'),
    episode('a-new', 0, '2026-01-03'),
    episode('b-old', 1, '2026-01-02'),
    episode('b-new', 1, '2026-01-04', 'in-progress'),
  ];
  test('uses tiers then smooth weighted fairness with decision traces', () => {
    const desired = buildPlaylistPlan(config(), [], candidates, new Date()).desired;
    expect(desired.map((value) => value.title)).toEqual(['b-new', 'b-old', 'a-new', 'a-old']);
    expect(desired[0]?.trace).toMatchObject({ tier: 'resume', sourceRank: 1, finalIndex: 0 });
    expect(desired[1]?.trace?.reasons).toContain('selected by smooth weighted fairness');
  });
  test('enforces a maximum run when another show is available', () => {
    const desired = buildPlaylistPlan(
      config({ maxConsecutiveSameShow: 1 }),
      [],
      candidates,
      new Date(),
    ).desired;
    expect(desired.map((value) => value.showIndex)).toEqual([1, 0, 1, 0]);
  });
  test('limits a show via allocation.max and records the exclusion', () => {
    const policy = config();
    policy.shows[0]!.allocation.max = 1;
    const plan = buildPlaylistPlan(policy, [], candidates, new Date());
    expect(plan.excluded.find((value) => value.title === 'a-old')?.reason).toBe(
      'outside-retention',
    );
  });
  test('preserves retained relative order when stability is enabled', () => {
    const plan = buildPlaylistPlan(
      config({ minimizeMoves: true }),
      [{ uri: uri('a-new') }, { uri: uri('b-new') }],
      candidates,
      new Date(),
    );
    expect(
      plan.desired
        .filter((value) => value.uri === uri('a-new') || value.uri === uri('b-new'))
        .map((value) => value.title),
    ).toEqual(['b-new', 'a-new']);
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
  expect((await fetchEpisodeCandidates(client, config())).unwrap().scanLimitedShowIndices).toEqual([
    0, 1,
  ]);
});
