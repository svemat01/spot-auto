import { Result } from 'better-result';
import { defineCommand } from 'citty';

import { runDoctor } from '../../app/doctor';
import { buildRemotePlaylistPlan } from '../../app/plan';
import { synchronize } from '../../app/sync';
import { requiredSpotifyScopes } from '../../auth/authenticate';
import { AuthRequiredMarker } from '../../operations/auth-required-marker';
import { StatusStore } from '../../operations/status-store';
import { SyncLock } from '../../operations/sync-lock';
import { readCredentialValue } from '../../shared/credential-value';
import { type AppError } from '../../shared/errors';
import { HostedAuthorizationSessions } from '../../web/hosted-auth';
import { startManagementServer, validateManagementBinding } from '../../web/serve';
import { common, fail, loadApp, reporter, reportVerbose } from '../context';

export const serveCommand = defineCommand({
  meta: { name: 'serve', description: 'Start the local management UI.' },
  args: {
    ...common,
    host: { type: 'string' as const, default: '127.0.0.1', description: 'TCP host' },
    port: { type: 'string' as const, default: '8787', description: 'TCP port' },
    unix: { type: 'string' as const, description: 'Unix socket path' },
    'idle-timeout': { type: 'string' as const, description: 'Idle timeout, e.g. 15m' },
  },
  async run({ args }) {
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    const loadedResult = await loadApp(args.config);
    if (loadedResult.isErr()) fail(loadedResult.error, output);
    const loaded = loadedResult.value;
    reportVerbose(args.verbose, output, `Using configuration path: ${loaded.paths.config}`);
    const configuredToken = loaded.config.web.managementTokenCredential;
    let configuredManagementToken: string | null = null;
    if (configuredToken !== undefined) {
      const credential = await readCredentialValue(configuredToken);
      if (credential.isErr()) fail(credential.error, output);
      configuredManagementToken = credential.value;
    }
    const managementToken = configuredManagementToken ?? process.env['SPOTAUTO_MANAGEMENT_TOKEN'];
    const idleTimeout = args['idle-timeout'] ?? loaded.config.web.idleTimeout;
    try {
      validateManagementBinding(
        {
          host: args.host,
          ...(args.unix === undefined ? { port: Number(args.port) } : { unix: args.unix }),
          idleTimeout,
          secureCookies: loaded.config.web.externalUrl?.startsWith('https://') ?? false,
        },
        managementToken,
        loaded.config.web.externalUrl,
      );
    } catch (error) {
      fail(error as AppError, output);
    }
    const hostedAuth =
      loaded.config.web.externalUrl === undefined
        ? undefined
        : new HostedAuthorizationSessions({
            clientId: loaded.config.spotify.clientId,
            store: loaded.store,
            externalUrl: loaded.config.web.externalUrl,
          });
    const server = startManagementServer(
      {
        statusStore: new StatusStore(loaded.paths.stateDir),
        ...(managementToken === undefined ? {} : { managementToken }),
        secureCookies: loaded.config.web.externalUrl?.startsWith('https://') ?? false,
        authStatus: async () => {
          const credentials = await loaded.store.read();
          if (credentials.isErr()) return Result.err(credentials.error);
          if (credentials.value === null)
            return Result.ok({
              state: 'auth-required' as const,
              grantedScopes: [],
              requiredScopes: requiredSpotifyScopes,
            });
          return Result.ok({
            state: 'authorized' as const,
            ...(credentials.value.spotifyUserId === undefined
              ? {}
              : { spotifyUserId: credentials.value.spotifyUserId }),
            ...(credentials.value.refreshTokenExpiresAt === undefined
              ? {}
              : { refreshTokenExpiresAt: credentials.value.refreshTokenExpiresAt }),
            grantedScopes: credentials.value.grantedScopes,
            requiredScopes: requiredSpotifyScopes,
          });
        },
        ...(hostedAuth === undefined
          ? {}
          : { hasActiveOAuth: () => hostedAuth.hasActiveSession() }),
        operations: {
          ...(hostedAuth === undefined
            ? {}
            : {
                auth: {
                  start: async () => await hostedAuth.start(),
                  complete: async (callback: {
                    code: string | null;
                    error: string | null;
                    state: string | null;
                  }) => {
                    const completed = await hostedAuth.complete(callback);
                    if (completed.isOk()) {
                      const cleared = await new AuthRequiredMarker(loaded.paths.stateDir).clear();
                      if (cleared.isErr()) return Result.err(cleared.error);
                    }
                    return completed;
                  },
                },
              }),
          doctor: async () =>
            await runDoctor({
              config: loaded.config,
              credentials: loaded.store,
              spotify: loaded.spotify,
              stateDir: loaded.paths.stateDir,
            }),
          plan: async () => await buildRemotePlaylistPlan(loaded.spotify, loaded.config),
          sync: async () => {
            const lock = new SyncLock(loaded.paths.runtimeDir);
            const acquired = await lock.acquire('web');
            if (acquired.isErr()) return Result.err(acquired.error);
            const status = new StatusStore(loaded.paths.stateDir);
            const running = await status.write({
              version: 1,
              status: 'running',
              message: 'Manual synchronization is running',
              startedAt: new Date().toISOString(),
            });
            if (running.isErr()) {
              await acquired.value();
              return Result.err(running.error);
            }
            try {
              const result = await synchronize(loaded.spotify, loaded.config);
              if (result.isErr()) {
                if (result.error._tag === 'AuthRequiredError') {
                  const marked = await new AuthRequiredMarker(loaded.paths.stateDir).create(
                    result.error.reason,
                  );
                  if (marked.isErr()) return Result.err(marked.error);
                }
                const persisted = await status.write({
                  version: 1,
                  status: result.error._tag === 'AuthRequiredError' ? 'auth-required' : 'failed',
                  message: result.error.message,
                  ...(result.error._tag === 'AuthRequiredError'
                    ? { reason: result.error.reason }
                    : {}),
                  errorTag: result.error._tag,
                  completedAt: new Date().toISOString(),
                });
                return persisted.isErr() ? Result.err(persisted.error) : Result.err(result.error);
              }
              const cleared = await new AuthRequiredMarker(loaded.paths.stateDir).clear();
              if (cleared.isErr()) return Result.err(cleared.error);
              const persisted = await status.write({
                version: 1,
                status: result.value.status === 'updated' ? 'success' : 'unchanged',
                message: result.value.status,
                playlistId: result.value.playlistId,
                previousCount: result.value.previousCount,
                currentCount: result.value.currentCount,
                added: result.value.added,
                removed: result.value.removed,
                retained: result.value.retained,
                completedAt: new Date().toISOString(),
              });
              if (persisted.isErr()) return Result.err(persisted.error);
              return Result.ok({
                status: result.value.status,
                added: result.value.added,
                removed: result.value.removed,
              });
            } finally {
              await acquired.value();
            }
          },
        },
      },
      {
        host: args.host,
        ...(args.unix === undefined ? { port: Number(args.port) } : { unix: args.unix }),
        idleTimeout,
        secureCookies: loaded.config.web.externalUrl?.startsWith('https://') ?? false,
      },
    );
    output.success(
      args.unix === undefined
        ? `Management UI listening on http://${server.hostname}:${server.port}`
        : `Management UI listening on ${args.unix}`,
    );
  },
});
