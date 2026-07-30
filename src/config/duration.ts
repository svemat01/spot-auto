import { Result, type Result as ResultType } from 'better-result';

import { ConfigValidationError } from '../shared/errors';

const durationPattern = /^(?<amount>[1-9][0-9]*)(?<unit>s|m|h|d)$/;
const multipliers = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export function parseDuration(input: string): ResultType<number, ConfigValidationError> {
  const match = durationPattern.exec(input);
  if (match?.groups === undefined) {
    return Result.err(
      new ConfigValidationError({ issues: [input], message: `Invalid duration: ${input}` }),
    );
  }
  const unit = match.groups['unit'] as keyof typeof multipliers;
  return Result.ok(Number(match.groups['amount']) * multipliers[unit]);
}
