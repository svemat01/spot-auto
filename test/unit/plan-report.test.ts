import { describe, expect, test } from 'bun:test';

import type { PlaylistPlan } from '../../src/playlist/types';
import { createColorizer } from '../../src/output/colors';
import { HumanReporter } from '../../src/output/reporter';
import { reportPlaylistPlan } from '../../src/output/plan-report';

const episode = (
  uri: string,
  title: string,
  showIndex = 0,
  nickname?: string,
): PlaylistPlan['added'][number] => ({
  uri: `spotify:episode:${uri}` as PlaylistPlan['added'][number]['uri'],
  showId: '0123456789abcdefghijkl' as PlaylistPlan['added'][number]['showId'],
  showIndex,
  title,
  ...(nickname === undefined ? {} : { nickname }),
  releaseDate: '2026-07-01',
  playback: 'unplayed',
  available: true,
  priority: 'normal',
});

function captureReport(
  plan: PlaylistPlan,
  options: { verbose?: boolean; explain?: boolean } = {},
) {
  const lines: string[] = [];
  const output = new HumanReporter(false);
  output.info = (message) => lines.push(message);
  output.warn = (message) => lines.push(`! ${message}`);
  output.success = (message) => lines.push(`✓ ${message}`);
  reportPlaylistPlan(output, plan, {
    verbose: options.verbose ?? false,
    explain: options.explain ?? false,
    colorize: createColorizer(false),
  });
  return lines;
}

describe('plan reporting', () => {
  test('lists added and removed episodes in human output', () => {
    const plan: PlaylistPlan = {
      current: [
        { uri: 'spotify:episode:old-one' as never, title: 'Old one' },
        { uri: 'spotify:episode:old-two' as never, title: 'Old two' },
      ],
      desired: [episode('new-one', 'New one'), episode('new-two', 'New two')],
      added: [episode('new-one', 'New one'), episode('new-two', 'New two')],
      removed: [
        { uri: 'spotify:episode:old-one' as never, title: 'Old one' },
        { uri: 'spotify:episode:old-two' as never, title: 'Old two' },
      ],
      retained: [],
      excluded: [],
      warnings: [],
    };
    const lines = captureReport(plan);
    expect(lines.some((line) => line.includes('Removing 2 episodes:'))).toBe(true);
    expect(lines.some((line) => line.includes('- Old one'))).toBe(true);
    expect(lines.some((line) => line.includes('+ New one'))).toBe(true);
  });

  test('includes podcast nicknames when available', () => {
    const plan: PlaylistPlan = {
      current: [{ uri: 'spotify:episode:old' as never, title: 'Old ep', nickname: 'Daily News' }],
      desired: [episode('new', 'New ep', 0, 'Tech Talk')],
      added: [episode('new', 'New ep', 0, 'Tech Talk')],
      removed: [{ uri: 'spotify:episode:old' as never, title: 'Old ep', nickname: 'Daily News' }],
      retained: [],
      excluded: [],
      warnings: [],
    };
    const lines = captureReport(plan);
    expect(lines.some((line) => line.includes('Old ep · Daily News'))).toBe(true);
    expect(lines.some((line) => line.includes('Tech Talk'))).toBe(true);
  });

  test('reports no-op plans clearly', () => {
    const kept = episode('kept', 'Kept episode');
    const plan: PlaylistPlan = {
      current: [{ uri: kept.uri }],
      desired: [kept],
      added: [],
      removed: [],
      retained: [kept],
      excluded: [],
      warnings: [],
    };
    const lines = captureReport(plan);
    expect(lines.some((line) => line.includes('✓ Playlist already matches'))).toBe(true);
  });
});
