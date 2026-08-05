import { expect, test } from 'bun:test';

import { errorReport } from '../../src/output/error-report';
import { SpotifyHttpError, SpotifyNetworkError } from '../../src/shared/errors';

test('turns structured Spotify errors into safe actionable diagnostics', () => {
  expect(
    errorReport(
      new SpotifyHttpError({
        message: 'Spotify HTTP 400 PUT /playlists/example: Bad request',
        method: 'PUT',
        path: '/playlists/example',
        status: 400,
        spotifyReason: 'INVALID_DESCRIPTION',
        requestId: 'request-123',
      }),
    ),
  ).toEqual({
    summary: 'Spotify HTTP 400 PUT /playlists/example: Bad request',
    facts: [
      ['Request', 'PUT /playlists/example'],
      ['HTTP status', '400'],
      ['Spotify reason', 'INVALID_DESCRIPTION'],
      ['Request ID', 'request-123'],
    ],
    action: 'Check the request details above, then retry.',
  });
});

test('keeps network request context that is useful for scheduled runs', () => {
  expect(
    errorReport(
      new SpotifyNetworkError({
        message: 'Spotify request failed or timed out',
        method: 'GET',
        path: '/me',
      }),
    ),
  ).toMatchObject({ facts: [['Request', 'GET /me']], action: expect.stringContaining('network') });
});
