import { defineCommand } from 'citty';

import { persistAuthRequired } from '../../app/auth-failure';
import { buildRemotePlaylistPlan } from '../../app/plan';
import { buildPlanEvent, reportPlaylistPlan } from '../../output/plan-report';
import { common, fail, loadApp, reporter, reportVerbose, commandColorizer } from '../context';

export const planCommand = defineCommand({
  meta: { name: 'plan', description: 'Preview a playlist update.' },
  args: { ...common, explain: { type: 'boolean' as const, description: 'Include exclusions' } },
  async run({ args }) {
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    const loadedResult = await loadApp(args.config);
    if (loadedResult.isErr()) fail(loadedResult.error, output);
    const loaded = loadedResult.value;
    const reportOptions = {
      verbose: args.verbose === true,
      explain: args.explain === true,
      config: loaded.config,
      colorize: commandColorizer(args['no-color'] === true),
    };
    reportVerbose(
      args.verbose === true,
      output,
      `Using configuration path: ${loaded.paths.config}\nPlaylist: ${loaded.config.playlist.id} (${loaded.config.playlist.strategy}, max ${loaded.config.playlist.maxItems} items)`,
    );
    const plan = await buildRemotePlaylistPlan(loaded.spotify, loaded.config, {
      includeSafetyChecks: true,
      ...(args.verbose === true ? { onProgress: (message) => output.info(message) } : {}),
    });
    if (plan.isErr()) {
      const persisted = await persistAuthRequired(loaded.paths.stateDir, plan.error);
      if (persisted.isErr()) fail(persisted.error, output);
      fail(plan.error, output);
    }
    if (!args.json) reportPlaylistPlan(output, plan.value, reportOptions);
    output.event(buildPlanEvent(plan.value, reportOptions));
  },
});
