import { Result } from 'better-result';
import { defineCommand } from 'citty';

import { runDoctor } from '../../app/doctor';
import { buildRemotePlaylistPlan } from '../../app/plan';
import { SyncCoordinator } from '../../app/sync-coordinator';
import { requiredSpotifyScopes } from '../../auth/authenticate';
import { AuthRequiredMarker } from '../../operations/auth-required-marker';
import { StatusStore } from '../../operations/status-store';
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
              configPath: loaded.paths.config,
              runtimeDir: loaded.paths.runtimeDir,
            }),
          plan: async () =>
            await buildRemotePlaylistPlan(loaded.spotify, loaded.config, {
              includeSafetyChecks: true,
            }),
          sync: async () => {
            const result = await new SyncCoordinator({
              config: loaded.config,
              spotify: loaded.spotify,
              stateDir: loaded.paths.stateDir,
              runtimeDir: loaded.paths.runtimeDir,
            }).run({ source: 'web' });
            return result.map((value) => ({
              status: value.status,
              added: value.added,
              removed: value.removed,
            }));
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
