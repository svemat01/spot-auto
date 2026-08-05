const managedPlaylistDescriptionPrefix = 'Your Spotauto queue';

function countLabel(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`;
}

export function managedPlaylistDescription(input?: {
  episodeCount: number;
  showCount: number;
  synchronizedAt: Date;
}): string {
  if (input === undefined)
    return `${managedPlaylistDescriptionPrefix}\nManaged automatically. A live queue summary appears after the first sync.`;
  return `${managedPlaylistDescriptionPrefix} • ${countLabel(input.episodeCount, 'episode')} from ${countLabel(input.showCount, 'show')}\nLast sync: ${input.synchronizedAt.toISOString().slice(0, 10)} • Managed automatically; edit your config, not this playlist.`;
}

export function isManagedPlaylistDescription(description: string | null | undefined): boolean {
  return description?.startsWith(managedPlaylistDescriptionPrefix) ?? false;
}
