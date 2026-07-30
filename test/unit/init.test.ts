import { expect, test } from 'bun:test';

import { renderInitialConfig } from '../../src/app/init';

test('renders a safe default initial configuration', () => {
  const config = renderInitialConfig({
    clientId: 'client',
    playlistId: 'playlist',
    shows: [{ source: 'show', take: 5, scanLimit: 50 }],
    strategy: 'round-robin',
    skipFullyPlayed: true,
  }).unwrap();
  expect(config).toContain('maxRemovalRatio: 0.8');
  expect(config).toContain('source: show');
});
