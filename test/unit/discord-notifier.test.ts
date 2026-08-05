import { expect, test } from 'bun:test';

import { discordComponentsV2Payload } from '../../src/notifications/discord-notifier';

test('renders a Discord Components V2 notification without allowing mentions', () => {
  expect(
    discordComponentsV2Payload({
      title: 'Spotauto sync failed',
      message: '@everyone Spotify is unavailable',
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
        ],
      },
    ],
  });
});
