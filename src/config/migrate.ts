import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

import { ConfigMigrationError, ConfigValidationError } from '../shared/errors';
import { configSchema, type ConfigV1 } from './schema';

export function migrateConfig(
  input: unknown,
): ResultType<ConfigV1, ConfigMigrationError | ConfigValidationError> {
  if (typeof input !== 'object' || input === null || !('version' in input)) {
    return Result.err(
      new ConfigMigrationError({ message: 'Configuration must explicitly specify version: 1' }),
    );
  }
  if (input.version !== 1) {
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
        message: 'Configuration does not match version 1 schema',
      }),
    );
  }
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
