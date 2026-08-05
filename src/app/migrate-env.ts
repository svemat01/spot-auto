import { Result, type Result as ResultType } from 'better-result';

import { ConfigValidationError } from '../shared/errors';

export type LegacyEnvironment = {
  SPOTIFY_ID?: string | undefined;
  SPOTIFY_SHOWS?: string | undefined;
  SPOTIFY_PLAYLIST_ID?: string | undefined;
};

export function migrateEnvironment(
  input: LegacyEnvironment,
): ResultType<string, ConfigValidationError> {
  if (input.SPOTIFY_ID === undefined || input.SPOTIFY_ID.trim() === '')
    return Result.err(
      new ConfigValidationError({
        issues: ['SPOTIFY_ID'],
        message: 'SPOTIFY_ID is required to generate config.yaml.',
      }),
    );
  if (input.SPOTIFY_PLAYLIST_ID === undefined || input.SPOTIFY_PLAYLIST_ID.trim() === '')
    return Result.err(
      new ConfigValidationError({
        issues: ['SPOTIFY_PLAYLIST_ID'],
        message: 'SPOTIFY_PLAYLIST_ID is required to generate config.yaml.',
      }),
    );
  const shows = (input.SPOTIFY_SHOWS ?? '')
    .split(',')
    .filter(Boolean)
    .map((item) => item.trim().split(':'));
  if (
    shows.length === 0 ||
    shows.some(([show, take]) => show === undefined || !/^[1-9][0-9]*$/.test(take ?? ''))
  )
    return Result.err(
      new ConfigValidationError({
        issues: ['SPOTIFY_SHOWS'],
        message: 'SPOTIFY_SHOWS must use ShowID:take entries separated by commas.',
      }),
    );
  return Result.ok(`version: 2

spotify:
  clientId: ${input.SPOTIFY_ID.trim()}

playlist:
  id: ${input.SPOTIFY_PLAYLIST_ID.trim()}
  maxItems: 50
  ordering:
    sequence: { mode: smooth-weighted-fair, direction: newest-first }
    maxConsecutiveSameShow: 1
  allowEmpty: false
  exclusive: true
  maxRemovalRatio: 0.8
  updateDescription: true

shows:
${shows
  .map(
    ([show, take], index) => `  - key: show-${index + 1}
    source: ${show}
    scanLimit: 50
    allocation:
      target: ${take}
      max: ${take}
      weight: 1
    eligibility: {}`,
  )
  .join('\n')}

notifications:
  enabled: false

web:
  enabled: false
`);
}
