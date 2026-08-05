import type { SyncResult } from '../app/sync';
import type { ConfigV1 } from '../config/schema';
import type { PlaylistEntry, PlannedEpisode, PlaylistPlan } from '../playlist/types';
import { createColorizer, type Colorizer } from './colors';
import type { Reporter } from './reporter';

export type PlanReportOptions = {
  verbose: boolean;
  explain: boolean;
  config?: ConfigV1;
  colorize?: Colorizer;
};

export type EpisodeSummary = {
  uri: string;
  title?: string;
  nickname?: string;
  showName?: string;
  releaseDate?: string;
  playback?: PlannedEpisode['playback'];
  showIndex?: number;
};

function colorize(
  options: PlanReportOptions,
  text: string,
  style: Parameters<Colorizer>[1],
): string {
  const color = options.colorize ?? createColorizer(false);
  return color(text, style);
}

function plannedEpisodeSummary(episode: PlannedEpisode): EpisodeSummary {
  return {
    uri: episode.uri,
    title: episode.title,
    ...(episode.nickname === undefined ? {} : { nickname: episode.nickname }),
    ...(episode.showName === undefined ? {} : { showName: episode.showName }),
    releaseDate: episode.releaseDate,
    playback: episode.playback,
    showIndex: episode.showIndex,
  };
}

function playlistEntrySummary(entry: PlaylistEntry): EpisodeSummary {
  return {
    uri: entry.uri,
    ...(entry.title === undefined ? {} : { title: entry.title }),
    ...(entry.nickname === undefined ? {} : { nickname: entry.nickname }),
    ...(entry.showName === undefined ? {} : { showName: entry.showName }),
  };
}

function showLabel(episode: PlannedEpisode, config?: ConfigV1): string {
  if (episode.nickname !== undefined) return episode.nickname;
  const configNickname = config?.shows[episode.showIndex]?.nickname;
  if (configNickname !== undefined) return configNickname;
  if (episode.showName !== undefined) return episode.showName;
  if (config === undefined) return `show ${episode.showIndex + 1}`;
  const show = config.shows[episode.showIndex];
  return show?.key ?? show?.source ?? `show ${episode.showIndex + 1}`;
}

function episodeTitle(entry: { uri: string; title?: string }): string {
  return entry.title ?? entry.uri;
}

function removedEntryLabel(entry: PlaylistEntry): string {
  const title = episodeTitle(entry);
  const show = entry.nickname ?? entry.showName;
  return show === undefined ? title : `${title} · ${show}`;
}

function plannedEpisodeDetail(episode: PlannedEpisode, options: PlanReportOptions): string {
  const meta = colorize(
    options,
    `${episode.releaseDate}, ${episode.playback}, ${showLabel(episode, options.config)}`,
    'muted',
  );
  const decision =
    !options.explain || episode.trace === undefined
      ? ''
      : ` [tier=${episode.trace.tier}; source=${episode.trace.sourceRank + 1}; slot=${episode.trace.allocation.slot}/${episode.trace.allocation.target}; ${episode.trace.reasons.join('; ')}]`;
  return `${colorize(options, episodeTitle(episode), 'heading')} (${meta})${colorize(options, decision, 'muted')}`;
}

function exclusionReasonLabel(reason: string): string {
  return reason.replaceAll('-', ' ');
}

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function reportPlaylistPlan(
  output: Reporter,
  plan: PlaylistPlan,
  options: PlanReportOptions,
): void {
  const moved = plan.moved ?? [];
  const changed = plan.added.length > 0 || plan.removed.length > 0 || moved.length > 0;
  output.info(
    colorize(
      options,
      `Playlist plan: ${countLabel(plan.desired.length, 'episode')} planned (${plan.current.length} current, +${plan.added.length} / -${plan.removed.length}, ${plan.retained.length} kept)`,
      'info',
    ),
  );

  if (!changed) {
    output.success('Playlist already matches the plan. No changes needed.');
  } else {
    if (plan.removed.length > 0) {
      output.info(
        colorize(options, `Removing ${countLabel(plan.removed.length, 'episode')}:`, 'heading'),
      );
      for (const entry of plan.removed)
        output.info(
          `  ${colorize(options, '-', 'remove')} ${colorize(options, removedEntryLabel(entry), 'remove')}`,
        );
    }
    if (plan.added.length > 0) {
      output.info(
        colorize(options, `Adding ${countLabel(plan.added.length, 'episode')}:`, 'heading'),
      );
      for (const episode of plan.added)
        output.info(`  ${colorize(options, '+', 'add')} ${plannedEpisodeDetail(episode, options)}`);
    }
    if (plan.retained.length > 0)
      output.info(
        colorize(
          options,
          `Keeping ${countLabel(plan.retained.length, 'episode')} unchanged.`,
          'keep',
        ),
      );
    if (moved.length > 0)
      output.info(
        colorize(options, `${countLabel(moved.length, 'episode')} will be reordered.`, 'info'),
      );
  }

  for (const warning of plan.warnings) output.warn(warning.message);
  if (plan.safety?.status === 'safe')
    output.info(colorize(options, 'Safety: plan is safe to apply.', 'keep'));
  else if (plan.safety?.status === 'blocked') output.warn(`Safety: ${plan.safety.message}`);

  if (options.explain && plan.desired.length > 0) {
    output.info(colorize(options, 'Decisions:', 'heading'));
    for (const episode of plan.desired) {
      const decision = episode.trace;
      output.info(
        `  ${episodeTitle(episode)}: ${decision === undefined ? 'no trace available' : `tier=${decision.tier}; source=${decision.sourceRank + 1}; slot=${decision.allocation.slot}/${decision.allocation.target}; ${decision.reasons.join('; ')}`}`,
      );
    }
  }

  if (options.explain && plan.excluded.length > 0) {
    output.info(
      colorize(options, `Excluded ${countLabel(plan.excluded.length, 'episode')}:`, 'heading'),
    );
    for (const episode of plan.excluded)
      output.info(
        `  ${colorize(options, '·', 'exclude')} ${colorize(options, episodeTitle(episode), 'exclude')} (${colorize(options, exclusionReasonLabel(episode.reason), 'muted')}, ${showLabel(episode, options.config)})`,
      );
  }

  if (options.verbose) {
    if (plan.desired.length > 0) {
      output.info(colorize(options, 'Planned order:', 'heading'));
      for (const [index, episode] of plan.desired.entries())
        output.info(
          `  ${colorize(options, `${index + 1}.`, 'muted')} ${plannedEpisodeDetail(episode, options)}`,
        );
    }
    if (plan.retained.length > 0) {
      output.info(colorize(options, 'Retained episodes:', 'heading'));
      for (const episode of plan.retained)
        output.info(
          `  ${colorize(options, '=', 'keep')} ${plannedEpisodeDetail(episode, options)}`,
        );
    }
    if (!options.explain && plan.excluded.length > 0) {
      output.info(
        colorize(options, `Excluded ${countLabel(plan.excluded.length, 'episode')}:`, 'heading'),
      );
      for (const episode of plan.excluded)
        output.info(
          `  ${colorize(options, '·', 'exclude')} ${colorize(options, episodeTitle(episode), 'exclude')} (${colorize(options, exclusionReasonLabel(episode.reason), 'muted')}, ${showLabel(episode, options.config)})`,
        );
    }
  }
}

export function reportSyncResult(
  output: Reporter,
  result: SyncResult,
  options: PlanReportOptions & { dryRun: boolean },
): void {
  if (options.dryRun)
    output.info(
      colorize(options, 'Dry run: validated the plan without changing the playlist.', 'info'),
    );

  if (result.removedEpisodes.length > 0) {
    output.info(
      colorize(
        options,
        `Removing ${countLabel(result.removedEpisodes.length, 'episode')}:`,
        'heading',
      ),
    );
    for (const entry of result.removedEpisodes)
      output.info(
        `  ${colorize(options, '-', 'remove')} ${colorize(options, removedEntryLabel(entry), 'remove')}`,
      );
  }
  if (result.addedEpisodes.length > 0) {
    output.info(
      colorize(options, `Adding ${countLabel(result.addedEpisodes.length, 'episode')}:`, 'heading'),
    );
    for (const episode of result.addedEpisodes)
      output.info(`  ${colorize(options, '+', 'add')} ${plannedEpisodeDetail(episode, options)}`);
  }

  if (
    result.status === 'unchanged' &&
    result.added === 0 &&
    result.removed === 0 &&
    result.moved === 0
  )
    output.success('Playlist already matches the plan. No changes applied.');
  else if (result.status === 'updated')
    output.success(
      `Playlist updated (${result.previousCount} → ${result.currentCount} episodes, +${result.added} / -${result.removed}).`,
    );
  else if (result.status === 'would-update')
    output.info(
      colorize(
        options,
        `Plan validated; playlist would be updated (${result.moved} reordered).`,
        'info',
      ),
    );
  else if (options.dryRun)
    output.info(
      colorize(
        options,
        `Plan validated (${result.previousCount} → ${result.currentCount} episodes, +${result.added} / -${result.removed}).`,
        'info',
      ),
    );
  else
    output.info(
      colorize(options, `No playlist changes applied (${result.previousCount} episodes).`, 'muted'),
    );

  if (options.verbose && result.snapshotId !== undefined)
    output.info(colorize(options, `Spotify snapshot: ${result.snapshotId}`, 'muted'));

  if (options.verbose && result.retainedEpisodes.length > 0) {
    output.info(
      colorize(
        options,
        `Retained ${countLabel(result.retainedEpisodes.length, 'episode')}:`,
        'heading',
      ),
    );
    for (const episode of result.retainedEpisodes)
      output.info(`  ${colorize(options, '=', 'keep')} ${plannedEpisodeDetail(episode, options)}`);
  }

  if (options.verbose && result.desiredOrder.length > 0) {
    output.info(colorize(options, 'Final order:', 'heading'));
    for (const [index, episode] of result.desiredOrder.entries())
      output.info(
        `  ${colorize(options, `${index + 1}.`, 'muted')} ${plannedEpisodeDetail(episode, options)}`,
      );
  }

  for (const warning of result.warnings) output.warn(warning.message);
}

export function buildPlanEvent(plan: PlaylistPlan, options: PlanReportOptions) {
  const base = {
    version: 1 as const,
    status: 'planned' as const,
    current: plan.current.length,
    desired: plan.desired.length,
    added: plan.added.length,
    removed: plan.removed.length,
    retained: plan.retained.length,
    moved: plan.moved?.length ?? 0,
    warnings: plan.warnings,
    safety: plan.safety,
    addedEpisodes: plan.added.map(plannedEpisodeSummary),
    removedEpisodes: plan.removed.map(playlistEntrySummary),
  };
  if (options.explain || options.verbose)
    return {
      ...base,
      excluded: plan.excluded.map((episode) => ({
        ...plannedEpisodeSummary(episode),
        reason: episode.reason,
      })),
      decisions: plan.desired.map((episode) => ({
        ...plannedEpisodeSummary(episode),
        trace: episode.trace,
      })),
      ...(options.verbose
        ? {
            desiredOrder: plan.desired.map(plannedEpisodeSummary),
            retainedEpisodes: plan.retained.map(plannedEpisodeSummary),
          }
        : {}),
    };
  return base;
}

export function buildSyncEvent(
  result: SyncResult,
  options: PlanReportOptions & { dryRun?: boolean },
) {
  return {
    version: 1 as const,
    status: result.status,
    playlistId: result.playlistId,
    previousCount: result.previousCount,
    currentCount: result.currentCount,
    added: result.added,
    removed: result.removed,
    retained: result.retained,
    warnings: result.warnings,
    ...(result.snapshotId === undefined ? {} : { snapshotId: result.snapshotId }),
    ...(options.dryRun ? { dryRun: true } : {}),
    addedEpisodes: result.addedEpisodes.map(plannedEpisodeSummary),
    removedEpisodes: result.removedEpisodes,
    ...(options.explain || options.verbose
      ? {
          excluded: result.excluded,
          ...(options.verbose
            ? {
                desiredOrder: result.desiredOrder.map(plannedEpisodeSummary),
                retainedEpisodes: result.retainedEpisodes.map(plannedEpisodeSummary),
              }
            : {}),
        }
      : {}),
  };
}
