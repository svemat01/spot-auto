import { defineCommand } from 'citty';

import { persistAuthRequired } from '../../app/auth-failure';
import { buildRemotePlaylistPlan } from '../../app/plan';
import { common, fail, loadApp, reporter, reportVerbose } from '../context';

export const planCommand = defineCommand({
  meta: { name: 'plan', description: 'Preview a playlist update.' },
  args: { ...common, explain: { type: 'boolean' as const, description: 'Include exclusions' } },
  async run({ args }) {
    const output = reporter(args.json, args.quiet);
    const loadedResult = await loadApp(args.config);
    if (loadedResult.isErr()) fail(loadedResult.error, output);
    const loaded = loadedResult.value;
    reportVerbose(args.verbose, output, `Using configuration path: ${loaded.paths.config}`);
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
});
