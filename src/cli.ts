#!/usr/bin/env bun
import { exists } from 'node:fs/promises';

import * as prompts from '@clack/prompts';
import { Result } from 'better-result';
import { defineCommand, runCommand, showUsage } from 'citty';

import { runDoctor } from './app/doctor';
import { renderInitialConfig, resolveInitialPlaylist } from './app/init';
import { buildRemotePlaylistPlan } from './app/plan';
import { synchronize } from './app/sync';
import { authorizeLoopback } from './auth/authenticate';
import { requiredSpotifyScopes } from './auth/authenticate';
import { FileCredentialStore } from './auth/credential-store';
import { TokenManager } from './auth/token-manager';
import { authCommand } from './cli/commands/auth';
import { doctorCommand } from './cli/commands/doctor';
import { logoutCommand } from './cli/commands/logout';
import { migrateEnvCommand } from './cli/commands/migrate-env';
import { notifyCommand } from './cli/commands/notify';
import { planCommand } from './cli/commands/plan';
import { syncCommand } from './cli/commands/sync';
import { common, fail, isAppError, loadApp, reporter, reportVerbose, version } from './cli/context';
import { loadConfig } from './config/load';
import { discoverPaths } from './config/paths';
import { AuthRequiredMarker } from './operations/auth-required-marker';
import { StatusStore } from './operations/status-store';
import { SyncLock } from './operations/sync-lock';
import { atomicWrite } from './shared/atomic-write';
import { readCredentialValue } from './shared/credential-value';
import { ConfigValidationError, exitCodeFor, type AppError } from './shared/errors';
import { SpotifyHttpClient } from './spotify/http-client';
import { HostedAuthorizationSessions } from './web/hosted-auth';
import { startManagementServer, validateManagementBinding } from './web/serve';

const root = defineCommand({
  meta: { name: 'spotauto', version, description: 'Maintain a Spotify podcast playlist.' },
  subCommands: {
    init: defineCommand({
      meta: { name: 'init', description: 'Interactively create a Spotauto configuration.' },
      args: { ...common },
      async run({ args }) {
        if (args['non-interactive']) {
          process.exitCode = 2;
          return;
        }
        prompts.intro('Spotauto setup');
        const ask = async (message: string, initialValue?: string): Promise<string> => {
          const value = await prompts.text({
            message,
            ...(initialValue === undefined ? {} : { initialValue }),
            validate: (input) => (input?.trim() === '' ? 'Required' : undefined),
          });
          if (prompts.isCancel(value)) {
            prompts.cancel('Setup cancelled.');
            process.exit(0);
          }
          return value as string;
        };
        const clientId = await ask('Spotify client ID');
        const paths = discoverPaths({
          ...(args.config === undefined ? {} : { config: args.config }),
        });
        reportVerbose(
          args.verbose,
          reporter(args.json, args.quiet),
          `Using configuration path: ${paths.config}`,
        );
        if (await exists(paths.config)) {
          prompts.cancel(`Refusing to overwrite existing configuration: ${paths.config}`);
          process.exitCode = 2;
          return;
        }
        const store = new FileCredentialStore(`${paths.stateDir}/credentials.json`);
        prompts.log.step('Authorize Spotify to create or adopt the managed playlist.');
        const authorized = await authorizeLoopback({
          clientId,
          store,
          onAuthorizationUrl: (url) =>
            prompts.log.info(`Open this URL if your browser did not open:\n${url}`),
        });
        if (authorized.isErr()) fail(authorized.error, reporter(args.json, args.quiet));
        const spotify = new SpotifyHttpClient(fetch, new TokenManager(clientId, store));
        const playlistMode = await prompts.select({
          message: 'Managed playlist',
          initialValue: 'create',
          options: [
            { value: 'create', label: 'Create a dedicated managed playlist' },
            { value: 'adopt', label: 'Adopt an existing playlist (replaces all contents)' },
          ],
        });
        if (prompts.isCancel(playlistMode)) {
          prompts.cancel('Setup cancelled. Spotify authorization was kept.');
          process.exit(0);
        }
        let playlistId: string;
        if (playlistMode === 'create') {
          const name = await ask('New playlist name', 'Spotauto podcast episodes');
          const created = await resolveInitialPlaylist(spotify, { kind: 'create', name });
          if (created.isErr()) fail(created.error, reporter(args.json, args.quiet));
          playlistId = created.value;
          prompts.log.success(`Created private managed playlist ${playlistId}.`);
        } else {
          const source = await ask('Existing playlist ID, Spotify URI, or URL');
          const confirmed = await prompts.confirm({
            message: 'Spotauto will replace every item in this playlist. Continue?',
            initialValue: false,
          });
          if (prompts.isCancel(confirmed) || !confirmed) {
            prompts.cancel('Setup cancelled. Spotify authorization was kept.');
            process.exit(0);
          }
          const adopted = await resolveInitialPlaylist(spotify, { kind: 'adopt', source });
          if (adopted.isErr()) fail(adopted.error, reporter(args.json, args.quiet));
          playlistId = adopted.value;
        }
        const showSources = await ask('Spotify show IDs, URIs, or URLs (comma separated)');
        const takeText = await ask('Episodes per show', '5');
        const take = Number(takeText);
        if (!Number.isInteger(take) || take < 1) {
          prompts.cancel('Episodes per show must be a positive integer.');
          process.exitCode = 2;
          return;
        }
        const scanLimitText = await ask('Recent episodes to scan per show', '50');
        const scanLimit = Number(scanLimitText);
        if (!Number.isInteger(scanLimit) || scanLimit < take || scanLimit > 200) {
          prompts.cancel('Scan limit must be an integer from the take value through 200.');
          process.exitCode = 2;
          return;
        }
        const strategyValue = await prompts.select({
          message: 'Ordering strategy',
          initialValue: 'round-robin',
          options: [
            { value: 'round-robin', label: 'Round robin' },
            { value: 'grouped', label: 'Grouped by show' },
            { value: 'chronological', label: 'Newest first' },
            { value: 'oldest-first', label: 'Oldest first' },
            { value: 'in-progress-first', label: 'In-progress first' },
          ],
        });
        if (prompts.isCancel(strategyValue)) {
          prompts.cancel('Setup cancelled.');
          process.exit(0);
        }
        const skipFullyPlayed = await prompts.confirm({
          message: 'Exclude completed episodes?',
          initialValue: true,
        });
        if (prompts.isCancel(skipFullyPlayed)) {
          prompts.cancel('Setup cancelled.');
          process.exit(0);
        }
        const enableWeb = await prompts.confirm({
          message: 'Configure a hosted management URL?',
          initialValue: false,
        });
        if (prompts.isCancel(enableWeb)) {
          prompts.cancel('Setup cancelled.');
          process.exit(0);
        }
        let web: { externalUrl: string; managementTokenCredential: string } | undefined;
        if (enableWeb) {
          const externalUrl = await ask('Public HTTPS management URL');
          if (!externalUrl.startsWith('https://')) {
            prompts.cancel('The hosted management URL must start with https://.');
            process.exitCode = 2;
            return;
          }
          const managementTokenCredential = await ask(
            'Management-token credential name',
            'management-token',
          );
          web = { externalUrl, managementTokenCredential };
          prompts.log.info(
            `Provision the “${managementTokenCredential}” credential before exposing the UI.`,
          );
        }
        const config = renderInitialConfig({
          clientId,
          playlistId,
          shows: showSources.split(',').map((source) => ({ source, take, scanLimit })),
          strategy: strategyValue as
            | 'grouped'
            | 'chronological'
            | 'oldest-first'
            | 'round-robin'
            | 'in-progress-first',
          skipFullyPlayed,
          ...(web === undefined ? {} : { web }),
        });
        if (config.isErr()) fail(config.error, reporter(args.json, args.quiet));
        const written = await atomicWrite(paths.config, config.value, 0o600);
        if (written.isErr())
          fail(
            new ConfigValidationError({
              issues: [paths.config],
              message: 'Could not write configuration.',
            }),
            reporter(args.json, args.quiet),
          );
        const configured = await loadConfig(paths.config);
        if (configured.isErr()) fail(configured.error, reporter(args.json, args.quiet));
        const doctor = await runDoctor({
          config: configured.value,
          credentials: store,
          spotify,
          stateDir: paths.stateDir,
        });
        if (doctor.isErr()) fail(doctor.error, reporter(args.json, args.quiet));
        for (const check of doctor.value.checks) {
          if (check.status === 'ok') prompts.log.success(check.message);
          else prompts.log.warn(check.message);
        }
        const plan = await buildRemotePlaylistPlan(spotify, configured.value);
        if (plan.isErr()) fail(plan.error, reporter(args.json, args.quiet));
        prompts.log.info(
          `Initial plan: ${plan.value.desired.length} episodes (${plan.value.added.length} additions).`,
        );
        const syncNow = await prompts.confirm({
          message: 'Perform the first sync now?',
          initialValue: true,
        });
        if (prompts.isCancel(syncNow)) {
          prompts.outro(`Configuration written to ${paths.config}.`);
          return;
        }
        if (syncNow) {
          const firstSync = await synchronize(spotify, configured.value);
          if (firstSync.isErr()) fail(firstSync.error, reporter(args.json, args.quiet));
          prompts.log.success(`First sync ${firstSync.value.status}.`);
        }
        prompts.outro(`Configuration written to ${paths.config}.`);
      },
    }),
    auth: authCommand,
    plan: planCommand,
    sync: syncCommand,
    serve: defineCommand({
      meta: { name: 'serve', description: 'Start the local management UI.' },
      args: {
        ...common,
        host: { type: 'string' as const, default: '127.0.0.1', description: 'TCP host' },
        port: { type: 'string' as const, default: '8787', description: 'TCP port' },
        unix: { type: 'string' as const, description: 'Unix socket path' },
        'idle-timeout': { type: 'string' as const, description: 'Idle timeout, e.g. 15m' },
      },
      async run({ args }) {
        const output = reporter(args.json, args.quiet);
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
        const managementToken =
          configuredManagementToken ?? process.env['SPOTAUTO_MANAGEMENT_TOKEN'];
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
              : {
                  hasActiveOAuth: () => hostedAuth.hasActiveSession(),
                }),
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
                          const cleared = await new AuthRequiredMarker(
                            loaded.paths.stateDir,
                          ).clear();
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
                      status:
                        result.error._tag === 'AuthRequiredError' ? 'auth-required' : 'failed',
                      message: result.error.message,
                      ...(result.error._tag === 'AuthRequiredError'
                        ? { reason: result.error.reason }
                        : {}),
                      errorTag: result.error._tag,
                      completedAt: new Date().toISOString(),
                    });
                    return persisted.isErr()
                      ? Result.err(persisted.error)
                      : Result.err(result.error);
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
    }),
    notify: notifyCommand,
    'migrate-env': migrateEnvCommand,
    doctor: doctorCommand,
    logout: logoutCommand,
  },
});
const rawArgs = process.argv.slice(2);
if (rawArgs.length === 1 && (rawArgs[0] === '--version' || rawArgs[0] === '-v'))
  console.log(version);
else if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
  const commandName = rawArgs.find((argument) => !argument.startsWith('-'));
  const subCommands = root.subCommands as Record<string, typeof root> | undefined;
  const command = commandName === undefined ? undefined : subCommands?.[commandName];
  await showUsage(command ?? root, command === undefined ? undefined : root);
} else {
  try {
    await runCommand(root, { rawArgs });
  } catch (error) {
    if (isAppError(error)) process.exitCode = exitCodeFor(error);
    else {
      console.error(error);
      process.exitCode = 2;
    }
  }
}
