import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

import { runDoctor } from '../../src/app/doctor';
import type { CredentialStore, StoredCredentials } from '../../src/auth/credential-store';
import type { ConfigV1 } from '../../src/config/schema';
import type { CredentialStoreError } from '../../src/shared/errors';
import type { SpotifyClient } from '../../src/spotify/types';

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
      scanLimit: 1,
      allocation: { min: 0, target: 1, max: 1, weight: 1 },
      tags: [],
      eligibility: { includePlayed: false, excludeTitle: [] },
    },
  ],
  notifications: { enabled: false, duplicateSuppression: '24h', authReminderInterval: '72h' },
  web: { enabled: false, idleTimeout: '15m' },
};

class Store implements CredentialStore {
  constructor(private readonly credentials: StoredCredentials | null) {}
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    return Result.ok(this.credentials);
  }
  async write(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.ok(undefined);
  }
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.ok(undefined);
  }
}
const credentials: StoredCredentials = {
  version: 1,
  clientId: 'client',
  refreshToken: 'refresh',
  authorizedAt: '2026-01-01T00:00:00Z',
  grantedScopes: [
    'user-read-private',
    'playlist-read-private',
    'playlist-modify-private',
    'playlist-modify-public',
    'user-read-playback-position',
  ],
};
const spotify = {
  getCurrentUser: async () => Result.ok({ id: 'user', displayName: 'User' }),
  getPlaylist: async () =>
    Result.ok({ id, ownerId: 'user', name: 'Playlist', public: false, collaborative: false }),
  getAllPlaylistItems: async () => Result.ok([]),
  getShowEpisodes: async () =>
    Result.ok({
      items: [
        {
          id: 'episode',
          uri: 'spotify:episode:episode',
          name: 'Episode',
          releaseDate: '2026-01-01',
          isPlayable: true,
        },
      ],
      next: null,
    }),
} as unknown as SpotifyClient;

describe('doctor', () => {
  test('reports healthy checks and a warning for unavailable playback position', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-doctor-'));
    try {
      const report = await runDoctor({
        config,
        credentials: new Store(credentials),
        spotify,
        stateDir,
      });
      expect(report.unwrap().status).toBe('warning');
      expect(
        report
          .unwrap()
          .checks.some((check) => check.name.startsWith('playback:') && check.status === 'warning'),
      ).toBe(true);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });
  test('requires reauthorization when required scopes are absent', async () => {
    const report = await runDoctor({
      config,
      credentials: new Store({ ...credentials, grantedScopes: [] }),
      spotify,
      stateDir: tmpdir(),
    });
    expect(report.isErr() && report.error._tag).toBe('AuthRequiredError');
  });
  test('warns when hosted management lacks a credential', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-doctor-web-'));
    try {
      const report = await runDoctor({
        config: {
          ...config,
          web: {
            enabled: true,
            externalUrl: 'https://spotauto.example.test',
            idleTimeout: '15m',
          },
        },
        credentials: new Store(credentials),
        spotify,
        stateDir,
      });
      expect(report.unwrap().checks).toContainEqual({
        name: 'web',
        status: 'warning',
        message: 'Hosted management requires managementTokenCredential before it can be served.',
      });
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });
  test('checks distinct writable runtime and configuration directories when supplied', async () => {
    const root = await mkdtemp(join(tmpdir(), 'spotauto-doctor-directories-'));
    try {
      const stateDir = join(root, 'state');
      await mkdir(join(root, 'config'));
      const report = await runDoctor({
        config,
        credentials: new Store(credentials),
        spotify,
        stateDir,
        configPath: join(root, 'config', 'config.yaml'),
        runtimeDir: join(root, 'runtime'),
      });
      expect(report.unwrap().checks).toContainEqual({
        name: 'directory-separation',
        status: 'ok',
        message: 'Configuration, state, and runtime directories are distinct and writable.',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
