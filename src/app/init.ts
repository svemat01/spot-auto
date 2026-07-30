import { Result, type Result as ResultType } from 'better-result';

import { ConfigValidationError } from '../shared/errors';

export type InitInput = {
  clientId: string;
  playlistId: string;
  shows: readonly { source: string; take: number; scanLimit: number }[];
  strategy: 'grouped' | 'chronological' | 'oldest-first' | 'round-robin' | 'in-progress-first';
  skipFullyPlayed: boolean;
};
export function renderInitialConfig(input: InitInput): ResultType<string, ConfigValidationError> {
  if (input.clientId.trim() === '' || input.playlistId.trim() === '' || input.shows.length === 0)
    return Result.err(
      new ConfigValidationError({
        issues: ['init'],
        message: 'Client ID, playlist ID, and at least one show are required.',
      }),
    );
  return Result.ok(`version: 1

spotify:
  clientId: ${input.clientId.trim()}

playlist:
  id: ${input.playlistId.trim()}
  strategy: ${input.strategy}
  maxItems: 50
  skipFullyPlayed: ${input.skipFullyPlayed}
  inProgressFirst: true
  allowEmpty: false
  exclusive: true
  maxRemovalRatio: 0.8
  updateDescription: true

shows:
${input.shows
  .map(
    (show) => `  - source: ${show.source.trim()}
    take: ${show.take}
    scanLimit: ${show.scanLimit}
    priority: normal`,
  )
  .join('\n')}

notifications:
  enabled: false

web:
  enabled: false
`);
}
