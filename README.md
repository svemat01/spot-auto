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
  destructive replacements. Spotify accepts at most 100 replacement items per request.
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

## How Spotauto plans a playlist

Every `plan` and `sync` runs the same deterministic pipeline. `plan` shows the result without
writing to Spotify; `sync` runs the same pipeline and applies the result only after its safety
checks pass.

1. **Fetch:** Spotauto reads each show’s most recent `scanLimit` episodes from Spotify.
2. **Eligibility:** It rejects unavailable episodes, completed episodes (unless that show opts
   in), title matches, episodes older than `maxAge`, and duplicate Spotify episode URIs.
3. **Allocation:** Each show can reserve a `min`, aim for a `target`, never exceed `max`, and
   receives a relative `weight` when shows compete for slots.
4. **Tiers and sequencing:** An episode enters the first matching `ordering.tiers` rule.
   Within a tier, Spotauto uses smooth weighted fairness across shows, newest episodes first
   within each show, then applies the consecutive-show and stability constraints.
5. **Capacity and safety:** The ordered result is truncated at `playlist.maxItems`, compared
   occurrence-by-occurrence with the complete current playlist, and checked before mutation.

The default tiers are `resume` (in-progress), `fresh` (unplayed), then `remainder` (anything
not already matched). Define tiers explicitly when playback or show-category priority matters.
Order matters: a `daily-news` tier placed before `fresh` wins for matching episodes.

Run this whenever a result is surprising:

```sh
spotauto plan --config ~/.config/spotauto/config.yaml --explain --verbose
```

It shows every exclusion and, for each selected episode, its tier, source, allocation slot, and
the reason it was selected.

## Playlist safety settings

`version` must be `2`. The editor-ready JSON Schema is
[`schemas/config.schema.json`](schemas/config.schema.json); add the `$schema` comment from
[`config.example.yaml`](config.example.yaml) to a YAML file for completion and inline help.

#### `playlist`

Only `id` and `maxItems` are required. The other safety settings and `ordering` are optional;
omitting them uses the conservative defaults shown in the guidance below.

| Field                | Meaning                                                                                                                                               | Practical guidance                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `id`                 | The dedicated playlist that Spotauto owns completely.                                                                                                 | Use a playlist created by `init`; all existing items can be replaced. |
| `maxItems`           | Final playlist capacity, 1–100.                                                                                                                       | Choose the size of your listening queue, not the number fetched.      |
| `allowEmpty`         | Permits syncing an empty plan.                                                                                                                        | Keep `false` unless clearing the queue is intentional.                |
| `exclusive`          | Acknowledges that Spotauto may replace all playlist items.                                                                                            | Always leave it `true`.                                               |
| `maxRemovalRatio`    | Maximum fraction of the current playlist that may be removed.                                                                                         | `0.8` is a cautious default; lower it for stronger protection.        |
| `maxChurnRatio`      | Optional cap on additions plus removals.                                                                                                              | Use it to prevent wholesale same-size replacements.                   |
| `minRetainedItems`   | Optional number of existing playlist occurrences that must survive.                                                                                   | Useful for queues you want to change gradually.                       |
| `maxUnknownRemovals` | Allowed removals of tracks or unavailable/unknown playlist entries.                                                                                   | Default behavior is conservative: zero.                               |
| `updateDescription`  | Writes Spotauto’s managed playlist summary after a changed sync, or replaces an older Spotauto description: episode count, show count, and sync date. | Leave enabled for a useful ownership and queue-status marker.         |
| `ordering`           | Tier, sequence, variety, and stability policy.                                                                                                        | Omit it for the recommended balanced resume-first queue.              |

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

The following is a small, useful starting point. Omitted policy blocks receive the safe defaults
described below; add an override only when it changes the queue you want.

```yaml
version: 2

spotify:
  clientId: your-spotify-client-id
  market: SE # optional two-letter market

playlist:
  id: https://open.spotify.com/playlist/your-playlist-id
  maxItems: 50
  # Default ordering: resume first, balanced newest-first episodes, stable retained positions.

shows:
  - source: https://open.spotify.com/show/your-show-id
    eligibility:
      excludeTitle: [trailer, preview]
      maxAge: 30d

  - source: spotify:show:your-show-id
    allocation: { min: 1, target: 3, max: 5, weight: 2 }
    eligibility: { includePlayed: true }
```

### Shows: source, eligibility, and allocation

Each show needs only a Spotify `source`. The `eligibility` and `allocation` blocks are optional.
`key` and `nickname` are optional report labels; `tags` let tiers target categories of shows.
`scanLimit` controls how far back Spotauto looks, not how many episodes are selected.

| Block / field               | Meaning                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------- |
| `eligibility.includePlayed` | Include episodes Spotify marks fully played. Defaults to `false`.                                       |
| `eligibility.excludeTitle`  | Case-insensitive title substrings to reject, for example `trailer` or `preview`.                        |
| `eligibility.maxAge`        | Age ceiling such as `36h`, `14d`, or `30d`. Omit for no age filter.                                     |
| `allocation.min`            | Reserved slots when that show has eligible episodes. Defaults to `0`.                                   |
| `allocation.target`         | Soft goal: sources below target are preferred. Defaults to `5`.                                         |
| `allocation.max`            | Hard per-show ceiling after filtering. Defaults to `10`.                                                |
| `allocation.weight`         | Relative share among otherwise competing shows. `2` gets roughly twice as many fair-share turns as `1`. |

`min`, `target`, and `max` must satisfy `min <= target <= max`. A shortage of eligible episodes
never blocks other shows from filling the playlist. Use `max` to stop prolific feeds from taking
over; use `weight` only when you deliberately want a larger share.

### Ordering tiers and stability

Tiers are an ordered list. A tier can match a playback state, any show tag, or both; an omitted
matcher matches all remaining episodes. `limit` caps that tier’s total contribution, while
`perShowLimit` caps the contribution from each matching show. Episodes left by either cap remain
available to later tiers.

```yaml
ordering:
  sequence: { mode: smooth-weighted-fair, direction: newest-first }
  inProgress: always # always | latest-from-show | never
  tiers:
    - name: resume
      playback: in-progress
    - name: urgent-news
      tagsAny: [news]
      limit: 6
      perShowLimit: 2
    - name: fresh
      playback: unplayed
    - name: remainder
  maxConsecutiveSameShow: 1
  minimizeMoves: true
  preserveInProgressPosition: true
```

`maxConsecutiveSameShow` is best for varied queues; it relaxes only when no other show can fill
the next slot. `minimizeMoves` preserves the relative order of retained episodes within a tier.
`preserveInProgressPosition` adds the same protection for retained in-progress episodes. Both
make daily syncs less jumpy without allowing a lower-priority tier to bypass a higher one.

`inProgress` controls whether an episode can enter a tier with `playback: in-progress`:

- `always` (default) gives every resumed episode that tier’s priority.
- `latest-from-show` gives a resumed episode priority only when no newer eligible episode exists
  from the same show. This is useful for sleep queues where a resume point may simply mean you
  fell asleep, rather than that the episode is more important.
- `never` treats resumed episodes like ordinary episodes; they can still be selected by a later
  catch-all tier such as `remainder`.

### Common ordering recipes

The old presets map to an explicit tier priority plus a `sequence` mode. Apply one of these
under `playlist.ordering`; keep the `remainder` tier so unmatched eligible episodes are not
dropped.

**Balanced queue (recommended; replacement for round-robin)**

```yaml
sequence: { mode: smooth-weighted-fair, direction: newest-first }
maxConsecutiveSameShow: 1
tiers:
  - { name: resume, playback: in-progress }
  - { name: fresh, playback: unplayed }
  - { name: remainder }
```

Shows take turns according to `allocation.weight`, with `min` and `target` preferences. This
is the best default for a mixed listening queue.

**Resume first, then balanced fresh episodes**

```yaml
sequence: { mode: smooth-weighted-fair, direction: newest-first }
tiers:
  - { name: resume, playback: in-progress }
  - { name: fresh, playback: unplayed }
  - { name: remainder }
```

This is also the built-in default. Add a `limit` to `resume` if unfinished episodes should not
consume the whole queue.

**Newer episode beats a stale resume point (sleep-podcast queue)**

```yaml
sequence: { mode: smooth-weighted-fair, direction: newest-first }
    inProgress: latest-from-show
tiers:
  - { name: resume, playback: in-progress }
  - { name: fresh, playback: unplayed }
  - { name: remainder }
```

If a show has an unfinished older episode and a newer release, the newer release enters `fresh`
first; the stale resumed episode remains eligible through `remainder`. If the unfinished episode
is the show’s newest eligible release, it still enters `resume` first.

**One episode from each preferred show, then a fair mixed queue**

```yaml
shows:
  - source: spotify:show:your-preferred-show
    tags: [preferred]
  - source: spotify:show:another-show

playlist:
  ordering:
    inProgress: never
    tiers:
      - { name: preferred-lead, tagsAny: [preferred], perShowLimit: 1 }
      - { name: everyone-else }
```

The first tier reserves one queue position for each preferred show. The catch-all tier then
receives every remaining episode, including the rest of those shows, and applies smooth weighted
fairness with the other shows. Episodes remain newest-first, so an old resume point never
outranks a newer release. `never` prevents any global resume tier from changing that behavior.

Increase `perShowLimit` to reserve a longer lead-in from each preferred show. Use `limit` only
when the entire lead-in needs a shared total cap.

**Newest releases first across all shows (replacement for chronological)**

```yaml
sequence: { mode: release-date, direction: newest-first }
maxConsecutiveSameShow: 100 # omit or raise this for strict global date order
tiers:
  - { name: all }
```

**Oldest releases first across all shows**

```yaml
sequence: { mode: release-date, direction: oldest-first }
maxConsecutiveSameShow: 100
tiers:
  - { name: all }
```

**Show blocks (replacement for grouped)**

```yaml
sequence: { mode: source, direction: newest-first }
maxConsecutiveSameShow: 100
tiers:
  - { name: all }
```

`source` follows the `shows:` list order, then orders each show’s episodes by `direction`.
For the date and source recipes, omit `maxConsecutiveSameShow` (or set it high) when you want
their order to be exact; a low value intentionally trades strict ordering for variety.

### A safe first-run workflow

1. Run `spotauto init` and choose a dedicated private playlist.
2. Read the generated YAML, add a `nickname` or `key` only if you want shorter report labels, and start with small `max` values.
3. Run `spotauto doctor` to verify Spotify access, scopes, and playlist ownership.
4. Run `spotauto plan --explain --verbose` until the selected order matches your intent.
5. Run `spotauto sync --dry-run`, then `spotauto sync`.
6. Only then enable the systemd timer.

### The remaining configuration blocks

- `spotify.clientId` identifies your Spotify Developer application. `market` is optional and
  controls Spotify availability and metadata for show fetches.
- `notifications` is optional. It sends native Discord webhook messages from a named credential;
  keep the URL out of YAML and use `duplicateSuppression` to avoid repeated alerts.
- `web` is optional. It enables the management UI; any non-loopback deployment needs HTTPS via
  `externalUrl` and a named management-token credential.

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
spotauto auth [--loopback|--hosted]
spotauto doctor [--non-interactive]
spotauto plan [--explain] [--json] [--non-interactive]
spotauto sync [--dry-run] [--json] [--non-interactive]
spotauto serve [--host 127.0.0.1] [--port 8787] [--unix /run/spotauto/backend.sock]
spotauto notify --source spotauto-sync.service --non-interactive
spotauto logout
spotauto migrate-env --output config.yaml
```

For a headless server, add `https://svemat01.github.io/spot-auto/auth/` to your Spotify app’s redirect
URI allowlist, then run `spotauto auth`. Open the printed URL on any device and paste the
compact result shown by the callback page into SSH. The page is static and local-only; Spotauto
keeps the PKCE verifier on the server and validates the returned state before exchanging the code.
Use `--loopback` for the original temporary local callback listener, or `--manual-redirect https://your-callback/` for a self-hosted callback instead.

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

The v1 notifier sends native Discord incoming-webhook messages. It suppresses repeated identical
failures, repeats unresolved authorization reminders at the configured interval, and sends one
recovery message after a later healthy result. Messages use Discord Components V2, with a colored
container and text-display components; no Discord bot or application is required.

Create an incoming webhook in the target Discord channel, then keep its URL out of YAML:

```yaml
notifications:
  enabled: true
  webhookCredential: discord-webhook
```

```sh
export SPOTAUTO_CREDENTIAL_DISCORD_WEBHOOK='https://discord.com/api/webhooks/...'
```

The provided systemd sync unit invokes `spotauto notify` on sync failure. Warnings are still
reported locally but are not notification triggers yet.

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
