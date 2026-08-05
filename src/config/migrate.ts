import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

import { ConfigMigrationError, ConfigValidationError } from '../shared/errors';
import { configSchema, type Config } from './schema';

export function migrateConfig(
  input: unknown,
): ResultType<Config, ConfigMigrationError | ConfigValidationError> {
  if (typeof input !== 'object' || input === null || !('version' in input)) {
    return Result.err(
      new ConfigMigrationError({ message: 'Configuration must explicitly specify version: 2' }),
    );
  }
  if (input.version !== 2) {
    return Result.err(
      new ConfigMigrationError({
        message: `Unsupported configuration version: ${String(input.version)}`,
        version: input.version,
      }),
    );
  }
  const parsed = v.safeParse(configSchema, input);
  if (!parsed.success) {
    return Result.err(
      new ConfigValidationError({
        issues: parsed.issues.map(
          (issue) =>
            `${issue.path?.map((part) => String(part.key)).join('.') ?? 'config'}: ${issue.message}`,
        ),
        message: 'Configuration does not match version 2 schema',
      }),
    );
  }
  const invalidAllocation = parsed.output.shows.find(
    (show) =>
      show.allocation.min > show.allocation.target || show.allocation.target > show.allocation.max,
  );
  if (invalidAllocation !== undefined)
    return Result.err(
      new ConfigValidationError({
        issues: [
          `shows.${parsed.output.shows.indexOf(invalidAllocation)}.allocation: min must be <= target <= max`,
        ],
        message: 'Configuration has an invalid allocation range',
      }),
    );
  if (parsed.output.web.externalUrl !== undefined) {
    const externalUrl = new URL(parsed.output.web.externalUrl);
    const loopback =
      externalUrl.hostname === '127.0.0.1' ||
      externalUrl.hostname === 'localhost' ||
      externalUrl.hostname === '[::1]';
    if (externalUrl.protocol !== 'https:' && !loopback)
      return Result.err(
        new ConfigValidationError({
          issues: ['web.externalUrl: non-loopback management URLs must use HTTPS'],
          message: 'Configuration does not permit insecure external management URLs',
        }),
      );
  }
  return Result.ok(parsed.output);
}
