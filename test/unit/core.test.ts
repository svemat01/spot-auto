import { describe, expect, test } from 'bun:test';

import { createPkce } from '../../src/auth/pkce';
import { parseDuration } from '../../src/config/duration';
import type { ConfigV1 } from '../../src/config/schema';
import { buildPlaylistPlan, isNoop } from '../../src/playlist/planner';
import { classifyPlayback } from '../../src/playlist/playback-state';
import { validatePlaylistPlan } from '../../src/playlist/safety';
import type { EpisodeCandidate } from '../../src/playlist/types';
import { parsePlaylistId, parseShowId } from '../../src/spotify/ids';

const id = '0123456789abcdefghijkl';
const config: ConfigV1 = {
  version: 2,
  spotify: { clientId: 'client' },
  playlist: {
    id,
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
    exclusive: true,
    maxRemovalRatio: 0.8,
    updateDescription: true,
  },
  shows: [
    {
      key: 'show',
      source: id,
      scanLimit: 50,
      allocation: { min: 0, target: 2, max: 2, weight: 1 },
      tags: [],
      eligibility: { includePlayed: false, excludeTitle: [] },
    },
  ],
  notifications: { enabled: false, duplicateSuppression: '24h', authReminderInterval: '72h' },
  web: { enabled: false, idleTimeout: '15m' },
};
const episode = (
  uri: string,
  playback: EpisodeCandidate['playback'] = 'unknown',
): EpisodeCandidate => ({
  uri: uri as EpisodeCandidate['uri'],
  showId: id as EpisodeCandidate['showId'],
  showIndex: 0,
  title: uri,
  releaseDate: '2026-07-01',
  playback,
  available: true,
});

describe('identifier and duration parsing', () => {
  test('accepts raw IDs, URIs, and URLs', () => {
    expect(parseShowId(id).isOk()).toBe(true);
    expect(parseShowId(`spotify:show:${id}`).isOk()).toBe(true);
    expect(parsePlaylistId(`https://open.spotify.com/playlist/${id}?si=x`).isOk()).toBe(true);
    expect(parseShowId(`spotify:playlist:${id}`).isErr()).toBe(true);
  });
  test('uses unambiguous durations', () => {
    expect(parseDuration('30d').unwrap()).toBe(2_592_000_000);
    expect(parseDuration('1w').isErr()).toBe(true);
  });
});
describe('playlist planning', () => {
  test('keeps unknown playback and applies take after filtering', () => {
    const plan = buildPlaylistPlan(
      config,
      [],
      [
        episode('spotify:episode:one', 'completed'),
        episode('spotify:episode:two', 'unknown'),
        episode('spotify:episode:three', 'unplayed'),
      ],
      new Date('2026-07-30'),
    );
    expect(plan.desired.map((item) => item.uri)).toEqual([
      'spotify:episode:three' as EpisodeCandidate['uri'],
      'spotify:episode:two' as EpisodeCandidate['uri'],
    ]);
    expect(plan.excluded[0]?.reason).toBe('fully-played');
  });
  test('detects no-op and empty safety policy', () => {
    const plan = buildPlaylistPlan(
      config,
      [{ uri: 'spotify:episode:one' as EpisodeCandidate['uri'] }],
      [episode('spotify:episode:one')],
      new Date('2026-07-30'),
    );
    expect(isNoop(plan)).toBe(true);
    expect(validatePlaylistPlan({ ...plan, desired: [] }, config.playlist).isErr()).toBe(true);
  });
  test('refuses suspiciously large playlist removals', () => {
    const current = Array.from({ length: 10 }, (_, index) => ({
      uri: `spotify:episode:${index}` as EpisodeCandidate['uri'],
    }));
    const plan = buildPlaylistPlan(
      config,
      current,
      [episode('spotify:episode:kept')],
      new Date('2026-07-30'),
    );
    expect(validatePlaylistPlan(plan, config.playlist).isErr()).toBe(true);
  });
  test('allows full refresh on small playlists and same-size replacements', () => {
    const smallCurrent = Array.from({ length: 3 }, (_, index) => ({
      uri: `spotify:episode:old-${index}` as EpisodeCandidate['uri'],
    }));
    const smallPlan = buildPlaylistPlan(
      config,
      smallCurrent,
      [
        episode('spotify:episode:new-one'),
        episode('spotify:episode:new-two'),
        episode('spotify:episode:new-three'),
        episode('spotify:episode:new-four'),
      ],
      new Date('2026-07-30'),
    );
    expect(validatePlaylistPlan(smallPlan, config.playlist).isOk()).toBe(true);

    const largeCurrent = Array.from({ length: 10 }, (_, index) => ({
      uri: `spotify:episode:old-${index}` as EpisodeCandidate['uri'],
    }));
    const replacementPlan = buildPlaylistPlan(
      config,
      largeCurrent,
      Array.from({ length: 10 }, (_, index) => episode(`spotify:episode:new-${index}`)),
      new Date('2026-07-30'),
    );
    expect(validatePlaylistPlan(replacementPlan, config.playlist).isErr()).toBe(true);
  });
  test('refuses non-exclusive playlist replacement', () => {
    const plan = buildPlaylistPlan(
      config,
      [],
      [episode('spotify:episode:one')],
      new Date('2026-07-30'),
    );
    const result = validatePlaylistPlan(plan, { ...config.playlist, exclusive: false });
    expect(result.isErr() && result.error.reason).toBe('non-exclusive');
  });
  test('accounts for duplicate occurrences and refuses non-episode removals', () => {
    const duplicatePlan = buildPlaylistPlan(
      config,
      [
        { uri: 'spotify:episode:one' },
        { uri: 'spotify:episode:one' },
        { uri: 'spotify:episode:two' },
      ],
      [episode('spotify:episode:one'), episode('spotify:episode:two')],
      new Date('2026-07-30'),
    );
    expect(duplicatePlan.removed.map((item) => item.uri)).toEqual(['spotify:episode:one']);

    const trackPlan = buildPlaylistPlan(
      config,
      [{ uri: 'spotify:track:keep-me', kind: 'track' }],
      [episode('spotify:episode:one')],
      new Date('2026-07-30'),
    );
    expect(validatePlaylistPlan(trackPlan, config.playlist).isErr()).toBe(true);
  });
});
test('classifies playback state', () => {
  expect(classifyPlayback(undefined)).toBe('unknown');
  expect(classifyPlayback({ fully_played: true })).toBe('completed');
  expect(classifyPlayback({ fully_played: false, resume_position_ms: 1 })).toBe('in-progress');
  expect(classifyPlayback({ fully_played: false, resume_position_ms: 0 })).toBe('unplayed');
});

test('creates PKCE verifier, challenge, and state', async () => {
  const first = await createPkce();
  const second = await createPkce();
  expect(first.verifier).toMatch(/^[A-Za-z0-9_-]{43,}$/);
  expect(first.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(first.state).not.toBe(second.state);
});
