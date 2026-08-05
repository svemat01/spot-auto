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
    version: 2,
    spotify: { clientId: 'client' },
    playlist: {
      id: 'playlist',
      maxItems: 10,
      ordering: {},
      allowEmpty: false,
      exclusive: true,
      maxRemovalRatio: 0.8,
      updateDescription: true,
    },
    shows: [{ key: 'show', source: 'show', scanLimit: 1, allocation: {}, eligibility: {} }],
    web: { enabled: true, externalUrl: 'http://spotauto.example.test' },
  });
  expect(result.isErr() && result.error._tag).toBe('ConfigValidationError');
});

test('keeps cross-field allocation validation outside the JSON-schema-compatible shape', () => {
  const result = migrateConfig({
    version: 2,
    spotify: { clientId: 'client' },
    playlist: {
      id: 'playlist',
      maxItems: 10,
      ordering: {},
      allowEmpty: false,
      exclusive: true,
      maxRemovalRatio: 0.8,
      updateDescription: true,
    },
    shows: [
      {
        key: 'show',
        source: 'show',
        scanLimit: 1,
        allocation: { min: 3, target: 2, max: 4 },
        eligibility: {},
      },
    ],
  });
  expect(result.isErr() && result.error.message).toBe(
    'Configuration has an invalid allocation range',
  );
});
