import { describe, expect, test } from 'bun:test';

import { createColorizer } from '../../src/output/colors';
import {
  buildPlanEvent,
  buildSyncEvent,
  reportPlaylistPlan,
  reportSyncResult,
} from '../../src/output/plan-report';
import { HumanReporter } from '../../src/output/reporter';
import type { PlaylistPlan } from '../../src/playlist/types';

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

function captureReport(plan: PlaylistPlan, options: { verbose?: boolean; explain?: boolean } = {}) {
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

  test('renders detailed safety, exclusions, moves, and sync events', () => {
    const retained = episode('kept', 'Kept', 0, 'Show');
    const excluded = { ...episode('old', 'Old', 0, 'Show'), reason: 'playlist-capacity' as const };
    const plan: PlaylistPlan = {
      current: [{ uri: retained.uri, title: 'Kept', nickname: 'Show' }],
      desired: [retained, episode('new', 'New', 0, 'Show')],
      added: [episode('new', 'New', 0, 'Show')],
      removed: [{ uri: 'spotify:episode:removed', title: 'Removed', nickname: 'Show' }],
      retained: [retained],
      moved: [{ uri: retained.uri, from: 4, to: 0 }],
      excluded: [excluded],
      warnings: [{ code: 'scan-limit', message: 'Scan limited' }],
      safety: { status: 'blocked', reason: 'excessive-churn', message: 'Too much churn' },
    };
    const lines = captureReport(plan, { verbose: true, explain: true });
    expect(lines.join('\n')).toContain('will be reordered');
    expect(lines.join('\n')).toContain('Too much churn');
    expect(lines.join('\n')).toContain('playlist capacity');
    const event = buildPlanEvent(plan, { verbose: true, explain: true });
    expect(event.safety).toEqual(plan.safety);
    expect('desiredOrder' in event && event.desiredOrder).toHaveLength(2);

    const outputLines: string[] = [];
    const output = new HumanReporter(false);
    output.info = (message) => outputLines.push(message);
    output.warn = (message) => outputLines.push(message);
    output.success = (message) => outputLines.push(message);
    const sync = {
      status: 'would-update' as const,
      playlistId: 'playlist',
      previousCount: 1,
      currentCount: 2,
      added: 1,
      removed: 1,
      retained: 1,
      moved: 1,
      snapshotId: 'snapshot',
      addedEpisodes: plan.added,
      removedEpisodes: plan.removed,
      retainedEpisodes: plan.retained,
      desiredOrder: plan.desired,
      excluded: plan.excluded,
      warnings: plan.warnings,
    };
    reportSyncResult(output, sync, {
      verbose: true,
      explain: true,
      dryRun: true,
      colorize: createColorizer(false),
    });
    expect(outputLines.join('\n')).toContain('would be updated');
    expect(buildSyncEvent(sync, { verbose: true, explain: true, dryRun: true }).dryRun).toBe(true);
  });
});
