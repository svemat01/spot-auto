import { Result, type Result as ResultType } from 'better-result';

import { managedPlaylistDescription } from '../playlist/description';
import { ConfigValidationError, type AppError } from '../shared/errors';
import { parsePlaylistId } from '../spotify/ids';
import type { SpotifyClient } from '../spotify/types';

export type InitInput = {
  clientId: string;
  playlistId: string;
  shows: readonly { source: string; target: number; scanLimit: number; nickname?: string }[];
  excludeCompleted: boolean;
  web?: {
    externalUrl: string;
    managementTokenCredential: string;
  };
};

export type InitialPlaylistChoice =
  | { kind: 'adopt'; source: string }
  | { kind: 'create'; name: string };

export async function resolveInitialPlaylist(
  spotify: SpotifyClient,
  choice: InitialPlaylistChoice,
): Promise<ResultType<string, AppError>> {
  if (choice.kind === 'adopt') return parsePlaylistId(choice.source).map((id) => id as string);
  if (choice.name.trim() === '')
    return Result.err(
      new ConfigValidationError({
        issues: ['playlist name'],
        message: 'A name is required for a dedicated playlist.',
      }),
    );
  const playlist = await spotify.createPlaylist({
    name: choice.name.trim(),
    description: managedPlaylistDescription,
    public: false,
  });
  return playlist.map((value) => value.id as string);
}

export function renderInitialConfig(input: InitInput): ResultType<string, ConfigValidationError> {
  if (input.clientId.trim() === '' || input.playlistId.trim() === '' || input.shows.length === 0)
    return Result.err(
      new ConfigValidationError({
        issues: ['init'],
        message: 'Client ID, playlist ID, and at least one show are required.',
      }),
    );
  const web =
    input.web === undefined
      ? 'web:\n  enabled: false\n'
      : `web:
  enabled: true
  externalUrl: ${input.web.externalUrl.trim()}
  managementTokenCredential: ${input.web.managementTokenCredential.trim()}
`;
  return Result.ok(`version: 2

spotify:
  clientId: ${input.clientId.trim()}

playlist:
  id: ${input.playlistId.trim()}
  maxItems: 50
  ordering:
    sequence: { mode: smooth-weighted-fair, direction: newest-first }
    maxConsecutiveSameShow: 1
    minimizeMoves: true
    preserveInProgressPosition: true
  allowEmpty: false
  exclusive: true
  maxRemovalRatio: 0.8
  updateDescription: true

shows:
${input.shows
  .map((show) => {
    const nickname =
      show.nickname === undefined || show.nickname.trim() === ''
        ? ''
        : `    nickname: ${JSON.stringify(show.nickname.trim())}\n`;
    return `  - key: show-${input.shows.indexOf(show) + 1}
    source: ${show.source.trim()}
${nickname}    scanLimit: ${show.scanLimit}
    allocation:
      target: ${show.target}
      max: ${show.target}
      weight: 1
    eligibility:
      includePlayed: ${!input.excludeCompleted}`;
  })
  .join('\n')}

notifications:
  enabled: false

${web}
`);
}
