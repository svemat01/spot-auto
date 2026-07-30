#!/usr/bin/env bun
import { exists } from 'node:fs/promises';

import * as prompts from '@clack/prompts';
import { Result, type Result as ResultType } from 'better-result';
import { defineCommand, runCommand, showUsage } from 'citty';

import { persistAuthRequired } from './app/auth-failure';
import { runDoctor } from './app/doctor';
import { renderInitialConfig, resolveInitialPlaylist } from './app/init';
import { migrateEnvironment } from './app/migrate-env';
import { notifyFromStatus } from './app/notify';
import { buildRemotePlaylistPlan } from './app/plan';
import { synchronize } from './app/sync';
import { authorizeLoopback } from './auth/authenticate';
import { FileCredentialStore } from './auth/credential-store';
import { TokenManager } from './auth/token-manager';
import { loadConfig } from './config/load';
import { discoverPaths } from './config/paths';
import type { ConfigV1 } from './config/schema';
import { WebhookNotifier } from './notifications/webhook-notifier';
import { AuthRequiredMarker } from './operations/auth-required-marker';
import { NotificationStateStore } from './operations/notification-state';
import { StatusStore } from './operations/status-store';
import { SyncLock } from './operations/sync-lock';
import { JsonReporter, HumanReporter, type Reporter } from './output/reporter';
import { atomicWrite } from './shared/atomic-write';
import { readCredentialValue } from './shared/credential-value';
import {
  AuthRequiredError,
  ConfigValidationError,
  exitCodeFor,
  type AppError,
} from './shared/errors';
import { SpotifyHttpClient } from './spotify/http-client';
import { HostedAuthorizationSessions } from './web/hosted-auth';
import { startManagementServer, validateManagementBinding } from './web/serve';

const version = process.env['SPOTAUTO_VERSION'] ?? '0.1.0';
type AppContext = {
  config: ConfigV1;
  paths: ReturnType<typeof discoverPaths>;
  store: FileCredentialStore;
  spotify: SpotifyHttpClient;
};
function reporter(json = false): Reporter {
  return json ? new JsonReporter() : new HumanReporter();
}
function fail(error: AppError, output: Reporter): never {
  output.error(error.message);
  output.event({ version: 1, status: 'failed', errorTag: error._tag, message: error.message });
  process.exitCode = exitCodeFor(error);
  throw error;
}
function isAppError(error: unknown): error is AppError {
  return (
    typeof error === 'object' &&
    error !== null &&
    '_tag' in error &&
    typeof error._tag === 'string' &&
    'message' in error &&
    typeof error.message === 'string'
  );
}
async function app(configPath: string | undefined): Promise<ResultType<AppContext, AppError>> {
  const paths = discoverPaths({ ...(configPath === undefined ? {} : { config: configPath }) });
  return await Result.gen(async function* () {
    const config = yield* Result.await(loadConfig(paths.config));
    const store = new FileCredentialStore(`${paths.stateDir}/credentials.json`);
    return Result.ok({
      config,
      paths,
      store,
      spotify: new SpotifyHttpClient(fetch, new TokenManager(config.spotify.clientId, store)),
    });
  });
}
const common = {
  config: { type: 'string' as const, description: 'Path to config.yaml' },
  json: { type: 'boolean' as const, description: 'Emit stable JSON output' },
  'non-interactive': { type: 'boolean' as const, description: 'Never start OAuth or prompts' },
};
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
        if (authorized.isErr()) fail(authorized.error, reporter(args.json));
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
          if (created.isErr()) fail(created.error, reporter(args.json));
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
          if (adopted.isErr()) fail(adopted.error, reporter(args.json));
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
        const config = renderInitialConfig({
          clientId,
          playlistId,
          shows: showSources
            .split(',')
            .map((source) => ({ source, take, scanLimit: Math.max(50, take) })),
          strategy: strategyValue as
            | 'grouped'
            | 'chronological'
            | 'oldest-first'
            | 'round-robin'
            | 'in-progress-first',
          skipFullyPlayed,
        });
        if (config.isErr()) fail(config.error, reporter(args.json));
        const written = await atomicWrite(paths.config, config.value, 0o600);
        if (written.isErr())
          fail(
            new ConfigValidationError({
              issues: [paths.config],
              message: 'Could not write configuration.',
            }),
            reporter(args.json),
          );
        const configured = await loadConfig(paths.config);
        if (configured.isErr()) fail(configured.error, reporter(args.json));
        const doctor = await runDoctor({
          config: configured.value,
          credentials: store,
          spotify,
          stateDir: paths.stateDir,
        });
        if (doctor.isErr()) fail(doctor.error, reporter(args.json));
        for (const check of doctor.value.checks) {
          if (check.status === 'ok') prompts.log.success(check.message);
          else prompts.log.warn(check.message);
        }
        const plan = await buildRemotePlaylistPlan(spotify, configured.value);
        if (plan.isErr()) fail(plan.error, reporter(args.json));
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
          if (firstSync.isErr()) fail(firstSync.error, reporter(args.json));
          prompts.log.success(`First sync ${firstSync.value.status}.`);
        }
        prompts.outro(`Configuration written to ${paths.config}.`);
      },
    }),
    auth: defineCommand({
      meta: { name: 'auth', description: 'Authorize Spotify using a local PKCE callback.' },
      args: {
        ...common,
        hosted: {
          type: 'boolean' as const,
          description: 'Use the configured management UI authorization flow',
        },
      },
      async run({ args }) {
        const output = reporter(args.json);
        const paths = discoverPaths({
          ...(args.config === undefined ? {} : { config: args.config }),
        });
        const config = await loadConfig(paths.config);
        if (config.isErr()) fail(config.error, output);
        if (args.hosted) {
          const url = config.value.web.externalUrl;
          if (url === undefined)
            fail(
              new ConfigValidationError({
                issues: ['web.externalUrl'],
                message: 'Hosted authorization requires web.externalUrl in the configuration.',
              }),
              output,
            );
          output.info(`Open ${url} and choose “Renew Spotify authorization”.`);
          output.event({ version: 1, status: 'hosted-authorization', managementUrl: url });
          return;
        }
        const result = await authorizeLoopback({
          clientId: config.value.spotify.clientId,
          store: new FileCredentialStore(`${paths.stateDir}/credentials.json`),
          onAuthorizationUrl: (url) =>
            output.info(`Open this URL if your browser did not open:\n${url}`),
        });
        if (result.isErr()) fail(result.error, output);
        const cleared = await new AuthRequiredMarker(paths.stateDir).clear();
        if (cleared.isErr()) fail(cleared.error, output);
        output.success(
          `Spotify authorization saved for ${result.value.spotifyUserId ?? 'the current user'}.`,
        );
        output.event({
          version: 1,
          status: 'authorized',
          spotifyUserId: result.value.spotifyUserId ?? null,
        });
      },
    }),
    plan: defineCommand({
      meta: { name: 'plan', description: 'Preview a playlist update.' },
      args: { ...common, explain: { type: 'boolean' as const, description: 'Include exclusions' } },
      async run({ args }) {
        const output = reporter(args.json);
        const loadedResult = await app(args.config);
        if (loadedResult.isErr()) fail(loadedResult.error, output);
        const loaded = loadedResult.value;
        const plan = await buildRemotePlaylistPlan(loaded.spotify, loaded.config);
        if (plan.isErr()) {
          const persisted = await persistAuthRequired(loaded.paths.stateDir, plan.error);
          if (persisted.isErr()) fail(persisted.error, output);
          fail(plan.error, output);
        }
        output.event({
          version: 1,
          status: 'planned',
          desired: plan.value.desired.length,
          added: plan.value.added.length,
          removed: plan.value.removed.length,
          ...(args.explain ? { excluded: plan.value.excluded } : {}),
        });
      },
    }),
    sync: defineCommand({
      meta: { name: 'sync', description: 'Apply the safe playlist plan.' },
      args: {
        ...common,
        'dry-run': { type: 'boolean' as const, description: 'Plan and validate without mutation' },
      },
      async run({ args }) {
        const output = reporter(args.json);
        const loadedResult = await app(args.config);
        if (loadedResult.isErr()) fail(loadedResult.error, output);
        const loaded = loadedResult.value;
        const lock = new SyncLock(loaded.paths.runtimeDir);
        const acquired = await lock.acquire('cli');
        if (acquired.isErr()) fail(acquired.error, output);
        const status = new StatusStore(loaded.paths.stateDir);
        const marker = new AuthRequiredMarker(loaded.paths.stateDir);
        const markerPresent = await marker.exists();
        if (markerPresent.isErr()) {
          await acquired.value();
          fail(markerPresent.error, output);
        }
        if (markerPresent.value) {
          const error = new AuthRequiredError({
            message: 'Spotify authorization is required. Run spotauto auth.',
            reason: 'auth-required-marker',
          });
          const persisted = await status.write({
            version: 1,
            status: 'auth-required',
            message: error.message,
            reason: error.reason,
            errorTag: error._tag,
            completedAt: new Date().toISOString(),
          });
          await acquired.value();
          if (persisted.isErr()) fail(persisted.error, output);
          fail(error, output);
        }
        const running = await status.write({
          version: 1,
          status: 'running',
          message: 'Synchronization is running',
          startedAt: new Date().toISOString(),
        });
        if (running.isErr()) {
          await acquired.value();
          fail(running.error, output);
        }
        try {
          const result = await synchronize(loaded.spotify, loaded.config, args['dry-run']);
          if (result.isErr()) {
            if (result.error._tag === 'AuthRequiredError') {
              const marked = await marker.create(result.error.reason);
              if (marked.isErr()) fail(marked.error, output);
            }
            const persisted = await status.write({
              version: 1,
              status: result.error._tag === 'AuthRequiredError' ? 'auth-required' : 'failed',
              message: result.error.message,
              ...(result.error._tag === 'AuthRequiredError' ? { reason: result.error.reason } : {}),
              errorTag: result.error._tag,
              completedAt: new Date().toISOString(),
            });
            if (persisted.isErr()) fail(persisted.error, output);
            fail(result.error, output);
          }
          const cleared = await marker.clear();
          if (cleared.isErr()) fail(cleared.error, output);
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
          if (persisted.isErr()) fail(persisted.error, output);
          output.event({ version: 1, ...result.value });
        } finally {
          await acquired.value();
        }
      },
    }),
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
        const output = reporter(args.json);
        const loadedResult = await app(args.config);
        if (loadedResult.isErr()) fail(loadedResult.error, output);
        const loaded = loadedResult.value;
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
    notify: defineCommand({
      meta: { name: 'notify', description: 'Send a deduplicated notification for the latest run.' },
      args: {
        ...common,
        source: { type: 'string' as const, description: 'Failed service or trigger source' },
      },
      async run({ args }) {
        const output = reporter(args.json);
        const loadedResult = await app(args.config);
        if (loadedResult.isErr()) fail(loadedResult.error, output);
        const loaded = loadedResult.value;
        if (!loaded.config.notifications.enabled) {
          output.event({
            version: 1,
            status: 'nothing-to-send',
            message: 'Notifications are disabled.',
          });
          return;
        }
        const configuredWebhook = loaded.config.notifications.webhookCredential;
        let configuredWebhookValue: string | null = null;
        if (configuredWebhook !== undefined) {
          const credential = await readCredentialValue(configuredWebhook);
          if (credential.isErr()) fail(credential.error, output);
          configuredWebhookValue = credential.value;
        }
        const webhook = configuredWebhookValue ?? process.env['SPOTAUTO_NOTIFICATION_WEBHOOK'];
        if (webhook === undefined || webhook === '') {
          output.error('Notifications are enabled but SPOTAUTO_NOTIFICATION_WEBHOOK is not set.');
          process.exitCode = 1;
          return;
        }
        const result = await notifyFromStatus({
          config: loaded.config,
          statusStore: new StatusStore(loaded.paths.stateDir),
          stateStore: NotificationStateStore.inStateDirectory(loaded.paths.stateDir),
          notifier: new WebhookNotifier(webhook),
        });
        if (result.isErr()) fail(result.error, output);
        output.event({
          version: 1,
          ...result.value,
          ...(args.source === undefined ? {} : { source: args.source }),
        });
      },
    }),
    'migrate-env': defineCommand({
      meta: {
        name: 'migrate-env',
        description: 'Write versioned YAML from legacy Go-project environment variables.',
      },
      args: {
        ...common,
        output: { type: 'string' as const, description: 'Destination config.yaml path' },
      },
      async run({ args }) {
        const output = reporter(args.json);
        const migrated = migrateEnvironment({
          SPOTIFY_ID: process.env['SPOTIFY_ID'],
          SPOTIFY_SHOWS: process.env['SPOTIFY_SHOWS'],
          SPOTIFY_PLAYLIST_ID: process.env['SPOTIFY_PLAYLIST_ID'],
        });
        if (migrated.isErr()) fail(migrated.error, output);
        const paths = discoverPaths({
          ...(args.output === undefined ? {} : { config: args.output }),
        });
        const written = await atomicWrite(paths.config, migrated.value, 0o600);
        if (written.isErr())
          fail(
            new ConfigValidationError({
              issues: [paths.config],
              message: 'Could not write migrated configuration.',
            }),
            output,
          );
        output.success(
          `Wrote ${paths.config}. Reauthorize with spotauto auth; the old client secret was intentionally not migrated.`,
        );
        output.event({ version: 1, status: 'migrated', configPath: paths.config });
      },
    }),
    doctor: defineCommand({
      meta: { name: 'doctor', description: 'Validate configuration and Spotify access.' },
      args: common,
      async run({ args }) {
        const output = reporter(args.json);
        const loadedResult = await app(args.config);
        if (loadedResult.isErr()) fail(loadedResult.error, output);
        const loaded = loadedResult.value;
        const report = await runDoctor({
          config: loaded.config,
          credentials: loaded.store,
          spotify: loaded.spotify,
          stateDir: loaded.paths.stateDir,
        });
        if (report.isErr()) {
          const persisted = await persistAuthRequired(loaded.paths.stateDir, report.error);
          if (persisted.isErr()) fail(persisted.error, output);
          fail(report.error, output);
        }
        for (const check of report.value.checks) {
          if (check.status === 'ok') output.success(check.message);
          else output.warn(check.message);
        }
        output.event(report.value);
      },
    }),
    logout: defineCommand({
      meta: { name: 'logout', description: 'Remove local Spotify credentials.' },
      args: common,
      async run({ args }) {
        const paths = discoverPaths({
          ...(args.config === undefined ? {} : { config: args.config }),
        });
        const removed = await new FileCredentialStore(
          `${paths.stateDir}/credentials.json`,
        ).remove();
        if (removed.isErr()) fail(removed.error, reporter(args.json));
        const marked = await new AuthRequiredMarker(paths.stateDir).create('logged out');
        if (marked.isErr()) fail(marked.error, reporter(args.json));
        reporter(args.json).success('Local Spotify credentials removed.');
      },
    }),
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
