import { defineCommand } from 'citty';

import { SyncCoordinator } from '../../app/sync-coordinator';
import { buildSyncEvent, reportSyncResult } from '../../output/plan-report';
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
    const result = await new SyncCoordinator({
      config: loaded.config,
      spotify: loaded.spotify,
      stateDir: loaded.paths.stateDir,
      runtimeDir: loaded.paths.runtimeDir,
    }).run({
      source: 'cli',
      dryRun,
      ...(args.verbose === true ? { onProgress: (message) => output.info(message) } : {}),
    });
    if (result.isErr()) fail(result.error, output);
    if (!args.json) reportSyncResult(output, result.value, reportOptions);
    output.event(buildSyncEvent(result.value, reportOptions));
  },
});
