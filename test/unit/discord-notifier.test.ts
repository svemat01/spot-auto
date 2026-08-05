import { expect, test } from 'bun:test';

import { discordComponentsV2Payload } from '../../src/notifications/discord-notifier';

test('renders a Discord Components V2 notification without allowing mentions', () => {
  expect(
    discordComponentsV2Payload({
      title: 'Spotauto sync failed',
      summary: '@everyone Spotify is unavailable',
      facts: [
        ['Request', 'PUT /playlists/abc'],
        ['HTTP status', '400'],
      ],
      action: 'Check the request details above, then retry.',
      fingerprint: 'failed:SpotifyNetworkError',
    }),
  ).toEqual({
    flags: 32768,
    allowed_mentions: { parse: [] },
    components: [
      {
        type: 17,
        accent_color: 0xed4245,
        components: [
          { type: 10, content: '## Spotauto sync failed' },
          { type: 14, divider: true, spacing: 1 },
          { type: 10, content: '@everyone Spotify is unavailable' },
          { type: 10, content: '**Request:** PUT /playlists/abc\n**HTTP status:** 400' },
          { type: 10, content: '**Next:** Check the request details above, then retry.' },
        ],
      },
    ],
  });
});
