import { parseDuration } from '../config/duration';
import type { ConfigV1 } from '../config/schema';
import type {
  PlaylistPlan,
  EpisodeCandidate,
  ExcludedEpisode,
  PlannedEpisode,
  PlaylistEntry,
} from './types';

const priorityWeights = { low: 1, normal: 1, high: 2 } as const;

function byNewest(a: EpisodeCandidate, b: EpisodeCandidate): number {
  return b.releaseDate.localeCompare(a.releaseDate) || a.uri.localeCompare(b.uri);
}
function byOldest(a: EpisodeCandidate, b: EpisodeCandidate): number {
  return a.releaseDate.localeCompare(b.releaseDate) || a.uri.localeCompare(b.uri);
}

function order(
  candidates: readonly PlannedEpisode[],
  strategy: ConfigV1['playlist']['strategy'],
): PlannedEpisode[] {
  if (strategy === 'chronological') return [...candidates].sort(byNewest);
  if (strategy === 'oldest-first') return [...candidates].sort(byOldest);
  if (strategy === 'in-progress-first')
    return [...candidates].sort(
      (a, b) =>
        Number(b.playback === 'in-progress') - Number(a.playback === 'in-progress') ||
        byNewest(a, b),
    );
  if (strategy === 'grouped')
    return [...candidates].sort((a, b) => a.showIndex - b.showIndex || byNewest(a, b));
  const groups = new Map<number, PlannedEpisode[]>();
  for (const candidate of [...candidates].sort(
    (a, b) => a.showIndex - b.showIndex || byNewest(a, b),
  ))
    groups.set(candidate.showIndex, [...(groups.get(candidate.showIndex) ?? []), candidate]);
  const result: PlannedEpisode[] = [];
  while ([...groups.values()].some((group) => group.length > 0)) {
    for (const [showIndex, group] of groups) {
      const weight = priorityWeights[group[0]?.priority ?? 'normal'];
      for (let slot = 0; slot < weight; slot += 1) {
        const episode = group.shift();
        if (episode !== undefined) result.push(episode);
      }
      if (group.length === 0) groups.delete(showIndex);
    }
  }
  return result;
}

function sortWithinShowsForInProgress(candidates: readonly PlannedEpisode[]): PlannedEpisode[] {
  const byShow = new Map<number, PlannedEpisode[]>();
  for (const candidate of candidates)
    byShow.set(candidate.showIndex, [...(byShow.get(candidate.showIndex) ?? []), candidate]);
  return [...byShow.keys()]
    .sort((a, b) => a - b)
    .flatMap((showIndex) => {
      const group = byShow.get(showIndex) ?? [];
      return [
        ...group.filter((candidate) => candidate.playback === 'in-progress'),
        ...group.filter((candidate) => candidate.playback !== 'in-progress'),
      ];
    });
}

function prepareForOrdering(
  candidates: readonly PlannedEpisode[],
  strategy: ConfigV1['playlist']['strategy'],
  inProgressFirst: boolean,
): PlannedEpisode[] {
  if (!inProgressFirst || strategy === 'in-progress-first') return [...candidates];
  if (strategy === 'round-robin' || strategy === 'grouped')
    return sortWithinShowsForInProgress(candidates);
  return [...candidates];
}

function prioritizeInProgress(
  candidates: readonly PlannedEpisode[],
  inProgressFirst: boolean,
): PlannedEpisode[] {
  if (!inProgressFirst) return [...candidates];
  return [
    ...candidates.filter((candidate) => candidate.playback === 'in-progress'),
    ...candidates.filter((candidate) => candidate.playback !== 'in-progress'),
  ];
}

function finalizeOrder(
  ordered: readonly PlannedEpisode[],
  strategy: ConfigV1['playlist']['strategy'],
  inProgressFirst: boolean,
): PlannedEpisode[] {
  if (
    !inProgressFirst ||
    strategy === 'in-progress-first' ||
    strategy === 'round-robin' ||
    strategy === 'grouped'
  )
    return [...ordered];
  return prioritizeInProgress(ordered, true);
}

export function buildPlaylistPlan(
  config: ConfigV1,
  current: readonly PlaylistEntry[],
  candidates: readonly EpisodeCandidate[],
  now: Date,
): PlaylistPlan {
  const excluded: ExcludedEpisode[] = [];
  const selected: PlannedEpisode[] = [];
  const seen = new Set<string>();
  for (const [index, show] of config.shows.entries()) {
    const age = show.maxAge === undefined ? undefined : parseDuration(show.maxAge).unwrap();
    let eligible = 0;
    for (const candidate of candidates
      .filter((episode) => episode.showIndex === index)
      .sort(byNewest)) {
      let reason: ExcludedEpisode['reason'] | undefined;
      if (!candidate.available) reason = 'unavailable';
      else if (
        config.playlist.skipFullyPlayed &&
        !show.includePlayed &&
        candidate.playback === 'completed'
      )
        reason = 'fully-played';
      else if (
        show.excludeTitle.some((term) =>
          candidate.title.toLocaleLowerCase().includes(term.toLocaleLowerCase()),
        )
      )
        reason = 'title-filter';
      else if (age !== undefined && now.getTime() - new Date(candidate.releaseDate).getTime() > age)
        reason = 'too-old';
      else if (seen.has(candidate.uri)) reason = 'duplicate';
      else if (eligible >= show.take) reason = 'outside-retention';
      if (reason !== undefined) excluded.push({ ...candidate, reason });
      else {
        seen.add(candidate.uri);
        eligible += 1;
        selected.push(candidate);
      }
    }
  }
  const ordered = finalizeOrder(
    order(
      prepareForOrdering(selected, config.playlist.strategy, config.playlist.inProgressFirst),
      config.playlist.strategy,
    ),
    config.playlist.strategy,
    config.playlist.inProgressFirst,
  );
  const desired = ordered.slice(0, config.playlist.maxItems);
  for (const episode of ordered.slice(config.playlist.maxItems))
    excluded.push({
      ...episode,
      reason: 'playlist-capacity',
    });
  // Match occurrences, rather than membership. This makes duplicate removals and
  // reorders visible to safety checks and reports.
  const remainingCurrent = new Map<string, number[]>();
  for (const [index, entry] of current.entries())
    remainingCurrent.set(entry.uri, [...(remainingCurrent.get(entry.uri) ?? []), index]);
  const matchedCurrent = new Set<number>();
  const added: PlannedEpisode[] = [];
  const retained: PlannedEpisode[] = [];
  const moved: { uri: string; from: number; to: number }[] = [];
  for (const [to, episode] of desired.entries()) {
    const indexes = remainingCurrent.get(episode.uri);
    const from = indexes?.shift();
    if (from === undefined) added.push(episode);
    else {
      matchedCurrent.add(from);
      retained.push(episode);
      if (from !== to) moved.push({ uri: episode.uri, from, to });
    }
  }
  return {
    current,
    desired,
    added,
    removed: current.filter((_, index) => !matchedCurrent.has(index)),
    retained,
    moved,
    excluded,
    warnings: [],
  };
}

export function isNoop(plan: PlaylistPlan): boolean {
  return (
    plan.current.length === plan.desired.length &&
    plan.current.every((item, index) => item.uri === plan.desired[index]?.uri)
  );
}
