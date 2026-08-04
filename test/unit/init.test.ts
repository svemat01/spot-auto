import { expect, test } from 'bun:test';

import { Result } from 'better-result';

import { renderInitialConfig, resolveInitialPlaylist } from '../../src/app/init';
import type { CreatePlaylistInput, SpotifyClient } from '../../src/spotify/types';

test('renders show nicknames in generated configuration', () => {
  const config = renderInitialConfig({
    clientId: 'client',
    playlistId: 'playlist',
    shows: [{ source: 'show', take: 5, scanLimit: 50, nickname: 'Tech Talk' }],
    strategy: 'round-robin',
    skipFullyPlayed: true,
  }).unwrap();
  expect(config).toContain('nickname: "Tech Talk"');
});

test('renders a safe default initial configuration', () => {
  const config = renderInitialConfig({
    clientId: 'client',
    playlistId: 'playlist',
    shows: [{ source: 'show', take: 5, scanLimit: 50 }],
    strategy: 'round-robin',
    skipFullyPlayed: true,
  }).unwrap();
  expect(config).toContain('maxRemovalRatio: 0.8');
  expect(config).toContain('source: show');
});

test('renders hosted management configuration without embedding a secret', () => {
  const config = renderInitialConfig({
    clientId: 'client',
    playlistId: 'playlist',
    shows: [{ source: 'show', take: 5, scanLimit: 75 }],
    strategy: 'round-robin',
    skipFullyPlayed: true,
    web: {
      externalUrl: 'https://spotauto.example.test',
      managementTokenCredential: 'management-token',
    },
  }).unwrap();
  expect(config).toContain('scanLimit: 75');
  expect(config).toContain('enabled: true');
  expect(config).toContain('externalUrl: https://spotauto.example.test');
  expect(config).toContain('managementTokenCredential: management-token');
});

test('creates a private dedicated playlist or validates an adopted playlist', async () => {
  const calls: unknown[] = [];
  const spotify = {
    getCurrentUser: async () => Result.ok({ id: 'user' }),
    createPlaylist: async (input: CreatePlaylistInput) => {
      calls.push(input);
      return Result.ok({
        id: '0123456789abcdefghijkl' as never,
        ownerId: 'user',
        name: 'Spotauto',
        public: false,
        collaborative: false,
      });
    },
  } as unknown as SpotifyClient;
  const created = await resolveInitialPlaylist(spotify, { kind: 'create', name: 'Spotauto' });
  expect(created.unwrap()).toBe('0123456789abcdefghijkl');
  expect(calls).toEqual([
    {
      userId: 'user',
      name: 'Spotauto',
      description: 'Managed exclusively by Spotauto.',
      public: false,
    },
  ]);
  expect(
    (await resolveInitialPlaylist(spotify, { kind: 'adopt', source: 'not-a-playlist' })).isErr(),
  ).toBe(true);
});
