import type { SpotifyEpisodeUri, SpotifyPlaylistId, SpotifyShowId } from './ids';

export type SpotifyUser = { id: string; displayName?: string };
export type SpotifyEpisode = {
  id: string;
  uri: SpotifyEpisodeUri;
  name: string;
  releaseDate: string;
  showName?: string;
  resumePoint?: { fullyPlayed?: boolean; resumePositionMs?: number };
  isPlayable: boolean;
};
export type SpotifyEpisodePage = { items: readonly SpotifyEpisode[]; next: string | null };
export type SpotifyPlaylist = {
  id: SpotifyPlaylistId;
  ownerId: string;
  name: string;
  description?: string | null;
  public: boolean | null;
  collaborative: boolean;
  snapshotId?: string;
};
export type SpotifyPlaylistItem = {
  uri: string;
  kind?: 'episode' | 'track' | 'unavailable' | 'unknown';
  title?: string;
  showName?: string;
};
export type PlaylistSnapshot = { snapshotId: string };
export type CreatePlaylistInput = {
  /** Deprecated and ignored; Spotify now creates playlists for the current user. */
  userId?: string;
  name: string;
  description?: string;
  public?: boolean;
};
export type UpdatePlaylistDetailsInput = { name?: string; description?: string; public?: boolean };
export interface SpotifyClient {
  getCurrentUser(
    signal?: AbortSignal,
  ): Promise<import('better-result').Result<SpotifyUser, import('../shared/errors').AppError>>;
  getShowEpisodes(
    showId: SpotifyShowId,
    options: { limit: number; offset: number; market?: string; signal?: AbortSignal },
  ): Promise<
    import('better-result').Result<SpotifyEpisodePage, import('../shared/errors').AppError>
  >;
  getPlaylist(
    playlistId: SpotifyPlaylistId,
    signal?: AbortSignal,
  ): Promise<import('better-result').Result<SpotifyPlaylist, import('../shared/errors').AppError>>;
  getAllPlaylistItems(
    playlistId: SpotifyPlaylistId,
    signal?: AbortSignal,
  ): Promise<
    import('better-result').Result<
      readonly SpotifyPlaylistItem[],
      import('../shared/errors').AppError
    >
  >;
  replacePlaylistItems(
    playlistId: SpotifyPlaylistId,
    uris: readonly SpotifyEpisodeUri[],
    signal?: AbortSignal,
  ): Promise<import('better-result').Result<PlaylistSnapshot, import('../shared/errors').AppError>>;
  createPlaylist(
    input: CreatePlaylistInput,
    signal?: AbortSignal,
  ): Promise<import('better-result').Result<SpotifyPlaylist, import('../shared/errors').AppError>>;
  updatePlaylistDetails(
    playlistId: SpotifyPlaylistId,
    input: UpdatePlaylistDetailsInput,
    signal?: AbortSignal,
  ): Promise<import('better-result').Result<void, import('../shared/errors').AppError>>;
}
