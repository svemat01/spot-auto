# Spotauto

Spotauto keeps one Spotify playlist populated with recent eligible episodes from configured podcast shows. It is a personal-server tool: synchronization is short-lived, systemd schedules it, and the optional management UI is local-first.

> Spotauto replaces the entire managed playlist. Use a dedicated playlist. A scheduled `sync` never opens a browser or waits for OAuth; it exits `3` and writes an `auth-required` marker when reauthorization is needed.

## Install and authorize

Download a release binary or build locally with Bun 1.3.14+:

```sh
bun install --frozen-lockfile
bun run build:local
./dist/spotauto init --config ~/.config/spotauto/config.yaml
./dist/spotauto auth --config ~/.config/spotauto/config.yaml
./dist/spotauto doctor --config ~/.config/spotauto/config.yaml
./dist/spotauto sync --config ~/.config/spotauto/config.yaml
```

Create a Spotify application and register the loopback callback URL shown by `spotauto auth`. Spotauto uses Authorization Code with PKCE and never needs a client secret. Reauthorize after adding scopes or if Spotify revokes the refresh token.

For a management UI with a stable HTTPS address, set `web.externalUrl`, register its
`/auth/callback` URL with Spotify, run `spotauto serve`, and use `spotauto auth --hosted`
or the dashboard’s renewal action. The callback is derived only from configured YAML,
never from an incoming request host.

## Configuration

Configuration is runtime YAML, normally `~/.config/spotauto/config.yaml`, `$CONFIGURATION_DIRECTORY/config.yaml`, or `SPOTAUTO_CONFIG`.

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
  maxRemovalRatio: 0.8
  updateDescription: true
shows:
  - source: https://open.spotify.com/show/your-show-id
    take: 5
    scanLimit: 50
    priority: normal
    excludeTitle: [trailer, preview]
    maxAge: 30d
notifications:
  enabled: true
  webhookCredential: notification-webhook
web:
  enabled: true
  externalUrl: https://spotauto.example.ts.net
  managementTokenCredential: management-token
  idleTimeout: 15m
```

Show and playlist values accept raw Spotify IDs, Spotify URIs, and `open.spotify.com` URLs. `take` applies after filtering; unknown playback state remains eligible. v1 caps a managed playlist at 100 items and refuses an empty or suspiciously destructive replacement.

## Commands

`init`, `auth`, `doctor`, `plan`, `sync`, `serve`, `notify`, `logout`, and `migrate-env` are available. Use `--json` for stable machine output. Exit codes: `0` success, `1` operational failure, `2` invalid configuration, `3` authentication required, `4` safety refusal, `5` concurrent sync.

`migrate-env` converts the old `SPOTIFY_SHOWS=ShowID:take,...` environment format and intentionally omits the old client secret.

## Operations

Use the units in [deploy/systemd](deploy/systemd/README.md). The timer invokes `spotauto sync --json --non-interactive`; `OnFailure` invokes `spotauto notify`. Runtime state is limited to atomic JSON status/notification files and an auth marker—Spotauto never stores a local playback database.

Webhook and management secrets never belong in YAML. Set `SPOTAUTO_NOTIFICATION_WEBHOOK` / `SPOTAUTO_MANAGEMENT_TOKEN`, use `SPOTAUTO_CREDENTIAL_<NAME>`, or place named credentials in systemd’s `$CREDENTIALS_DIRECTORY`.

`spotauto serve` defaults to `127.0.0.1:8787`; non-loopback binds require a management token. Put Traefik or Tailscale authentication in front of any exposed endpoint. The UI uses HttpOnly SameSite=Strict sessions and CSRF-protected mutations.

## Development

```sh
bun run check
bun test --coverage
bun run build
```

The release workflow builds Linux x64/ARM64, macOS x64/ARM64, and Windows x64 standalone binaries with SHA256 sums. Spotify calls use current playlist `/items` endpoints, not obsolete `/tracks` routes.
