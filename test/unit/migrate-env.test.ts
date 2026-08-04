import { expect, test } from 'bun:test';

import { migrateEnvironment } from '../../src/app/migrate-env';
import { migrateConfig } from '../../src/config/migrate';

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

test('rejects insecure non-loopback management URLs', () => {
  const result = migrateConfig({
    version: 1,
    spotify: { clientId: 'client' },
    playlist: { id: 'playlist', strategy: 'round-robin', maxItems: 10 },
    shows: [{ source: 'show', take: 1 }],
    web: { enabled: true, externalUrl: 'http://spotauto.example.test' },
  });
  expect(result.isErr() && result.error._tag).toBe('ConfigValidationError');
});
