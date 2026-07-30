import { expect, test } from 'bun:test';

import { migrateEnvironment } from '../../src/app/migrate-env';

test('migrates legacy shows without retaining the old client secret', () => {
  const result = migrateEnvironment({
    SPOTIFY_ID: 'client',
    SPOTIFY_PLAYLIST_ID: 'playlist',
    SPOTIFY_SHOWS: 'show-one:5,show-two:2',
  });
  expect(result.unwrap()).toContain('clientId: client');
  expect(result.unwrap()).toContain('source: show-two');
  expect(result.unwrap()).not.toContain('SPOTIFY_SECRET');
});

test('rejects malformed legacy show configuration', () => {
  expect(
    migrateEnvironment({
      SPOTIFY_ID: 'client',
      SPOTIFY_PLAYLIST_ID: 'playlist',
      SPOTIFY_SHOWS: 'show',
    }).isErr(),
  ).toBe(true);
});
