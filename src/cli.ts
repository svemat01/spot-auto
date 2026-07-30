#!/usr/bin/env bun
import { defineCommand, runMain } from 'citty';

import { runDoctor } from './app/doctor';
import { buildRemotePlaylistPlan } from './app/plan';
import { synchronize } from './app/sync';
import { authorizeLoopback } from './auth/authenticate';
import { FileCredentialStore } from './auth/credential-store';
import { TokenManager } from './auth/token-manager';
import { loadConfig } from './config/load';
import { discoverPaths } from './config/paths';
import { AuthRequiredMarker } from './operations/auth-required-marker';
import { StatusStore } from './operations/status-store';
import { SyncLock } from './operations/sync-lock';
import { JsonReporter, HumanReporter, type Reporter } from './output/reporter';
import { exitCodeFor, type AppError } from './shared/errors';
import { SpotifyHttpClient } from './spotify/http-client';

const version = '0.1.0';
function reporter(json = false): Reporter {
  return json ? new JsonReporter() : new HumanReporter();
}
function fail(error: AppError, output: Reporter): never {
  output.error(error.message);
  output.event({ version: 1, status: 'failed', errorTag: error._tag, message: error.message });
  process.exitCode = exitCodeFor(error);
  throw error;
}
async function app(configPath: string | undefined) {
  const paths = discoverPaths({ ...(configPath === undefined ? {} : { config: configPath }) });
  const config = await loadConfig(paths.config);
  if (config.isErr()) return config;
  const store = new FileCredentialStore(`${paths.stateDir}/credentials.json`);
  return {
    config: config.value,
    paths,
    store,
    spotify: new SpotifyHttpClient(fetch, new TokenManager(config.value.spotify.clientId, store)),
  };
}
const common = {
  config: { type: 'string' as const, description: 'Path to config.yaml' },
  json: { type: 'boolean' as const, description: 'Emit stable JSON output' },
  'non-interactive': { type: 'boolean' as const, description: 'Never start OAuth or prompts' },
};
const root = defineCommand({
  meta: { name: 'spotauto', version, description: 'Maintain a Spotify podcast playlist.' },
  subCommands: {
    auth: defineCommand({
      meta: { name: 'auth', description: 'Authorize Spotify using a local PKCE callback.' },
      args: {
        ...common,
        hosted: {
          type: 'boolean' as const,
          description: 'Use the management UI authorization flow (not yet available)',
        },
      },
      async run({ args }) {
        const output = reporter(args.json);
        if (args.hosted) {
          output.error(
            'Hosted authorization is not implemented yet. Use spotauto auth without --hosted.',
          );
          process.exitCode = 1;
          return;
        }
        const paths = discoverPaths({
          ...(args.config === undefined ? {} : { config: args.config }),
        });
        const config = await loadConfig(paths.config);
        if (config.isErr()) fail(config.error, output);
        const result = await authorizeLoopback({
          clientId: config.value.spotify.clientId,
          store: new FileCredentialStore(`${paths.stateDir}/credentials.json`),
          onAuthorizationUrl: (url) =>
            output.info(`Open this URL if your browser did not open:\n${url}`),
        });
        if (result.isErr()) fail(result.error, output);
        await new AuthRequiredMarker(paths.stateDir).clear();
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
        const loaded = await app(args.config);
        if ('isErr' in loaded) {
          if (loaded.isErr()) fail(loaded.error, output);
          return;
        }
        const plan = await buildRemotePlaylistPlan(loaded.spotify, loaded.config);
        if (plan.isErr()) fail(plan.error, output);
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
        const loaded = await app(args.config);
        if ('isErr' in loaded) {
          if (loaded.isErr()) fail(loaded.error, output);
          return;
        }
        const lock = new SyncLock(loaded.paths.runtimeDir);
        const acquired = await lock.acquire('cli');
        if (acquired.isErr()) fail(acquired.error, output);
        const status = new StatusStore(loaded.paths.stateDir);
        await status.write({
          version: 1,
          status: 'running',
          message: 'Synchronization is running',
          startedAt: new Date().toISOString(),
        });
        try {
          const result = await synchronize(loaded.spotify, loaded.config, args['dry-run']);
          if (result.isErr()) {
            if (result.error._tag === 'AuthRequiredError')
              await new AuthRequiredMarker(loaded.paths.stateDir).create(result.error.reason);
            await status.write({
              version: 1,
              status: result.error._tag === 'AuthRequiredError' ? 'auth-required' : 'failed',
              message: result.error.message,
              errorTag: result.error._tag,
              completedAt: new Date().toISOString(),
            });
            fail(result.error, output);
          }
          await new AuthRequiredMarker(loaded.paths.stateDir).clear();
          await status.write({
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
          output.event({ version: 1, ...result.value });
        } finally {
          await acquired.value();
        }
      },
    }),
    doctor: defineCommand({
      meta: { name: 'doctor', description: 'Validate configuration and Spotify access.' },
      args: common,
      async run({ args }) {
        const output = reporter(args.json);
        const loaded = await app(args.config);
        if ('isErr' in loaded) {
          if (loaded.isErr()) fail(loaded.error, output);
          return;
        }
        const report = await runDoctor({
          config: loaded.config,
          credentials: loaded.store,
          spotify: loaded.spotify,
          stateDir: loaded.paths.stateDir,
        });
        if (report.isErr()) fail(report.error, output);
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
        await new AuthRequiredMarker(paths.stateDir).create('logged out');
        reporter(args.json).success('Local Spotify credentials removed.');
      },
    }),
  },
});
await runMain(root);
