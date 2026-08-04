import type { SpotifyEpisodeUri, SpotifyShowId } from '../spotify/ids';

export type PlaybackState = 'completed' | 'in-progress' | 'unplayed' | 'unknown';
export type ExclusionReason =
  | 'fully-played'
  | 'title-filter'
  | 'too-old'
  | 'outside-retention'
  | 'unavailable'
  | 'duplicate'
  | 'scan-limit'
  | 'playlist-capacity';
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
};
export type DecisionTrace = {
  tier: string;
  sourceRank: number;
  allocation: { source: number; slot: number; target: number };
  finalIndex: number;
  reasons: readonly string[];
};
/** A complete remote playlist entry.  Do not reduce this to episodes: replacing a
 * playlist removes every item Spotify returned, including tracks and unavailable
 * entries. */
export type PlaylistEntry = {
  uri: string;
  kind?: 'episode' | 'track' | 'unavailable' | 'unknown';
  title?: string;
  nickname?: string;
  showName?: string;
};
export type PlannedEpisode = EpisodeCandidate & { trace?: DecisionTrace };
export type ExcludedEpisode = EpisodeCandidate & { reason: ExclusionReason; trace?: DecisionTrace };
export type PlanWarning = { code: string; message: string };
export type MovedOccurrence = { uri: string; from: number; to: number };
export type PlanSafety =
  | { status: 'safe' }
  | { status: 'blocked'; reason: string; message: string };
export type PlaylistPlan = {
  current: readonly PlaylistEntry[];
  desired: readonly PlannedEpisode[];
  added: readonly PlannedEpisode[];
  removed: readonly PlaylistEntry[];
  retained: readonly PlannedEpisode[];
  moved?: readonly MovedOccurrence[];
  excluded: readonly ExcludedEpisode[];
  warnings: readonly PlanWarning[];
  safety?: PlanSafety;
};
