import { defineCommand } from 'citty';

import { migrateEnvironment } from '../../app/migrate-env';
import { discoverPaths } from '../../config/paths';
import { atomicWrite } from '../../shared/atomic-write';
import { ConfigValidationError } from '../../shared/errors';
import { common, fail, reporter } from '../context';

export const migrateEnvCommand = defineCommand({
  meta: {
    name: 'migrate-env',
    description: 'Write versioned YAML from legacy Go-project environment variables.',
  },
  args: {
    ...common,
    output: { type: 'string' as const, description: 'Destination config.yaml path' },
  },
  async run({ args }) {
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    const migrated = migrateEnvironment({
      SPOTIFY_ID: process.env['SPOTIFY_ID'],
      SPOTIFY_SHOWS: process.env['SPOTIFY_SHOWS'],
      SPOTIFY_PLAYLIST_ID: process.env['SPOTIFY_PLAYLIST_ID'],
    });
    if (migrated.isErr()) fail(migrated.error, output);
    const paths = discoverPaths({ ...(args.output === undefined ? {} : { config: args.output }) });
    const written = await atomicWrite(paths.config, migrated.value, 0o600);
    if (written.isErr()) {
      fail(
        new ConfigValidationError({
          issues: [paths.config],
          message: 'Could not write migrated configuration.',
        }),
        output,
      );
    }
    output.success(
      `Wrote ${paths.config}. Reauthorize with spotauto auth; the old client secret was intentionally not migrated.`,
    );
    output.event({ version: 1, status: 'migrated', configPath: paths.config });
  },
});
