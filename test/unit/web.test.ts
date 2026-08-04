import { afterEach, expect, test } from 'bun:test';
import { exists, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Result } from 'better-result';

import { StatusStore } from '../../src/operations/status-store';
import { WebSecurityError } from '../../src/shared/errors';
import { startManagementServer, validateManagementBinding } from '../../src/web/serve';
import { createManagementHandler } from '../../src/web/server';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) => await rm(directory, { recursive: true, force: true })),
  );
});

test('management handler protects the dashboard and exposes health', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-'));
  directories.push(stateDir);
  const statusStore = new StatusStore(stateDir);
  await statusStore.write({ version: 1, status: 'never-run', message: 'No sync has run yet.' });
  const handler = createManagementHandler({
    statusStore,
    managementToken: 'secret',
    secureCookies: true,
    operations: {
      doctor: async () => Result.ok({ checks: [{ status: 'ok', message: 'Spotify is healthy' }] }),
      plan: async () =>
        Result.ok({
          current: [],
          desired: [],
          added: [],
          removed: [],
          retained: [],
          excluded: [],
          warnings: [],
        }),
      sync: async () => Result.ok({ status: 'unchanged', added: 0, removed: 0 }),
    },
  });
  const health = await handler(new Request('http://spotauto/health'));
  expect(health.status).toBe(200);
  expect(health.headers.get('cache-control')).toBe('no-store');
  expect(health.headers.get('x-content-type-options')).toBe('nosniff');
  expect((await handler(new Request('http://spotauto/'))).status).toBe(401);
  expect((await handler(new Request('http://spotauto/runs/latest'))).status).toBe(401);
  expect(
    (
      await handler(
        new Request('http://spotauto/plan', {
          method: 'POST',
          body: new URLSearchParams({ csrf: 'wrong' }),
        }),
      )
    ).status,
  ).toBe(401);
});

test('dashboard renders non-secret authorization and latest-run details', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-dashboard-'));
  directories.push(stateDir);
  const statusStore = new StatusStore(stateDir);
  await statusStore.write({
    version: 1,
    status: 'success',
    message: 'updated',
    currentCount: 12,
    added: 3,
    removed: 1,
    retained: 9,
  });
  const handler = createManagementHandler({
    statusStore,
    secureCookies: false,
    authStatus: async () =>
      Result.ok({
        state: 'authorized',
        spotifyUserId: 'spotify-user',
        refreshTokenExpiresAt: '2027-01-01T00:00:00.000Z',
        grantedScopes: ['playlist-modify-private'],
        requiredScopes: ['playlist-modify-private', 'user-read-private'],
      }),
    operations: {
      doctor: async () => Result.ok({ checks: [] }),
      plan: async () =>
        Result.ok({
          current: [],
          desired: [],
          added: [],
          removed: [],
          retained: [],
          excluded: [],
          warnings: [],
        }),
      sync: async () => Result.ok({ status: 'unchanged', added: 0, removed: 0 }),
    },
  });
  const page = await (await handler(new Request('http://spotauto/'))).text();
  expect(page).toContain('spotify-user');
  expect(page).toContain('Refresh-token expiry');
  expect(page).toContain('Playlist items');
  expect(page).toContain('12');
  expect(page).not.toContain('refresh-token');
});

test('management sessions require CSRF for mutations', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-session-'));
  directories.push(stateDir);
  const statusStore = new StatusStore(stateDir);
  const handler = createManagementHandler({
    statusStore,
    managementToken: 'secret',
    secureCookies: true,
    operations: {
      doctor: async () => Result.ok({ checks: [{ status: 'ok', message: 'Spotify is healthy' }] }),
      plan: async () =>
        Result.ok({
          current: [],
          desired: [],
          added: [],
          removed: [],
          retained: [],
          excluded: [],
          warnings: [],
        }),
      sync: async () => Result.ok({ status: 'unchanged', added: 0, removed: 0 }),
    },
  });
  const login = await handler(
    new Request('http://spotauto/session', {
      method: 'POST',
      body: new URLSearchParams({ token: 'secret' }),
    }),
  );
  expect(login.status).toBe(303);
  const cookieHeader = login.headers.get('set-cookie') ?? '';
  expect(cookieHeader).toContain('HttpOnly');
  expect(cookieHeader).toContain('Secure');
  const session = /spotauto-session=([^;]+)/.exec(cookieHeader)?.[1];
  const csrf = /spotauto-csrf=([^;]+)/.exec(cookieHeader)?.[1];
  const cookies = `spotauto-session=${session}; spotauto-csrf=${csrf}`;
  expect(
    (await handler(new Request('http://spotauto/', { headers: { cookie: cookies } }))).status,
  ).toBe(200);
  expect(
    (await handler(new Request('http://spotauto/runs/latest', { headers: { cookie: cookies } })))
      .status,
  ).toBe(200);
  expect(
    (
      await handler(
        new Request('http://spotauto/plan', {
          method: 'POST',
          headers: { cookie: cookies },
          body: new URLSearchParams({ csrf: 'wrong' }),
        }),
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await handler(
        new Request('http://spotauto/plan', {
          method: 'POST',
          headers: { cookie: cookies },
          body: new URLSearchParams({ csrf: csrf ?? '' }),
        }),
      )
    ).status,
  ).toBe(200);
  const logout = await handler(
    new Request('http://spotauto/logout', {
      method: 'POST',
      headers: { cookie: cookies },
      body: new URLSearchParams({ csrf: csrf ?? '' }),
    }),
  );
  expect(logout.status).toBe(303);
  expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
  expect(
    (await handler(new Request('http://spotauto/', { headers: { cookie: cookies } }))).status,
  ).toBe(401);
});

test('management sessions run doctor through a CSRF-protected action', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-doctor-'));
  directories.push(stateDir);
  const handler = createManagementHandler({
    statusStore: new StatusStore(stateDir),
    secureCookies: false,
    operations: {
      doctor: async () => Result.ok({ checks: [{ status: 'ok', message: 'Spotify is healthy' }] }),
      plan: async () =>
        Result.ok({
          current: [],
          desired: [],
          added: [],
          removed: [],
          retained: [],
          excluded: [],
          warnings: [],
        }),
      sync: async () => Result.ok({ status: 'unchanged', added: 0, removed: 0 }),
    },
  });
  const dashboard = await handler(new Request('http://spotauto/'));
  const page = await dashboard.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1];
  const csrfCookie = /spotauto-csrf=([^;]+)/.exec(dashboard.headers.get('set-cookie') ?? '')?.[1];
  expect(csrf).toBeDefined();
  expect(csrfCookie).toBe(csrf);
  const response = await handler(
    new Request('http://spotauto/doctor', {
      method: 'POST',
      headers: { cookie: `spotauto-csrf=${csrfCookie}` },
      body: new URLSearchParams({ csrf: csrf ?? '' }),
    }),
  );
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('Spotify is healthy');
});

test('management handler performs manual plan and sync actions', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-operations-'));
  directories.push(stateDir);
  let planned = 0;
  let synchronized = 0;
  const handler = createManagementHandler({
    statusStore: new StatusStore(stateDir),
    secureCookies: false,
    operations: {
      doctor: async () => Result.ok({ checks: [] }),
      plan: async () => {
        planned += 1;
        return Result.ok({
          current: [],
          desired: [
            {
              uri: 'spotify:episode:one' as never,
              showId: '0123456789abcdefghijkl' as never,
              showIndex: 0,
              title: 'Episode',
              releaseDate: '2026-01-01',
              playback: 'unplayed',
              available: true,
              priority: 'normal',
            },
          ],
          added: [],
          removed: [],
          retained: [],
          excluded: [],
          warnings: [],
        });
      },
      sync: async () => {
        synchronized += 1;
        return Result.ok({ status: 'updated', added: 2, removed: 1 });
      },
    },
  });
  const dashboard = await handler(new Request('http://spotauto/'));
  const page = await dashboard.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? '';
  const csrfCookie =
    /spotauto-csrf=([^;]+)/.exec(dashboard.headers.get('set-cookie') ?? '')?.[1] ?? '';
  const headers = { cookie: `spotauto-csrf=${csrfCookie}` };
  const plan = await handler(
    new Request('http://spotauto/plan', {
      method: 'POST',
      headers,
      body: new URLSearchParams({ csrf }),
    }),
  );
  const sync = await handler(
    new Request('http://spotauto/sync', {
      method: 'POST',
      headers,
      body: new URLSearchParams({ csrf }),
    }),
  );
  expect(planned).toBe(1);
  expect(synchronized).toBe(1);
  expect(await plan.text()).toContain('Plan: 1 desired episodes.');
  expect(await sync.text()).toContain('Sync updated: 2 added, 1 removed.');
});

test('hosted authorization starts through CSRF and accepts an untrusted-header-free callback', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-auth-'));
  directories.push(stateDir);
  let completedState: string | null = null;
  const handler = createManagementHandler({
    statusStore: new StatusStore(stateDir),
    secureCookies: false,
    operations: {
      auth: {
        start: async () =>
          Result.ok({ authorizationUrl: 'https://accounts.spotify.test/authorize' }),
        complete: async (input) => {
          completedState = input.state;
          return Result.ok({});
        },
      },
      doctor: async () => Result.ok({ checks: [] }),
      plan: async () =>
        Result.ok({
          current: [],
          desired: [],
          added: [],
          removed: [],
          retained: [],
          excluded: [],
          warnings: [],
        }),
      sync: async () => Result.ok({ status: 'unchanged', added: 0, removed: 0 }),
    },
  });
  const dashboard = await handler(new Request('http://spotauto/'));
  const page = await dashboard.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? '';
  const csrfCookie =
    /spotauto-csrf=([^;]+)/.exec(dashboard.headers.get('set-cookie') ?? '')?.[1] ?? '';
  const started = await handler(
    new Request('http://spotauto/auth/start', {
      method: 'POST',
      headers: { cookie: `spotauto-csrf=${csrfCookie}` },
      body: new URLSearchParams({ csrf }),
    }),
  );
  expect(started.status).toBe(303);
  expect(started.headers.get('location')).toBe('https://accounts.spotify.test/authorize');
  const callback = await handler(
    new Request('http://different-host.example/auth/callback?code=code&state=state'),
  );
  expect(callback.status).toBe(200);
  expect<string | null>(completedState).toBe('state');
});

test('management HTML escapes provider and operational error messages', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-escape-'));
  directories.push(stateDir);
  const handler = createManagementHandler({
    statusStore: new StatusStore(stateDir),
    secureCookies: false,
    operations: {
      auth: {
        start: async () =>
          Result.ok({ authorizationUrl: 'https://accounts.spotify.test/authorize' }),
        complete: async () =>
          Result.err(new WebSecurityError({ message: '<script>provider-controlled</script>' })),
      },
      doctor: async () => Result.ok({ checks: [] }),
      plan: async () =>
        Result.ok({
          current: [],
          desired: [],
          added: [],
          removed: [],
          retained: [],
          excluded: [],
          warnings: [],
        }),
      sync: async () => Result.ok({ status: 'unchanged', added: 0, removed: 0 }),
    },
  });
  const response = await handler(
    new Request('http://spotauto/auth/callback?error=denied&state=state'),
  );
  const page = await response.text();
  expect(page).toContain('&lt;script&gt;provider-controlled&lt;/script&gt;');
  expect(page).not.toContain('<script>provider-controlled</script>');
});

test('management UI requires a token beyond loopback', () => {
  expect(() =>
    validateManagementBinding(
      { host: '0.0.0.0', idleTimeout: '15m', secureCookies: false },
      undefined,
    ),
  ).toThrow();
  expect(() =>
    validateManagementBinding(
      { host: '127.0.0.1', idleTimeout: '15m', secureCookies: false },
      undefined,
    ),
  ).not.toThrow();
  expect(() =>
    validateManagementBinding(
      { host: '0.0.0.0', idleTimeout: '15m', secureCookies: true },
      'token',
    ),
  ).not.toThrow();
  expect(() =>
    validateManagementBinding(
      { host: '127.0.0.1', idleTimeout: '15m', secureCookies: true },
      undefined,
      'https://spotauto.example.test',
    ),
  ).toThrow();
});

test.if(process.env['SPOTAUTO_TEST_LISTENERS'] === '1')(
  'management server serves manual operations over a loopback listener',
  async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-listener-'));
    directories.push(stateDir);
    let planned = 0;
    let synchronized = 0;
    const server = startManagementServer(
      {
        statusStore: new StatusStore(stateDir),
        secureCookies: false,
        operations: {
          doctor: async () => Result.ok({ checks: [] }),
          plan: async () => {
            planned += 1;
            return Result.ok({
              current: [],
              desired: [],
              added: [],
              removed: [],
              retained: [],
              excluded: [],
              warnings: [],
            });
          },
          sync: async () => {
            synchronized += 1;
            return Result.ok({ status: 'unchanged', added: 0, removed: 0 });
          },
        },
      },
      { host: '127.0.0.1', port: 38787, idleTimeout: '1m', secureCookies: false },
    );
    try {
      const url = `http://127.0.0.1:${server.port}`;
      const health = await fetch(`${url}/health`);
      expect(health.status).toBe(200);

      const dashboard = await fetch(`${url}/`);
      const page = await dashboard.text();
      const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? '';
      const csrfCookie =
        /spotauto-csrf=([^;]+)/.exec(dashboard.headers.get('set-cookie') ?? '')?.[1] ?? '';
      const cookie = `spotauto-csrf=${csrfCookie}`;
      const request = async (path: string): Promise<Response> =>
        await fetch(`${url}${path}`, {
          method: 'POST',
          headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ csrf }),
        });

      expect((await request('/plan')).status).toBe(200);
      expect((await request('/sync')).status).toBe(200);
      expect(planned).toBe(1);
      expect(synchronized).toBe(1);
    } finally {
      await server.stop(true);
    }
  },
);

test.if(process.platform !== 'win32' && process.env['SPOTAUTO_TEST_UNIX_SOCKET'] === '1')(
  'management server binds a Unix socket',
  async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'spotauto-web-unix-'));
    directories.push(stateDir);
    const socket = join(stateDir, 'spotauto.sock');
    const server = startManagementServer(
      {
        statusStore: new StatusStore(stateDir),
        secureCookies: false,
        operations: {
          doctor: async () => Result.ok({ checks: [] }),
          plan: async () =>
            Result.ok({
              current: [],
              desired: [],
              added: [],
              removed: [],
              retained: [],
              excluded: [],
              warnings: [],
            }),
          sync: async () => Result.ok({ status: 'unchanged', added: 0, removed: 0 }),
        },
      },
      { unix: socket, idleTimeout: '1m', secureCookies: false },
    );
    try {
      expect(await exists(socket)).toBe(true);
    } finally {
      await server.stop(true);
    }
  },
);
