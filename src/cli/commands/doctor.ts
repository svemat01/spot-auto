import { defineCommand } from 'citty';

import { persistAuthRequired } from '../../app/auth-failure';
import { runDoctor } from '../../app/doctor';
import { common, fail, loadApp, reporter, reportVerbose } from '../context';

export const doctorCommand = defineCommand({
  meta: { name: 'doctor', description: 'Validate configuration and Spotify access.' },
  args: common,
  async run({ args }) {
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    const loadedResult = await loadApp(args.config);
    if (loadedResult.isErr()) fail(loadedResult.error, output);
    const loaded = loadedResult.value;
    reportVerbose(args.verbose, output, `Using configuration path: ${loaded.paths.config}`);
    const report = await runDoctor({
      config: loaded.config,
      credentials: loaded.store,
      spotify: loaded.spotify,
      stateDir: loaded.paths.stateDir,
      configPath: loaded.paths.config,
      runtimeDir: loaded.paths.runtimeDir,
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
    if (!args.json) {
      output.info(
        `Doctor summary: ${report.value.status} (${report.value.checks.length} checks for ${report.value.spotifyUserId}).`,
      );
    }
    output.event(report.value);
  },
});
