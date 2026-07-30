import { exists } from 'node:fs/promises';

import { Result, type Result as ResultType } from 'better-result';

import { ConfigNotFoundError, ConfigParseError, type AppError } from '../shared/errors';
import { migrateConfig } from './migrate';
import { type ConfigV1 } from './schema';

export async function loadConfig(path: string): Promise<ResultType<ConfigV1, AppError>> {
  if (!(await exists(path))) {
    return Result.err(
      new ConfigNotFoundError({ message: `Configuration not found: ${path}`, searched: [path] }),
    );
  }
  const parsed = await Result.tryPromise({
    try: async () => Bun.YAML.parse(await Bun.file(path).text()),
    catch: () =>
      new ConfigParseError({ message: `Could not parse YAML configuration: ${path}`, path }),
  });
  return parsed.andThen(migrateConfig);
}
