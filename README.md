# Spotauto

Spotauto maintains one Spotify playlist from recent episodes in configured podcast shows.
It is for one person running a personal Linux server: a systemd timer starts a short-lived
sync, the process updates Spotify and exits, and an optional local-first management UI is
available when needed.

> Spotauto replaces the complete managed playlist. Use a dedicated playlist. It does not
> track played episodes locally: Spotify playback state is the source of truth.

## What it does

- Fetches recent episodes from Spotify shows, with pagination up to each show’s `scanLimit`.
- Filters completed, unavailable, old, title-matched, and duplicate episodes.
- Applies declarative eligibility before allocation. Missing playback state is `unknown` and remains eligible.
- Uses named playback/tag tiers, smooth weighted fairness, deterministic tie-breaking, and optional stability constraints.
- Compares the complete ordered playlist before mutation, so an already-correct playlist is
  left untouched.
- Refuses non-exclusive, empty (unless explicitly allowed), oversized, or suspiciously
  destructive replacements. v1 manages at most 100 items.
- Uses PKCE—no Spotify client secret is stored or required.

Scheduled `sync` is always noninteractive. If authorization is absent or revoked, it writes
an actionable `auth-required` status and marker, exits with code `3`, and never starts a
browser, callback listener, or prompt.

## Install

Download a release binary, or build with Bun 1.3.14 or newer:

```sh
bun install --frozen-lockfile
bun run build:local
./dist/spotauto --help
```

For a local setup, run the interactive initializer:

```sh
./dist/spotauto init --config ~/.config/spotauto/config.yaml
```

It authorizes Spotify with loopback PKCE, creates a private dedicated playlist or explicitly
adopts an existing one, writes YAML, runs doctor, previews the first plan, and can perform
the first sync.

## Spotify application setup and authorization

Create a Spotify application and configure the redirect URI required for the authorization
mode you use. Spotauto requests only these scopes:

```text
user-read-private
playlist-read-private
playlist-modify-private
playlist-modify-public
user-read-playback-position
```

Local authorization binds only to `127.0.0.1` on an ephemeral port and always prints the
authorization URL:

```sh
spotauto auth --config ~/.config/spotauto/config.yaml
```

For hosted management authorization, configure an HTTPS `web.externalUrl`, register its
`/auth/callback` address with Spotify, start the UI, and select the dashboard’s renewal
action (or run `spotauto auth --hosted`). The callback is derived only from configured YAML,
never from a Host or forwarded header.

Reauthorize after revocation or when a future version requests additional scopes.

## Configuration

Spotauto loads runtime YAML in this order: `--config`, `SPOTAUTO_CONFIG`,
`$CONFIGURATION_DIRECTORY/config.yaml`, then `~/.config/spotauto/config.yaml`. State uses
`SPOTAUTO_STATE_DIR`, `$STATE_DIRECTORY`, then `~/.local/state/spotauto`; runtime lock files
use `SPOTAUTO_RUNTIME_DIR`, `$RUNTIME_DIRECTORY`, then a user-specific temporary directory.

```yaml
version: 2

spotify:
  clientId: your-spotify-client-id
  market: SE # optional two-letter market

playlist:
  id: https://open.spotify.com/playlist/your-playlist-id
  maxItems: 50
  ordering:
    maxConsecutiveSameShow: 1
    minimizeMoves: true
    preserveInProgressPosition: true
  allowEmpty: false
  exclusive: true
  maxRemovalRatio: 0.8
  updateDescription: true # set the managed description when a playlist update is applied

shows:
  - key: tech-talk
    source: https://open.spotify.com/show/your-show-id
    scanLimit: 50
    allocation: { target: 5, max: 5, weight: 1 }
    eligibility: { excludeTitle: [trailer, preview], maxAge: 30d }

  - key: daily-news
    source: spotify:show:your-show-id
    allocation: { target: 3, max: 3, weight: 2 }
    eligibility: { includePlayed: true }

notifications:
  enabled: true
  webhookCredential: notification-webhook
  duplicateSuppression: 24h
  authReminderInterval: 72h

web:
  enabled: true
  externalUrl: https://spotauto.example.ts.net
  managementTokenCredential: management-token
  idleTimeout: 15m
```

Show and playlist values accept a raw Spotify ID, Spotify URI, or `open.spotify.com` URL.
`scanLimit` is a hard Spotify scan window. When more episodes exist beyond it, plan output
records a `scan-limit` warning rather than pretending the unfetched episodes are exclusions.

Secrets never belong in YAML. Spotify authorization credentials may be supplied as JSON through
`SPOTAUTO_CREDENTIALS`, then systemd `LoadCredential=spotify-credentials:…`, before falling back
to the protected state-directory file. Named notification and management secrets use the matching
file in systemd’s `$CREDENTIALS_DIRECTORY`, an environment override named
`SPOTAUTO_CREDENTIAL_<UPPERCASE_NAME>`, or the legacy convenience variables
`SPOTAUTO_NOTIFICATION_WEBHOOK` and `SPOTAUTO_MANAGEMENT_TOKEN` for manual use.

## Commands

```text
spotauto init
spotauto auth [--hosted]
spotauto doctor [--non-interactive]
spotauto plan [--explain] [--json] [--non-interactive]
spotauto sync [--dry-run] [--json] [--non-interactive]
spotauto serve [--host 127.0.0.1] [--port 8787] [--unix /run/spotauto/backend.sock]
spotauto notify --source spotauto-sync.service --non-interactive
spotauto logout
spotauto migrate-env --output config.yaml
```

`plan` never changes Spotify. `sync --dry-run` performs planning and safety checks without
mutation. `doctor` verifies configuration, credentials/scopes, Spotify access, playlist
writability, shows, playback availability, state storage, and configured notification/web
credentials. JSON events have `version: 1`.

All commands accept `--config`, `--json`, `--verbose`, `--quiet`, and `--no-color`. Human output
does not emit ANSI color when `NO_COLOR` or `--no-color` is used.

Exit codes are stable:

| Code | Meaning                                  |
| ---: | ---------------------------------------- |
|    0 | Success, including an unchanged playlist |
|    1 | Operational failure                      |
|    2 | Invalid command or configuration         |
|    3 | Authentication required                  |
|    4 | Playlist safety policy blocked mutation  |
|    5 | Another sync already holds the lock      |

## Linux and systemd

The complete unit files and installation instructions are in
[deploy/systemd/README.md](deploy/systemd/README.md). In short:

```sh
sudo cp deploy/systemd/*.{service,socket,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now spotauto-sync.timer
sudo systemctl enable --now spotauto-web.socket # optional UI
```

The timer runs daily at 21:00 by default with a randomized delay. Override it with a systemd
drop-in. `spotauto-sync.service` uses `ConfigurationDirectory`, `StateDirectory`, and
`RuntimeDirectory`, has no tight restart loop, and invokes the notification unit through
`OnFailure=`. `scripts/systemd-smoke.sh` validates installed units and socket activation,
idle shutdown, and reactivation on a real Linux systemd host.

Cron is a documented fallback in the deployment guide, but is less integrated with
credentials, locks, and failure notification.

## Management UI security

`spotauto serve` defaults to `127.0.0.1:8787` and exits after idle time. It supports TCP or a
Unix socket. The UI uses an HttpOnly, SameSite=Strict session cookie, CSRF-protected POST
actions, and a rate-limited hosted OAuth session. Binding beyond loopback, or configuring an
external management URL, requires a management token.

Do not expose it directly to the public internet. Put Traefik, Tailscale Serve, or an
equivalent authenticated reverse proxy in front of it, set a stable HTTPS `externalUrl`, and
configure a management token credential.

## Notifications

The v1 notifier is a generic JSON webhook. It suppresses repeated identical failures, repeats
unresolved authorization reminders at the configured interval, and sends one recovery message
after a later healthy result. Use the `notify` command from systemd `OnFailure=`; it reads only
the small operational state files, never episode playback data.

## Migrating from the Go project

`spotauto migrate-env` understands the old `SPOTIFY_ID`, `SPOTIFY_PLAYLIST_ID`, and
`SPOTIFY_SHOWS=ShowID:target,...` format and produces v2 YAML. The old client secret is not
migrated because PKCE does not use one. Reauthorize after migration: credentials are stored in
a new format.

## Troubleshooting

- **Exit code 3 or `auth-required` status:** run `spotauto auth` locally, or open the hosted
  dashboard and renew authorization. Scheduled sync deliberately will not do this for you.
- **No episodes added:** run `spotauto plan --explain`. Check completed playback state, title
  filters, `maxAge`, availability, and whether `scanLimit` reports a warning.
- **Safety refusal:** inspect `maxRemovalRatio`, `allowEmpty`, `maxItems`, and `exclusive`.
  Spotauto intentionally refuses to replace a playlist it does not exclusively manage.
- **Web UI unavailable after being idle:** this is expected with socket activation; the next
  request starts the proxy and backend again. Check `journalctl -u spotauto-web-backend.service`
  if it does not return.
- **Notifications missing:** run `spotauto doctor` to verify the named credential is available,
  then invoke `spotauto notify --source manual` to inspect the deduplication result.

## Development and releases

```sh
bun run check
bun run test:coverage
bun run build
```

The coverage command enforces a checked-in LCOV threshold. CI runs format, lint, strict type
checking, tests, coverage, and compiled-binary smoke tests on Ubuntu, macOS, and Windows.
Tagged releases build Linux x64/ARM64, macOS x64/ARM64, and Windows x64 artifacts with SHA256
sums.

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [LICENSE](LICENSE).
