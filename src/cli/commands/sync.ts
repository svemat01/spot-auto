import { defineCommand } from 'citty';

import { synchronize } from '../../app/sync';
import { AuthRequiredMarker } from '../../operations/auth-required-marker';
import { StatusStore } from '../../operations/status-store';
import { SyncLock } from '../../operations/sync-lock';
import { buildSyncEvent, reportSyncResult } from '../../output/plan-report';
import { AuthRequiredError } from '../../shared/errors';
import { common, fail, loadApp, reporter, reportVerbose, commandColorizer } from '../context';

export const syncCommand = defineCommand({
  meta: { name: 'sync', description: 'Apply the safe playlist plan.' },
  args: {
    ...common,
    'dry-run': { type: 'boolean' as const, description: 'Plan and validate without mutation' },
  },
  async run({ args }) {
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    const loadedResult = await loadApp(args.config);
    if (loadedResult.isErr()) fail(loadedResult.error, output);
    const loaded = loadedResult.value;
    const dryRun = args['dry-run'] === true;
    const reportOptions = {
      verbose: args.verbose === true,
      explain: false,
      config: loaded.config,
      dryRun,
      colorize: commandColorizer(args['no-color'] === true),
    };
    reportVerbose(
      args.verbose === true,
      output,
      `Using configuration path: ${loaded.paths.config}\nPlaylist: ${loaded.config.playlist.id} (${loaded.config.playlist.strategy}, max ${loaded.config.playlist.maxItems} items)`,
    );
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
      const result = await synchronize(loaded.spotify, loaded.config, {
        dryRun,
        ...(args.verbose === true ? { onProgress: (message) => output.info(message) } : {}),
      });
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
      if (!args.json) reportSyncResult(output, result.value, reportOptions);
      output.event(buildSyncEvent(result.value, reportOptions));
    } finally {
      await acquired.value();
    }
  },
});
