import type { PlaybackState } from './types';

export function classifyPlayback(
  input: { fully_played?: boolean; resume_position_ms?: number } | undefined,
): PlaybackState {
  if (input?.fully_played === true) return 'completed';
  if (input?.fully_played === false && typeof input.resume_position_ms === 'number') {
    return input.resume_position_ms > 0 ? 'in-progress' : 'unplayed';
  }
  return 'unknown';
}
