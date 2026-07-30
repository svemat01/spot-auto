import { parseDuration } from '../config/duration';
import type { ConfigV1 } from '../config/schema';
import type {
  PlaylistPlan,
  EpisodeCandidate,
  ExcludedEpisode,
  PlannedEpisode,
  PlaylistEntry,
} from './types';

const priorityWeights = { low: 1, normal: 2, high: 3 } as const;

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
  const desired = prioritizeInProgress(
    order(selected, config.playlist.strategy),
    config.playlist.inProgressFirst,
  ).slice(0, config.playlist.maxItems);
  const desiredUris = new Set(desired.map((episode) => episode.uri));
  const currentUris = new Set(current.map((entry) => entry.uri));
  return {
    current,
    desired,
    added: desired.filter((episode) => !currentUris.has(episode.uri)),
    removed: current.filter((entry) => !desiredUris.has(entry.uri)),
    retained: desired.filter((episode) => currentUris.has(episode.uri)),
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
