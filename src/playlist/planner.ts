import { parseDuration } from '../config/duration';
import type { Config } from '../config/schema';
import type {
  DecisionTrace,
  EpisodeCandidate,
  ExcludedEpisode,
  PlannedEpisode,
  PlaylistEntry,
  PlaylistPlan,
} from './types';

function byNewest(a: EpisodeCandidate, b: EpisodeCandidate): number {
  return b.releaseDate.localeCompare(a.releaseDate) || a.uri.localeCompare(b.uri);
}
function byOldest(a: EpisodeCandidate, b: EpisodeCandidate): number {
  return a.releaseDate.localeCompare(b.releaseDate) || a.uri.localeCompare(b.uri);
}

function trace(
  tier: string,
  sourceRank: number,
  slot: number,
  target: number,
  reasons: readonly string[],
): DecisionTrace {
  return {
    tier,
    sourceRank,
    allocation: { source: sourceRank, slot, target },
    finalIndex: -1,
    reasons,
  };
}

function hasTooManyConsecutive(
  result: readonly PlannedEpisode[],
  showIndex: number,
  maximum: number | undefined,
): boolean {
  if (maximum === undefined || result.length < maximum) return false;
  return result.slice(-maximum).every((episode) => episode.showIndex === showIndex);
}

/** Smooth weighted round robin: every slot raises a source's score by its weight,
 * then consumes the highest score. This prevents batch bursts and is deterministic. */
function allocateTier(
  candidates: readonly PlannedEpisode[],
  config: Config,
  tierName: string,
  limit: number | undefined,
  perShowLimit: number | undefined,
  sourceSlots: Map<number, number>,
  preceding: readonly PlannedEpisode[],
): PlannedEpisode[] {
  const ordering = config.playlist.ordering;
  const direction = ordering.sequence.direction === 'newest-first' ? byNewest : byOldest;
  const maximum = ordering.maxConsecutiveSameShow;
  if (ordering.sequence.mode !== 'smooth-weighted-fair') {
    const remaining = [...candidates].sort(
      ordering.sequence.mode === 'release-date'
        ? direction
        : (a, b) => a.showIndex - b.showIndex || direction(a, b),
    );
    const result: PlannedEpisode[] = [];
    const tierSlots = new Map<number, number>();
    while (remaining.length > 0 && (limit === undefined || result.length < limit)) {
      const available = remaining.filter(
        (candidate) => (tierSlots.get(candidate.showIndex) ?? 0) < (perShowLimit ?? Infinity),
      );
      if (available.length === 0) break;
      const showsRemaining = new Set(available.map((candidate) => candidate.showIndex));
      const next = available.find(
        (candidate) =>
          !hasTooManyConsecutive([...preceding, ...result], candidate.showIndex, maximum) ||
          showsRemaining.size === 1,
      );
      const episode = next ?? available[0]!;
      remaining.splice(remaining.indexOf(episode), 1);
      tierSlots.set(episode.showIndex, (tierSlots.get(episode.showIndex) ?? 0) + 1);
      const slot = (sourceSlots.get(episode.showIndex) ?? 0) + 1;
      sourceSlots.set(episode.showIndex, slot);
      result.push({
        ...episode,
        trace: trace(
          tierName,
          episode.showIndex,
          slot,
          config.shows[episode.showIndex]!.allocation.target,
          [
            `eligible for tier ${tierName}`,
            `selected by ${ordering.sequence.mode} sequencing (${ordering.sequence.direction})`,
          ],
        ),
      });
    }
    return result;
  }
  const groups = new Map<number, PlannedEpisode[]>();
  for (const candidate of [...candidates].sort(
    (a, b) => a.showIndex - b.showIndex || byNewest(a, b),
  ))
    groups.set(candidate.showIndex, [...(groups.get(candidate.showIndex) ?? []), candidate]);
  const scores = new Map<number, number>();
  const result: PlannedEpisode[] = [];
  const tierSlots = new Map<number, number>();
  while (groups.size > 0 && (limit === undefined || result.length < limit)) {
    const underPerShowLimit = [...groups.keys()].filter(
      (showIndex) => (tierSlots.get(showIndex) ?? 0) < (perShowLimit ?? Infinity),
    );
    if (underPerShowLimit.length === 0) break;
    const eligible = underPerShowLimit.filter(
      (showIndex) =>
        !hasTooManyConsecutive([...preceding, ...result], showIndex, maximum) ||
        underPerShowLimit.length === 1,
    );
    const available = eligible.length > 0 ? eligible : underPerShowLimit;
    const belowMinimum = available.filter(
      (showIndex) => (sourceSlots.get(showIndex) ?? 0) < config.shows[showIndex]!.allocation.min,
    );
    const belowTarget = available.filter(
      (showIndex) => (sourceSlots.get(showIndex) ?? 0) < config.shows[showIndex]!.allocation.target,
    );
    const pool =
      belowMinimum.length > 0 ? belowMinimum : belowTarget.length > 0 ? belowTarget : available;
    const totalWeight = pool.reduce(
      (sum, showIndex) => sum + config.shows[showIndex]!.allocation.weight,
      0,
    );
    for (const showIndex of pool)
      scores.set(
        showIndex,
        (scores.get(showIndex) ?? 0) + config.shows[showIndex]!.allocation.weight,
      );
    const showIndex = [...pool].sort(
      (a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || a - b,
    )[0]!;
    scores.set(showIndex, (scores.get(showIndex) ?? 0) - totalWeight);
    const episode = groups.get(showIndex)!.shift()!;
    tierSlots.set(showIndex, (tierSlots.get(showIndex) ?? 0) + 1);
    if (groups.get(showIndex)!.length === 0) groups.delete(showIndex);
    const slot = (sourceSlots.get(showIndex) ?? 0) + 1;
    sourceSlots.set(showIndex, slot);
    result.push({
      ...episode,
      trace: trace(tierName, showIndex, slot, config.shows[showIndex]!.allocation.target, [
        `eligible for tier ${tierName}`,
        ...(slot <= config.shows[showIndex]!.allocation.min
          ? ['reserved minimum allocation']
          : slot <= config.shows[showIndex]!.allocation.target
            ? ['within target allocation']
            : ['above target after other sources were exhausted']),
        'selected by smooth weighted fairness',
      ]),
    });
  }
  return result;
}

function stabilize(
  ordered: readonly PlannedEpisode[],
  current: readonly PlaylistEntry[],
  config: Config,
): PlannedEpisode[] {
  if (
    !config.playlist.ordering.minimizeMoves &&
    !config.playlist.ordering.preserveInProgressPosition
  )
    return [...ordered];
  const currentIndex = new Map(current.map((entry, index) => [entry.uri, index]));
  return [...ordered].sort((a, b) => {
    if (a.trace?.tier !== b.trace?.tier) return 0;
    const aCurrent = currentIndex.get(a.uri);
    const bCurrent = currentIndex.get(b.uri);
    if (config.playlist.ordering.preserveInProgressPosition) {
      const aResume = a.playback === 'in-progress';
      const bResume = b.playback === 'in-progress';
      if (aResume && bResume && aCurrent !== undefined && bCurrent !== undefined)
        return aCurrent - bCurrent;
    }
    if (config.playlist.ordering.minimizeMoves && aCurrent !== undefined && bCurrent !== undefined)
      return aCurrent - bCurrent;
    if (config.playlist.ordering.minimizeMoves && aCurrent !== undefined) return -1;
    if (config.playlist.ordering.minimizeMoves && bCurrent !== undefined) return 1;
    return 0;
  });
}

export function buildPlaylistPlan(
  config: Config,
  current: readonly PlaylistEntry[],
  candidates: readonly EpisodeCandidate[],
  now: Date,
): PlaylistPlan {
  const excluded: ExcludedEpisode[] = [];
  const eligible: PlannedEpisode[] = [];
  const seen = new Set<string>();
  for (const [index, show] of config.shows.entries()) {
    const age =
      show.eligibility.maxAge === undefined
        ? undefined
        : parseDuration(show.eligibility.maxAge).unwrap();
    let allocated = 0;
    for (const candidate of candidates
      .filter((episode) => episode.showIndex === index)
      .sort(byNewest)) {
      let reason: ExcludedEpisode['reason'] | undefined;
      if (!candidate.available) reason = 'unavailable';
      else if (!show.eligibility.includePlayed && candidate.playback === 'completed')
        reason = 'fully-played';
      else if (
        show.eligibility.excludeTitle.some((term) =>
          candidate.title.toLocaleLowerCase().includes(term.toLocaleLowerCase()),
        )
      )
        reason = 'title-filter';
      else if (age !== undefined && now.getTime() - new Date(candidate.releaseDate).getTime() > age)
        reason = 'too-old';
      else if (seen.has(candidate.uri)) reason = 'duplicate';
      else if (allocated >= show.allocation.max) reason = 'outside-retention';
      if (reason !== undefined) excluded.push({ ...candidate, reason });
      else {
        seen.add(candidate.uri);
        allocated += 1;
        eligible.push(candidate);
      }
    }
  }

  const newestEligibleByShow = new Map<number, PlannedEpisode>();
  for (const candidate of eligible) {
    const current = newestEligibleByShow.get(candidate.showIndex);
    if (current === undefined || byNewest(candidate, current) < 0)
      newestEligibleByShow.set(candidate.showIndex, candidate);
  }
  const unmatched = new Set(eligible.map((candidate) => candidate.uri));
  const sourceSlots = new Map<number, number>();
  const ordered: PlannedEpisode[] = [];
  for (const tier of config.playlist.ordering.tiers) {
    const inTier = eligible.filter((candidate) => {
      if (!unmatched.has(candidate.uri)) return false;
      if (tier.playback !== undefined && candidate.playback !== tier.playback) return false;
      if (tier.playback === 'in-progress') {
        if (config.playlist.ordering.inProgress === 'never') return false;
        if (
          config.playlist.ordering.inProgress === 'latest-from-show' &&
          newestEligibleByShow.get(candidate.showIndex)?.uri !== candidate.uri
        )
          return false;
      }
      const tags = config.shows[candidate.showIndex]!.tags;
      return tier.tagsAny.length === 0 || tier.tagsAny.some((tag) => tags.includes(tag));
    });
    const allocated = allocateTier(
      inTier,
      config,
      tier.name,
      tier.limit,
      tier.perShowLimit,
      sourceSlots,
      ordered,
    );
    for (const candidate of allocated) unmatched.delete(candidate.uri);
    ordered.push(...allocated);
  }
  for (const candidate of eligible.filter((candidate) => unmatched.has(candidate.uri)))
    excluded.push({ ...candidate, reason: 'outside-retention' });

  const desired = stabilize(ordered, current, config)
    .slice(0, config.playlist.maxItems)
    .map(
      (episode, finalIndex): PlannedEpisode =>
        episode.trace === undefined
          ? episode
          : { ...episode, trace: { ...episode.trace, finalIndex } },
    );
  for (const episode of ordered.slice(config.playlist.maxItems))
    excluded.push({ ...episode, reason: 'playlist-capacity' });

  const remainingCurrent = new Map<string, number[]>();
  for (const [index, entry] of current.entries())
    remainingCurrent.set(entry.uri, [...(remainingCurrent.get(entry.uri) ?? []), index]);
  const matchedCurrent = new Set<number>();
  const added: PlannedEpisode[] = [];
  const retained: PlannedEpisode[] = [];
  const moved: { uri: string; from: number; to: number }[] = [];
  for (const [to, episode] of desired.entries()) {
    const from = remainingCurrent.get(episode.uri)?.shift();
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
