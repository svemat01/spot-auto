import type { SpotifyEpisodeUri, SpotifyShowId } from '../spotify/ids';

export type PlaybackState = 'completed' | 'in-progress' | 'unplayed' | 'unknown';
export type ExclusionReason =
  | 'fully-played'
  | 'title-filter'
  | 'too-old'
  | 'outside-retention'
  | 'unavailable'
  | 'duplicate'
  | 'scan-limit';
export type EpisodeCandidate = {
  uri: SpotifyEpisodeUri;
  showId: SpotifyShowId;
  showIndex: number;
  title: string;
  nickname?: string;
  showName?: string;
  releaseDate: string;
  playback: PlaybackState;
  available: boolean;
  priority: 'low' | 'normal' | 'high';
};
export type PlaylistEntry = { uri: SpotifyEpisodeUri; title?: string; nickname?: string; showName?: string };
export type PlannedEpisode = EpisodeCandidate;
export type ExcludedEpisode = EpisodeCandidate & { reason: ExclusionReason };
export type PlanWarning = { code: string; message: string };
export type PlaylistPlan = {
  current: readonly PlaylistEntry[];
  desired: readonly PlannedEpisode[];
  added: readonly PlannedEpisode[];
  removed: readonly PlaylistEntry[];
  retained: readonly PlannedEpisode[];
  excluded: readonly ExcludedEpisode[];
  warnings: readonly PlanWarning[];
};
