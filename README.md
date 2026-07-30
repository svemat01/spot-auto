# Spotauto

Spotauto maintains one dedicated Spotify playlist from the newest eligible episodes of configured podcast shows. It is designed for a personal Linux server: run `spotauto sync` as a short-lived systemd oneshot and use the local management interface only when needed.

> Spotauto replaces the complete managed playlist. Use a dedicated playlist. Scheduled sync is noninteractive; when authorization needs renewal it exits promptly with code `3` and writes an `auth-required` marker.

## Current implementation status

This repository contains the foundation, strict YAML configuration, Spotify identifier parsing, an injected-fetch Spotify API client, token refresh, pure episode planning, playlist safety checks, status files, locking, and CLI planning/sync/doctor/logout commands. OAuth authorization, management UI, notifications, CI/release automation, and remaining CLI commands are intentionally not yet implemented; do not deploy it unattended until those pieces land.

## Development

Requires Bun 1.3.14 or newer.

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run build:local
```

## Configuration

Store configuration outside the repository (normally `~/.config/spotauto/config.yaml` or systemd's `ConfigurationDirectory`).

```yaml
version: 1
spotify:
  clientId: your-spotify-client-id
  market: SE
playlist:
  id: https://open.spotify.com/playlist/your-playlist-id
  strategy: round-robin
  maxItems: 50
  skipFullyPlayed: true
  inProgressFirst: true
  allowEmpty: false
  exclusive: true
  updateDescription: true
shows:
  - source: https://open.spotify.com/show/your-show-id
    take: 5
    scanLimit: 50
    priority: normal
notifications:
  enabled: false
web:
  enabled: false
```

Accepted show and playlist identifiers are raw 22-character IDs, Spotify URIs, and `open.spotify.com` URLs. `take` is applied after completed episodes, unavailable episodes, title exclusions, age exclusions, and duplicates are filtered. Missing playback state is deliberately treated as eligible.

## Commands and exit codes

`plan`, `sync --dry-run`, `sync`, `doctor`, and `logout` are available. JSON output includes `version: 1`. Exit code `0` is success, `1` an operational failure, `2` invalid configuration, `3` authorization required, `4` a safety refusal, and `5` an overlapping sync.

The service examples in [`deploy/systemd/`](deploy/systemd/README.md) use systemd directory management and a local-only socket. Do not expose a future web interface without reverse-proxy or Tailscale authentication.

## Spotify API notes

The client uses current `/v1/playlists/{id}/items` endpoints rather than obsolete playlist track endpoints. Required capabilities require Spotify scopes including `user-read-private`, `playlist-read-private`, `playlist-modify-private`, `playlist-modify-public`, and `user-read-playback-position`; exact scope selection must be completed with the PKCE flow.
