# Reimplement Spotify Podcast AutoPlaylister in TypeScript and Bun

## Role

Act as a senior TypeScript, Bun, CLI, OAuth, Linux, and systemd engineer.

Reimplement the existing project:

`https://github.com/svemat01/spotifyPodcastAutoPlaylister`

The existing Go implementation is small and may be used as behavioral reference, but the new version should be a clean implementation rather than a line-by-line port.

The primary user is likely to be the only person running this tool. Optimize for:

- Reliability on a personal Linux server.
- Simple unattended operation.
- Clear failure reporting.
- Easy Spotify reauthorization.
- Low operational complexity.
- Maintainable, strongly typed TypeScript.
- Useful local CLI and management UI.
- Good tests and CI.

Do not turn this into a hosted multi-user SaaS application.

---

# 1. Product objective

Build a tool called `spotauto` that maintains a Spotify playlist containing recent podcast episodes from a configured list of Spotify shows.

The normal deployment is:

1. `spotauto sync` runs as a short-lived systemd oneshot service.
2. A systemd timer invokes it on a schedule.
3. The process fetches recent episodes, filters and orders them, computes a playlist plan, and updates Spotify.
4. The process exits immediately after completing.
5. If Spotify authorization has expired or another failure occurs, it must exit promptly, persist actionable status, and trigger a notification.
6. An on-demand management web UI allows the user to:

   - Inspect status.
   - Renew Spotify authorization.
   - Preview a sync.
   - Trigger a manual sync.
   - Inspect the latest result.

The scheduled process must never wait for human input or an OAuth callback.

---

# 2. Non-negotiable technical decisions

Use the following stack:

- Runtime and package manager: Bun.
- Language: strict TypeScript.
- Spotify access: direct `fetch` calls.
- Runtime validation: Valibot.
- Expected error handling: `better-result`.
- CLI framework: Citty.
- Interactive setup prompts: `@clack/prompts`.
- Configuration format: YAML using Bun’s built-in YAML parser.
- Unit and integration tests: `bun:test`.
- Formatting: Oxfmt.
- Linting: Oxlint, including type-aware rules.
- Type checking: a separate `tsc --noEmit` command.
- Executable packaging: `bun build --compile`.
- Linux scheduling: systemd timer and oneshot service.
- Management HTTP server: `Bun.serve`.
- Persistent podcast state: none.
- Operational state: small atomic JSON files only.
- Database: none in v1.

Do not use:

- The official Spotify TypeScript SDK.
- `spotify-web-api-node`.
- A general Spotify SDK.
- Express, Hono, Fastify, React, Next.js, Vite, or another web framework.
- SQLite or another database.
- Vitest unless a genuine Bun test-runner incompatibility is discovered.
- ESLint or Prettier.
- An internal JavaScript cron scheduler.
- A permanently running synchronization daemon.

Pin exact dependency versions in `package.json` and commit `bun.lock`.

Verify current Bun, Spotify Web API, Oxc, TypeScript, Valibot, Citty, Clack, and `better-result` APIs against their official current documentation before implementing. Spotify’s API has changed materially since the original project was written.

---

# 3. Spotify API strategy

## 3.1 Direct client

Implement a narrow internal Spotify REST client using injected `fetch`.

Do not wrap an SDK.

The initial client should support only the operations required by the application:

```ts
interface SpotifyClient {
  getCurrentUser(signal?: AbortSignal): Promise<Result<SpotifyUser, SpotifyClientError>>;

  getShowEpisodes(
    showId: SpotifyShowId,
    options: {
      limit: number;
      offset: number;
      market?: string;
      signal?: AbortSignal;
    },
  ): Promise<Result<SpotifyEpisodePage, SpotifyClientError>>;

  getPlaylist(
    playlistId: SpotifyPlaylistId,
    signal?: AbortSignal,
  ): Promise<Result<SpotifyPlaylist, SpotifyClientError>>;

  getAllPlaylistItems(
    playlistId: SpotifyPlaylistId,
    signal?: AbortSignal,
  ): Promise<Result<readonly SpotifyPlaylistItem[], SpotifyClientError>>;

  replacePlaylistItems(
    playlistId: SpotifyPlaylistId,
    uris: readonly SpotifyEpisodeUri[],
    signal?: AbortSignal,
  ): Promise<Result<PlaylistSnapshot, SpotifyClientError>>;

  createPlaylist(
    input: CreatePlaylistInput,
    signal?: AbortSignal,
  ): Promise<Result<SpotifyPlaylist, SpotifyClientError>>;

  updatePlaylistDetails(
    playlistId: SpotifyPlaylistId,
    input: UpdatePlaylistDetailsInput,
    signal?: AbortSignal,
  ): Promise<Result<void, SpotifyClientError>>;
}
```

Use the current Spotify playlist `items` endpoints. Do not use obsolete `/tracks` playlist routes.

Verify every endpoint against Spotify’s current official Web API documentation before implementation.

Expected endpoint categories include:

- OAuth authorization and token exchange.
- OAuth access-token refresh.
- Current user profile.
- Show episodes.
- Playlist metadata.
- Playlist items.
- Replace playlist items.
- Create playlist for current user.
- Update playlist details.

## 3.2 Runtime response validation

Every external response must be treated as untrusted.

For each Spotify endpoint:

1. Parse the response body safely.
2. Validate successful responses with a focused Valibot schema.
3. Convert invalid responses into a typed `SpotifyResponseValidationError`.
4. Preserve enough diagnostic context to debug the endpoint without logging tokens.

Do not create a giant model of the entire Spotify API. Define only the response fields needed by Spotauto.

## 3.3 Fetch injection

The HTTP client must accept an injected fetch implementation:

```ts
type Fetch = typeof globalThis.fetch;

class SpotifyHttpClient {
  constructor(
    private readonly fetch: Fetch,
    private readonly tokenManager: TokenManager,
  ) {}
}
```

This is required for deterministic tests.

## 3.4 Request policy

Every Spotify request must have a finite timeout.

Implement a Spotify-specific request policy with the following behavior:

- On `401`:

  - Refresh the access token once.
  - Retry the original request once.
  - If refresh fails, return `AuthRequiredError`.

- On ordinary `429`:

  - Parse and respect `Retry-After`.
  - Retry at most twice.
  - Add a small jitter.
  - Do not retry indefinitely.

- On Spotify Development Mode quota exhaustion:

  - Detect the current structured quota-exceeded response.
  - Return `SpotifyQuotaExceededError`.
  - Do not retry.

- On temporary `5xx`:

  - Retry safe or idempotent operations with capped exponential backoff.
  - Do not blindly retry non-idempotent operations.

- On `403`:

  - Distinguish likely missing scope, playlist ownership, and permission failures where possible.

- On `404`:

  - Return a resource-specific typed error.

- On malformed error responses:

  - Preserve the HTTP status and a safe excerpt.
  - Never assume the body follows the expected Spotify schema.

Do not rely on `better-result`’s generic retry helper for Spotify `429` handling because Spotify’s dynamic `Retry-After` value must control the delay.

---

# 4. Spotify authorization

## 4.1 Authorization flow

Use Authorization Code with PKCE.

Do not require or embed a Spotify client secret.

Required behavior:

1. Generate a cryptographically secure PKCE verifier.
2. Derive the SHA-256 code challenge.
3. Generate a cryptographically secure OAuth state.
4. Start an authorization session.
5. Validate state before exchanging the authorization code.
6. Exchange the code for tokens.
7. Persist the refresh token atomically.
8. Verify the authenticated Spotify user.
9. Verify required scopes.
10. Close or complete the authorization session.

## 4.2 Authorization modes

Support two modes.

### Loopback CLI mode

Used by:

```bash
spotauto auth
```

Behavior:

- Bind only to `127.0.0.1`.
- Use a dynamically allocated local port.
- Use a callback such as:

```text
http://127.0.0.1:<port>/auth/callback
```

- Print the authorization URL.
- Attempt to open the default browser using `Bun.spawn`.
- Continue to work when browser opening fails.
- Apply a finite callback timeout, such as ten minutes.
- Shut down the temporary server after success, failure, or timeout.

### Hosted web mode

Used by the management UI.

Configuration contains a stable external URL:

```yaml
web:
  externalUrl: https://spotauto.example.ts.net
```

The callback becomes:

```text
https://spotauto.example.ts.net/auth/callback
```

Never derive this callback from an untrusted incoming `Host` or forwarded header. Always derive it from the configured external URL.

## 4.3 Noninteractive rule

The following commands must always be noninteractive:

```bash
spotauto sync
spotauto plan --non-interactive
spotauto doctor --non-interactive
spotauto notify
```

If authorization is missing, expired, revoked, or lacks required scopes, these commands must:

1. Return a typed `AuthRequiredError`.
2. Persist an actionable status record.
3. Create an `auth-required` marker.
4. Exit promptly with exit code `3`.
5. Never open a browser.
6. Never start an OAuth callback listener.
7. Never wait for input.

This is one of the most important requirements in the project.

## 4.4 Token handling

Store:

```ts
type StoredCredentials = {
  version: 1;
  clientId: string;
  refreshToken: string;
  grantedScopes: readonly string[];
  authorizedAt: string;
  refreshTokenExpiresAt?: string;
  spotifyUserId?: string;
};
```

Implement a `CredentialStore` interface:

```ts
interface CredentialStore {
  read(): Promise<Result<StoredCredentials | null, CredentialStoreError>>;
  write(credentials: StoredCredentials): Promise<Result<void, CredentialStoreError>>;
  remove(): Promise<Result<void, CredentialStoreError>>;
}
```

Required credential sources, in priority order:

1. Environment or systemd credential override.
2. Protected credential file.

An OS-native secret store through `Bun.secrets` may be implemented behind the same interface, but it must remain optional because the API and platform support may vary.

Credential file requirements:

- Stored outside the repository.
- Mode `0600` on Unix.
- Written to a temporary file.
- Atomically renamed into place.
- Never partially overwritten.
- Never printed in logs.
- Never returned by the web UI.

---

# 5. Spotify scopes

Request only the required current scopes.

Expected capabilities include:

- Reading the current user.
- Reading private playlist data when needed.
- Modifying private playlists.
- Modifying public playlists.
- Reading podcast playback position.

Verify the exact current scope names in Spotify’s official documentation.

The tool must verify after authorization that all configured capabilities have corresponding scopes.

If a new feature requires a new scope, `doctor` must identify that reauthorization is required.

---

# 6. Played episode filtering

Use Spotify’s user playback state.

Do not maintain a local episode-playback database.

Classify each episode as:

```ts
type PlaybackState = 'completed' | 'in-progress' | 'unplayed' | 'unknown';
```

Suggested classification:

- `fully_played === true` → `completed`
- `fully_played === false && resume_position_ms > 0` → `in-progress`
- `fully_played === false && resume_position_ms === 0` → `unplayed`
- missing playback information → `unknown`

Unknown playback state must remain eligible by default. Do not assume missing state means completed.

## 6.1 `take` semantics

A show configuration such as:

```yaml
take: 5
```

means:

> Select up to five eligible episodes after all filtering.

It must not mean:

> Fetch exactly five episodes and then remove completed ones.

Use a configurable scan limit:

```yaml
shows:
  - source: https://open.spotify.com/show/...
    take: 5
    scanLimit: 50
```

Algorithm:

1. Fetch enough recent episodes up to `scanLimit`.
2. Follow Spotify pagination when necessary.
3. Classify playback state.
4. Apply completion, title, age, and availability filters.
5. Select the first `take` eligible episodes.

Per-show override:

```yaml
includePlayed: true
```

This disables completed-episode filtering for that show.

---

# 7. Configuration

## 7.1 YAML

Use Bun’s built-in YAML parser.

Read configuration as external runtime data through `Bun.file(...).text()` and `Bun.YAML.parse(...)`.

Do not statically import the user’s YAML file because compiled Bun builds may inline imported assets.

Validate the complete configuration with Valibot.

## 7.2 Discovery order

Suggested configuration discovery order:

1. `--config <path>`
2. `SPOTAUTO_CONFIG`
3. `$CONFIGURATION_DIRECTORY/config.yaml`
4. Platform-specific user configuration directory

Suggested state-directory discovery:

1. `SPOTAUTO_STATE_DIR`
2. `$STATE_DIRECTORY`
3. Platform-specific user state directory

Suggested runtime-directory discovery:

1. `SPOTAUTO_RUNTIME_DIR`
2. `$RUNTIME_DIRECTORY`
3. A safe platform-specific temporary directory

## 7.3 Versioning

Every configuration file must include:

```yaml
version: 1
```

Implement explicit migration infrastructure:

```ts
function migrateConfig(input: unknown): Result<ConfigV1, ConfigMigrationError>;
```

Do not rely on loose heuristics to infer unknown future versions.

## 7.4 Suggested configuration schema

```yaml
version: 1

spotify:
  clientId: your-spotify-client-id
  market: SE

playlist:
  id: https://open.spotify.com/playlist/...
  strategy: round-robin
  maxItems: 50

  skipFullyPlayed: true
  inProgressFirst: true
  allowEmpty: false
  exclusive: true

  updateDescription: true

shows:
  - source: https://open.spotify.com/show/...
    take: 5
    scanLimit: 50
    priority: normal

  - source: spotify:show:123456
    take: 3
    scanLimit: 25
    priority: high
    excludeTitle:
      - trailer
      - preview
    maxAge: 30d

  - source: 123456
    take: 2
    includePlayed: true

notifications:
  enabled: true
  webhookCredential: spotauto-notification-webhook
  duplicateSuppression: 24h
  authReminderInterval: 72h

web:
  enabled: true
  externalUrl: https://spotauto.example.ts.net
  idleTimeout: 15m
```

Use a clear duration parser for values such as:

```text
30s
15m
24h
30d
```

Reject ambiguous or invalid durations.

## 7.5 Spotify resource parsing

Accept show and playlist identifiers in these forms:

- Raw Spotify ID.
- Spotify URI.
- Open Spotify URL.

Normalize immediately into branded types:

```ts
type SpotifyShowId = string & {
  readonly __brand: 'SpotifyShowId';
};

type SpotifyPlaylistId = string & {
  readonly __brand: 'SpotifyPlaylistId';
};

type SpotifyEpisodeUri = string & {
  readonly __brand: 'SpotifyEpisodeUri';
};
```

Reject URLs or URIs for the wrong Spotify resource type.

---

# 8. Playlist planning

Planning must be pure and separate from mutation.

Suggested high-level flow:

```ts
const currentPlaylist = await spotify.getAllPlaylistItems(...);
const candidates = await fetchEpisodeCandidates(...);
const plan = buildPlaylistPlan(config, currentPlaylist, candidates);
const validatedPlan = validatePlaylistPlan(plan, config.playlist);
await applyPlaylistPlan(spotify, validatedPlan);
```

## 8.1 Plan model

```ts
type PlaylistPlan = {
  current: readonly PlaylistEntry[];
  desired: readonly PlannedEpisode[];

  added: readonly PlannedEpisode[];
  removed: readonly PlaylistEntry[];
  retained: readonly PlannedEpisode[];

  excluded: readonly ExcludedEpisode[];
  warnings: readonly PlanWarning[];
};
```

Exclusion reasons should be explicit:

```ts
type ExclusionReason =
  | 'fully-played'
  | 'title-filter'
  | 'too-old'
  | 'outside-retention'
  | 'unavailable'
  | 'duplicate'
  | 'scan-limit';
```

## 8.2 Strategies

Implement these pure ordering strategies:

- `grouped`
- `chronological`
- `oldest-first`
- `round-robin`
- `in-progress-first`

`round-robin` should be the default.

Strategy behavior must be deterministic.

## 8.3 Priorities

Support per-show priority:

```yaml
priority: low | normal | high
```

For round-robin ordering, higher-priority shows may receive more frequent slots, but the algorithm must remain deterministic and documented.

A reasonable weighting is:

- low: 1
- normal: 2
- high: 3

Do not allow one show to permanently starve others.

## 8.4 Title filtering

Support case-insensitive substring exclusion:

```yaml
excludeTitle:
  - trailer
  - preview
```

Do not add regular expressions in v1.

## 8.5 Age filtering

Support optional `maxAge`.

Use the episode release date and the injected application clock.

## 8.6 Deduplication

Deduplicate by Spotify episode URI.

If duplicates occur across configuration entries, preserve the first occurrence according to deterministic planning order and record later duplicates as excluded.

## 8.7 No-op sync

Fetch the current playlist and compare the complete ordered URI sequence.

If current and desired URIs are identical:

- Do not mutate Spotify.
- Return a successful `unchanged` result.
- Update the last-run status.

## 8.8 Playlist ownership model

The default is a dedicated, tool-owned playlist.

During setup, offer:

```text
Create a dedicated managed playlist
Adopt an existing playlist
```

Adopting an existing playlist requires an explicit warning that Spotauto may replace all playlist contents.

In v1, `exclusive: true` means Spotauto owns the entire ordered playlist.

Do not attempt to infer which entries were manually added.

## 8.9 Safety rules

Before mutating Spotify, validate:

- Desired item count is not greater than 100.
- Empty replacement is forbidden unless `allowEmpty: true`.
- The target playlist is accessible.
- The target playlist is writable by the current user.
- A non-exclusive playlist is not replaced accidentally.
- The number of removals is not suspicious relative to configured policy.

Provide a `PlaylistSafetyError` with a specific reason.

Cap v1 playlists at 100 items. Do not implement multi-call partial replacement in the first version.

---

# 9. Error handling with `better-result`

Use `better-result` for expected and recoverable failures.

Use:

- `Result<T, E>`
- `Result.try`
- `Result.tryPromise`
- `Result.gen`
- `Result.await`
- `TaggedError`
- Exhaustive error matching

Do not return `null`, `undefined`, magic strings, or booleans for expected failure conditions.

Do not wrap every pure function in `Result`. Pure, total functions may return normal values.

Thrown exceptions should represent programming defects, violated internal invariants, or unrecoverable panic conditions. Expected operational failures must be typed results.

## 9.1 Suggested errors

Create focused tagged errors such as:

```ts
ConfigNotFoundError;
ConfigParseError;
ConfigValidationError;
ConfigMigrationError;

CredentialStoreError;
AuthRequiredError;
AuthDeniedError;
AuthStateMismatchError;
AuthCallbackTimeoutError;
TokenExchangeError;

SpotifyNetworkError;
SpotifyHttpError;
SpotifyRateLimitError;
SpotifyQuotaExceededError;
SpotifyPermissionError;
SpotifyResourceNotFoundError;
SpotifyResponseValidationError;

PlaylistSafetyError;
SyncAlreadyRunningError;

StatusStoreError;
NotificationError;
WebSecurityError;
```

Errors should carry actionable structured fields rather than only a message.

Example:

```ts
class SpotifyHttpError extends TaggedError('SpotifyHttpError')<{
  method: string;
  path: string;
  status: number;
  spotifyMessage?: string;
  requestId?: string;
  message: string;
}>() {}
```

Never put access tokens or refresh tokens in error properties.

## 9.2 Command orchestration

Use `Result.gen` where it improves readability:

```ts
const result = await Result.gen(async function* () {
  const config = yield* Result.await(loadConfig(options));
  const credentials = yield* Result.await(loadCredentials(config));
  const spotify = yield* Result.await(createSpotifyClient(config, credentials));
  const plan = yield* Result.await(buildRemotePlaylistPlan(spotify, config));
  const validated = yield* validatePlaylistPlan(plan, config.playlist);
  const applied = yield* Result.await(applyPlaylistPlan(spotify, validated));

  return Result.ok(applied);
});
```

At the CLI and web boundary, exhaustively translate errors into:

- Human-readable output.
- JSON output.
- HTTP responses.
- Exit codes.
- Operational status.

---

# 10. CLI

Use Citty.

Recommended command tree:

```text
spotauto init
spotauto auth
spotauto doctor
spotauto plan
spotauto sync
spotauto serve
spotauto notify
spotauto logout
spotauto migrate-env
```

## 10.1 Global options

```text
--config <path>
--json
--verbose
--quiet
--no-color
```

Where useful:

```text
--non-interactive
--explain
--dry-run
```

## 10.2 `init`

Interactive setup using Clack.

Flow:

1. Ask for Spotify client ID.
2. Authenticate through PKCE.
3. Select an existing playlist or create a dedicated playlist.
4. Accept one or more Spotify show URLs, URIs, or IDs.
5. Configure `take` and scan limits.
6. Select ordering strategy.
7. Configure played-episode filtering.
8. Configure the management URL if desired.
9. Write YAML configuration atomically.
10. Run `doctor`.
11. Display an initial plan.
12. Offer to perform the first sync.

## 10.3 `auth`

Renew or establish Spotify authorization.

Support:

```bash
spotauto auth
spotauto auth --hosted
```

Hosted authorization may print or open the configured management UI.

## 10.4 `doctor`

Validate without changing Spotify:

- Config location and schema.
- Credential availability.
- Credential expiry.
- Required scopes.
- Current Spotify user.
- Target playlist existence and write access.
- Every configured show.
- Playback-position availability.
- State-directory write permissions.
- Notification configuration.
- Management URL configuration.

Human example:

```text
✓ Configuration loaded
✓ Spotify credentials available
✓ Authenticated as jakob
✓ Required scopes granted
✓ Playlist writable
✓ 8 configured shows accessible
✓ Playback position available
! Spotify authorization expires in 18 days
```

## 10.5 `plan`

Calculate but never apply changes.

Support:

```bash
spotauto plan
spotauto plan --explain
spotauto plan --json
```

`--explain` should show why episodes were excluded.

## 10.6 `sync`

Calculate, validate, and apply a plan.

Support:

```bash
spotauto sync
spotauto sync --dry-run
spotauto sync --json
```

`--dry-run` must perform the same planning and validation as a real sync but never mutate Spotify.

## 10.7 `serve`

Start the management UI.

Support:

```bash
spotauto serve --host 127.0.0.1 --port 8787
spotauto serve --unix /run/spotauto/backend.sock
spotauto serve --idle-timeout 15m
```

## 10.8 `notify`

Read the latest persisted status and send the configured failure or recovery notification.

This command is intended for systemd `OnFailure=` handling.

## 10.9 `logout`

Remove locally stored Spotify credentials.

Do not modify the playlist.

## 10.10 `migrate-env`

Convert old project configuration:

```text
SPOTIFY_ID
SPOTIFY_SECRET
SPOTIFY_REDIRECT_URI
SPOTIFY_SHOWS
SPOTIFY_PLAYLIST_ID
PORT
```

into the new YAML structure.

The old client secret should not be migrated into the new config because PKCE does not need it.

---

# 11. Output and exit codes

Create a reporter abstraction.

```ts
interface Reporter {
  info(message: string): void;
  warn(message: string): void;
  success(message: string): void;
  error(message: string): void;
  event(event: AppEvent): void;
}
```

Implement:

- Human reporter.
- JSON reporter.
- Quiet reporter where appropriate.

Business logic must not directly call `console.log`.

## 11.1 Stable JSON output

JSON output is a public interface and should be versioned.

Example:

```json
{
  "version": 1,
  "status": "updated",
  "playlistId": "abc123",
  "previousCount": 31,
  "currentCount": 27,
  "added": 4,
  "removed": 8,
  "retained": 23,
  "snapshotId": "..."
}
```

## 11.2 Exit codes

Use stable exit codes:

```text
0  Success, including unchanged
1  General operational failure
2  Invalid command or configuration
3  Authentication required
4  Safety policy prevented synchronization
5  Synchronization already running
```

Document these codes.

---

# 12. Operational state

No local database is required.

Store only small operational files under the state directory.

Suggested files:

```text
status.json
notification-state.json
auth-required
```

Suggested runtime file:

```text
sync.lock
```

## 12.1 Last-run status

Use an atomic JSON structure similar to:

```ts
type OperationalStatus = {
  version: 1;
  status: 'never-run' | 'success' | 'unchanged' | 'auth-required' | 'failed' | 'running';

  reason?: string;
  message: string;

  startedAt?: string;
  completedAt?: string;

  playlistId?: string;
  previousCount?: number;
  currentCount?: number;
  added?: number;
  removed?: number;
  retained?: number;

  managementUrl?: string;
  errorTag?: string;
};
```

All writes must be atomic.

## 12.2 Auth-required marker

When a definite authorization failure occurs, create:

```text
auth-required
```

Subsequent timer executions may detect this marker and fail immediately rather than repeatedly calling Spotify.

Successful authorization removes the marker.

## 12.3 Synchronization lock

Prevent timer and web-triggered syncs from overlapping.

Use an atomic lock directory or equivalent robust filesystem lock.

Store metadata:

```json
{
  "pid": 1234,
  "startedAt": "2026-07-30T20:13:42Z",
  "source": "systemd-timer"
}
```

A second sync returns `SyncAlreadyRunningError`.

Only reclaim a stale lock after verifying:

- The recorded process no longer exists.
- The lock exceeds a conservative age threshold.

---

# 13. Notifications

Implement a small notification abstraction:

```ts
interface Notifier {
  send(notification: Notification): Promise<Result<void, NotificationError>>;
}
```

Required implementation:

- Generic JSON webhook notifier.

Optional straightforward adapters:

- ntfy.
- Gotify.

Do not implement Slack, Discord, email, and many providers directly in v1 unless they can be expressed through the generic webhook.

Notification webhook secrets must be loaded from:

- A systemd credential.
- An environment variable.
- Another credential store.

Do not put secrets directly in YAML.

## 13.1 Deduplication

Avoid failure spam.

Persist a fingerprint and timestamp.

Suggested behavior:

- Send immediately when the failure type changes.
- Suppress identical notifications for 24 hours.
- Repeat unresolved authentication failures every 72 hours.
- Send one recovery notification after a later successful sync.

This operational state is allowed. Do not use it to track whether podcast episodes have been played.

## 13.2 Failure notification

Notifications should include:

- Concise reason.
- Time.
- Service name or host.
- Exit code.
- Management URL.
- Suggested action.

Example:

```text
Spotauto requires Spotify reauthorization.

Reason: Refresh token expired
Last attempted sync: 2026-07-30 21:00
Open: https://spotauto.example.ts.net/
```

---

# 14. Management web UI

Use `Bun.serve`.

Do not use a frontend framework.

Use:

- Server-rendered HTML.
- Small static CSS.
- Minimal client JavaScript.
- Fetch-based POST forms where useful.
- Progressive enhancement.

Suggested routes:

```text
GET  /
GET  /health
GET  /api/status

POST /auth/start
GET  /auth/callback

POST /plan
POST /sync

GET  /runs/latest
```

## 14.1 Dashboard

Display:

- Spotify authentication state.
- Spotify user.
- Authorization expiry warning.
- Required scopes.
- Last sync result.
- Current playlist item count.
- Added, removed, and retained counts.
- Latest error.
- Management actions.

Actions:

- Renew Spotify authorization.
- Preview next sync.
- Trigger manual sync.
- Run doctor.

## 14.2 Long-running actions

A manual sync may take longer than a simple request.

The first implementation may return a rendered completion page after the operation.

Server-Sent Events for progress are optional, not required.

## 14.3 Idle shutdown

Support an idle timeout.

The server may exit only when:

- No active HTTP requests exist.
- No OAuth session exists.
- No plan or sync operation exists.
- The configured idle duration has elapsed.

An active authorization session must prevent idle shutdown.

Set an absolute systemd runtime maximum as a secondary safeguard.

## 14.4 Security

The web UI must be local-only by default.

Allowed default bindings:

- `127.0.0.1`
- Unix-domain socket
- Explicitly configured private interface

Never default to `0.0.0.0`.

Require protection when exposed through a reverse proxy or Tailscale.

Implement at least one of:

- Static management token loaded from credentials.
- Trusted reverse-proxy authentication with an explicit allowlist.

A static token implementation is preferable for v1.

Requirements:

- Never put management tokens in URLs.
- Use secure cookies after token authentication.
- Use `HttpOnly`.
- Use `SameSite=Strict`.
- Use `Secure` when external URL uses HTTPS.
- Add CSRF protection to state-changing routes.
- Use POST for authorization initiation and synchronization.
- Rate-limit authorization attempts.
- Never expose Spotify refresh tokens.
- Never trust forwarded headers unless the proxy is explicitly configured and trusted.

Document that Traefik or Tailscale should protect the management endpoint.

---

# 15. Systemd deployment

Systemd is the primary documented server deployment.

Cron remains a documented fallback.

Create deployment files under:

```text
deploy/systemd/
```

Required units:

```text
spotauto-sync.service
spotauto-sync.timer
spotauto-notify@.service
spotauto-web-backend.service
spotauto-web.socket
spotauto-web-proxy.service
```

Also include deployment documentation.

## 15.1 Synchronization service

The sync unit should:

- Use `Type=oneshot`.
- Run as a dedicated `spotauto` user.
- Wait for network-online target.
- Use:

  - `ConfigurationDirectory=spotauto`
  - `StateDirectory=spotauto`
  - `RuntimeDirectory=spotauto`

- Run:

  - `spotauto sync --json`

- Trigger notification through `OnFailure=`.
- Use service hardening.
- Never restart in a tight loop.

Suggested hardening direction:

```ini
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
```

Ensure required state and credential paths remain writable or readable.

## 15.2 Timer

Provide a sensible default such as daily at 21:00.

Use:

```ini
Persistent=true
RandomizedDelaySec=2m
```

The schedule must be easy to override with a systemd drop-in.

## 15.3 Notification unit

The notification unit should invoke:

```bash
spotauto notify --source <failed-unit>
```

It reads `status.json`, applies deduplication, and sends the configured notification.

## 15.4 Socket-activated management UI

Use systemd socket activation without requiring Bun to adopt an inherited listener directly.

Use this architecture:

```text
spotauto-web.socket
    ↓
spotauto-web-proxy.service
    ↓
systemd-socket-proxyd
    ↓
/run/spotauto/backend.sock
    ↓
spotauto-web-backend.service
    ↓
spotauto serve --unix /run/spotauto/backend.sock
```

The backend service should:

- Start `spotauto serve` on a Unix-domain socket.
- Exit after the configured idle timeout.
- Avoid running permanently.
- Stay running during an active OAuth session.
- Notify systemd when it has successfully bound the backend socket, if practical.

The proxy should:

- Use `systemd-socket-proxyd`.
- Exit after an idle period.
- Depend on the backend service.
- Preserve the systemd-owned public listening socket.

The public socket should remain available even after the proxy and Bun backend exit, allowing the next HTTP request to activate them again.

Ensure the first incoming request is not lost during backend startup.

Add a Linux integration test or deployment smoke script that verifies:

1. No backend process is running initially.
2. An HTTP request starts the proxy and backend.
3. The request succeeds.
4. The backend exits after idle timeout.
5. A later request starts it again.

Do not make application code depend on systemd. `spotauto serve` must also work normally outside systemd.

---

# 16. Bun features to use

Use Bun-native functionality where it makes the implementation simpler.

Recommended:

- `Bun.serve` for HTTP.
- `Bun.YAML` for configuration parsing.
- `Bun.file` and `Bun.write` for ordinary filesystem operations.
- `Bun.spawn` for opening a browser and invoking system utilities.
- `bun:test`.
- `bun build --compile`.
- Bun color support where suitable.

Do not overuse Bun-specific APIs where portable Node-compatible APIs are clearer or safer.

For credential writes, explicitly implement atomic temporary-file plus rename semantics.

For browser opening:

- macOS: `open`
- Linux: `xdg-open`
- Windows: `cmd /c start`

Always print the authorization URL even when attempting to open a browser.

Respect:

```text
NO_COLOR
```

---

# 17. Project structure

Use a structure close to:

```text
src/
  cli.ts

  app/
    authenticate.ts
    doctor.ts
    plan.ts
    sync.ts
    status.ts

  cli/
    root.ts
    context.ts
    commands/
      init.ts
      auth.ts
      doctor.ts
      plan.ts
      sync.ts
      serve.ts
      notify.ts
      logout.ts
      migrate-env.ts

  config/
    schema.ts
    load.ts
    paths.ts
    migrate.ts
    duration.ts

  auth/
    pkce.ts
    callback-server.ts
    token-manager.ts
    credential-store.ts
    env-credential-store.ts
    file-credential-store.ts

  spotify/
    client.ts
    http-client.ts
    schemas.ts
    types.ts
    errors.ts
    ids.ts

  playlist/
    fetch-candidates.ts
    planner.ts
    diff.ts
    safety.ts
    playback-state.ts
    strategies/
      grouped.ts
      chronological.ts
      oldest-first.ts
      round-robin.ts
      in-progress-first.ts

  web/
    server.ts
    routes.ts
    session.ts
    csrf.ts
    auth.ts
    templates/
      layout.ts
      dashboard.ts
      plan.ts
      error.ts
      auth-complete.ts

  operations/
    status-store.ts
    notification-state.ts
    sync-lock.ts
    auth-required-marker.ts

  notifications/
    notifier.ts
    webhook-notifier.ts

  output/
    reporter.ts
    human-reporter.ts
    json-reporter.ts

  shared/
    errors.ts
    atomic-write.ts
    platform-paths.ts
    clock.ts
    random.ts

test/
  fixtures/
  unit/
  integration/

scripts/
  build.ts

deploy/
  systemd/
    spotauto-sync.service
    spotauto-sync.timer
    spotauto-notify@.service
    spotauto-web.socket
    spotauto-web-proxy.service
    spotauto-web-backend.service
    README.md
```

Avoid circular dependencies.

Business logic under `app/`, `playlist/`, `auth/`, and `spotify/` must not depend on Citty or HTML rendering.

---

# 18. Dependency guidance

Required runtime dependencies:

```text
better-result
citty
valibot
@clack/prompts
```

Required development dependencies:

```text
@types/bun
typescript
oxlint
oxlint-tsgolint
oxfmt
```

Do not add a package when Bun or the standard library already provides a clear implementation.

Every additional runtime dependency must be justified in the pull request or implementation summary.

---

# 19. TypeScript configuration

Use a strict `tsconfig.json`.

Direction:

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "Preserve",
    "moduleResolution": "Bundler",
    "lib": ["ESNext"],
    "types": ["bun"],

    "strict": true,
    "noEmit": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "useUnknownInCatchVariables": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "noPropertyAccessFromIndexSignature": true,

    "verbatimModuleSyntax": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts", "test/**/*.ts", "scripts/**/*.ts"]
}
```

Adjust only when required by the installed current TypeScript version.

Do not weaken strictness to resolve implementation mistakes.

---

# 20. Oxc configuration

Use Oxfmt as the only formatter.

Use Oxlint as the only linter.

Enable import sorting and package.json sorting when supported by the installed Oxfmt version.

Suggested formatter direction:

```json
{
  "printWidth": 100,
  "singleQuote": true,
  "semi": true,
  "sortImports": {
    "enabled": true
  },
  "sortPackageJson": true
}
```

Use type-aware Oxlint rules.

Enable rules covering at least:

- Floating promises.
- Misused promises.
- Exhaustive or safe switch behavior where supported.
- Unused imports and variables.
- Suspicious async patterns.
- Unsafe TypeScript constructs.
- Node protocol imports where appropriate.

Do not enable `no-console` globally because this is a CLI, but direct console usage should be limited to reporter implementations and unavoidable startup boundaries.

Verify Oxc configuration syntax against the exact installed versions.

---

# 21. Package scripts

Provide scripts equivalent to:

```json
{
  "scripts": {
    "dev": "bun run src/cli.ts",
    "start": "bun run src/cli.ts",

    "format": "oxfmt .",
    "format:check": "oxfmt --check .",
    "lint": "oxlint .",
    "typecheck": "tsc --noEmit",

    "test": "bun test",
    "test:watch": "bun test --watch",
    "test:coverage": "bun test --coverage",

    "check": "bun run format:check && bun run lint && bun run typecheck && bun run test",

    "build": "bun run scripts/build.ts",
    "build:local": "bun build ./src/cli.ts --compile --minify --sourcemap --outfile ./dist/spotauto"
  }
}
```

Use a build script for multi-platform targets and artifact naming.

---

# 22. Testing

## 22.1 Unit tests

Cover:

- Spotify URL, URI, and ID parsing.
- Config parsing and validation.
- Config migration.
- Duration parsing.
- Playback-state classification.
- Completed-episode filtering.
- Unknown playback-state behavior.
- `take` after filtering.
- Scan-limit behavior.
- Title filtering.
- Age filtering.
- Deduplication.
- Every ordering strategy.
- Priority weighting.
- Playlist diffing.
- No-op detection.
- Empty-plan safety.
- Maximum-item safety.
- Exclusive playlist safety.
- Error-to-exit-code mapping.
- Notification fingerprinting.
- Notification suppression.
- Lock acquisition and stale-lock handling.

## 22.2 Spotify HTTP tests

Use injected fake fetch responses.

Cover:

- Successful response validation.
- Invalid JSON.
- Valid JSON with invalid structure.
- `401` access-token refresh and one retry.
- Failed token refresh.
- `403`.
- `404`.
- Ordinary `429` with `Retry-After`.
- Quota-exceeded `429`.
- Temporary `5xx`.
- Timeout and abort.
- Malformed Spotify error body.
- No unsafe duplicate mutation retry.

## 22.3 OAuth tests

Cover:

- PKCE verifier and challenge generation.
- State generation.
- State mismatch.
- User denial.
- Missing callback code.
- Callback timeout.
- Successful token exchange.
- Credential persistence only after success.
- Callback server shutdown.
- Hosted redirect construction from configured URL.
- Rejection of Host-header-derived redirects.

## 22.4 Filesystem tests

Use temporary directories.

Cover:

- Config path discovery.
- State path discovery.
- Atomic JSON writes.
- Credential permissions on Unix.
- Corrupted credential files.
- Auth-required marker lifecycle.
- Status persistence.
- Lock behavior.

## 22.5 CLI tests

Test:

- `--help`.
- `--version`.
- JSON output.
- Exit codes.
- Noninteractive authentication failure.
- `plan --explain`.
- `sync --dry-run`.

Use snapshots sparingly for stable human output.

## 22.6 Web tests

Test:

- Dashboard status rendering.
- Authentication start.
- OAuth callback validation.
- CSRF rejection.
- Management-token enforcement.
- Manual plan.
- Manual sync.
- Active operations preventing idle shutdown.
- No token exposure.
- Health endpoint.
- Unix-socket server startup where supported in tests.

## 22.7 Live Spotify tests

Do not run live Spotify tests in ordinary CI.

Optionally create a manually triggered workflow that uses repository secrets and a dedicated Spotify test playlist.

It must never run on pull requests from forks.

---

# 23. CI

Create GitHub Actions workflows.

## 23.1 Main CI

Trigger on pull requests and pushes.

Required checks:

```text
bun install --frozen-lockfile
bun run format:check
bun run lint
bun run typecheck
bun run test:coverage
```

Add a build smoke test:

```bash
bun run build:local
./dist/spotauto --version
./dist/spotauto --help
```

Run the core suite on Ubuntu.

Add appropriate macOS and Windows jobs for:

- Installation.
- Type checking.
- Tests.
- Compiled executable smoke tests.
- Platform-specific path behavior.

Do not needlessly repeat expensive coverage on every platform.

## 23.2 Coverage

Configure a realistic initial threshold.

Aim for at least:

- 85% line coverage.
- 85% function coverage.

Pure planning, filtering, parsing, and safety modules should have substantially higher coverage.

## 23.3 Dependency review

Add GitHub dependency review for pull requests.

Reject dependencies with known high-severity vulnerabilities.

## 23.4 Action security

Pin third-party GitHub Actions to full immutable commit SHAs.

Use minimal permissions.

Default:

```yaml
permissions:
  contents: read
```

Only the release job should receive:

```yaml
permissions:
  contents: write
```

Do not grant `packages: write` unless packages are actually published.

## 23.5 Dependency updates

Add Renovate or Dependabot configuration for:

- npm/Bun dependencies.
- GitHub Actions.
- Bun version where practical.

Renovate is preferred if it provides better maintenance of pinned action SHAs.

## 23.6 CodeQL

Add or document GitHub CodeQL default setup.

Do not add a highly customized CodeQL workflow unless necessary.

---

# 24. Releases

Trigger release builds on tags matching:

```text
v*
```

Compile:

```text
linux-x64
linux-arm64
darwin-x64
darwin-arm64
windows-x64
```

Use Bun’s current supported cross-compilation target names.

Create release artifacts:

```text
spotauto-vX.Y.Z-linux-x64.tar.gz
spotauto-vX.Y.Z-linux-arm64.tar.gz
spotauto-vX.Y.Z-darwin-x64.tar.gz
spotauto-vX.Y.Z-darwin-arm64.tar.gz
spotauto-vX.Y.Z-windows-x64.zip
SHA256SUMS
```

Embed version information into the executable.

The executable must support:

```bash
spotauto --version
```

Smoke-test binaries natively where possible before publishing.

Use GitHub CLI or first-party GitHub functionality to create the release rather than an unnecessary third-party release action.

Generate release notes from commits or pull requests.

---

# 25. Documentation

Rewrite the README completely.

Include:

- Project purpose.
- Supported behavior.
- Spotify application setup.
- PKCE explanation.
- Required redirect URIs.
- Local CLI setup.
- Linux server setup.
- systemd installation.
- Timer customization.
- Socket-activated web UI.
- Traefik or Tailscale exposure guidance.
- Authentication renewal.
- Notification configuration.
- YAML reference.
- Command reference.
- Exit-code reference.
- JSON output contract.
- Troubleshooting.
- Migration from the old Go version.
- Security notes.
- Development instructions.
- Release installation.

Document prominently:

- Spotauto replaces the complete managed playlist.
- A dedicated playlist is recommended.
- Scheduled sync never waits for authorization.
- Completed-episode filtering depends on Spotify’s playback state.
- Missing playback state is treated as unknown and remains eligible.
- v1 supports at most 100 playlist items.
- The management UI must not be exposed publicly without authentication.
- No local database tracks played episodes.

Add:

```text
LICENSE
SECURITY.md
CONTRIBUTING.md
```

Use the repository owner’s intended license. If no preference is discoverable, use MIT and clearly note this decision in the implementation summary.

---

# 26. Migration from the Go project

Preserve Git history.

Replace the implementation in the existing repository rather than creating an unrelated new repository.

Retain the old Go behavior as a migration reference, but remove obsolete Go source and dependency files once the new version is working.

The `migrate-env` command should understand the previous environment format:

```text
SPOTIFY_SHOWS=ShowID:5,ShowID:10
```

and produce equivalent YAML show entries.

Document that users must reauthorize because the new implementation uses PKCE and a different credential format.

Do not migrate or retain the old Spotify client secret.

---

# 27. Implementation sequence

Implement in these phases.

## Phase 1: foundation

- Bun project setup.
- Strict TypeScript.
- Oxfmt.
- Oxlint.
- `better-result`.
- Citty command skeleton.
- Path discovery.
- Config schema and parsing.
- Atomic file utilities.
- Reporter abstraction.
- Initial tests.

## Phase 2: Spotify and authentication

- Spotify identifier parsing.
- Focused Spotify schemas.
- HTTP client.
- Token manager.
- PKCE.
- Loopback authorization.
- Credential store.
- `auth`.
- `doctor`.
- HTTP tests.

## Phase 3: planning and synchronization

- Episode fetching.
- Playback classification.
- Filters.
- Strategies.
- Priority weighting.
- Diffing.
- Safety validation.
- Locking.
- `plan`.
- `sync`.
- JSON output.
- Status persistence.

## Phase 4: web management

- `Bun.serve`.
- Dashboard.
- Hosted OAuth.
- Manual plan.
- Manual sync.
- Management authentication.
- CSRF.
- Idle shutdown.
- Web tests.

## Phase 5: notifications and systemd

- Notification abstraction.
- Webhook notifier.
- Deduplication.
- `notify`.
- Systemd sync service and timer.
- systemd socket activation through `systemd-socket-proxyd`.
- Backend Unix socket.
- Deployment smoke test.

## Phase 6: CI, release, and documentation

- GitHub Actions.
- Coverage.
- Dependency review.
- Dependency updates.
- Cross-platform executable builds.
- Release workflow.
- README.
- Migration docs.
- Security docs.

At the end of each phase:

- Run formatting.
- Run linting.
- Run type checking.
- Run tests.
- Keep the repository in a working state.

---

# 28. Acceptance criteria

The implementation is complete only when all of the following are true.

## Core behavior

- The project runs through Bun during development.
- It compiles to a standalone executable.
- It authenticates using Spotify PKCE.
- It does not require a client secret.
- It reads versioned YAML configuration.
- It accepts Spotify URLs, URIs, and IDs.
- It fetches recent show episodes.
- It filters fully played episodes using Spotify playback state.
- It treats missing playback state as unknown and eligible.
- `take` is applied after filtering.
- It supports all required ordering strategies.
- It produces an explainable plan.
- It avoids Spotify mutation when the playlist is already correct.
- It enforces the 100-item limit.
- It protects against accidental empty replacement.
- It prevents concurrent synchronization.

## Unattended operation

- `spotauto sync` never waits for OAuth or user input.
- Missing or expired authentication produces exit code `3`.
- Authentication failure creates actionable status.
- Authentication failure creates the marker file.
- A systemd timer can run the tool repeatedly without hanging.
- Failures trigger a deduplicated notification.
- A later success can trigger a recovery notification.

## Management UI

- The UI can start on demand.
- It shows current status.
- It can renew Spotify authorization.
- It can preview a plan.
- It can trigger a manual sync.
- It does not expose secrets.
- It has CSRF protection.
- It is protected by management authentication.
- It exits after inactivity.
- It remains alive during active OAuth.
- systemd socket activation starts it after an HTTP request.

## Quality

- Oxfmt passes.
- Oxlint passes.
- TypeScript checking passes.
- Bun tests pass.
- Coverage thresholds pass.
- Compiled binary smoke tests pass.
- CI runs on supported platforms.
- Release artifacts are generated.
- Documentation explains installation and operation.

---

# 29. Out of scope for v1

Do not implement:

- Multi-user accounts.
- Hosted SaaS.
- A public signup system.
- A persistent podcast-playback database.
- Synchronization history beyond small last-run operational records.
- Mobile applications.
- React or another frontend framework.
- More than 100 managed playlist items.
- Complex regex-based filtering.
- Multiple Spotify accounts in one process.
- Multiple independently scheduled profiles unless the architecture makes it nearly free.
- Discord, Slack, and email provider-specific integrations.
- Kubernetes deployment.
- Automatic public exposure of the management interface.

Design clean interfaces so some of these could be added later, but do not expand the initial scope.

---

# 30. Engineering expectations

- Prefer small focused modules.
- Prefer dependency injection over module-level mutable globals.
- Keep business logic independent of CLI and HTTP adapters.
- Avoid unnecessary classes where plain functions are clearer.
- Use classes where stateful boundaries such as HTTP clients or stores benefit from them.
- Use branded types for Spotify identifiers.
- Validate all external data.
- Use exhaustive tagged-error handling.
- Never log secrets.
- Never silently ignore filesystem or credential-write errors.
- Never use unbounded retries.
- Never use unbounded waits.
- Never allow scheduled operation to become interactive.
- Keep the web UI intentionally simple.
- Explain non-obvious systemd and OAuth behavior in comments.
- Avoid comments that merely restate code.
- Keep the implementation suitable for one person running it on a home server.

---

# 31. Final deliverables

When implementation is finished, provide:

1. A concise summary of the architecture.
2. A list of major files added or replaced.
3. The final runtime dependencies and why each exists.
4. Commands used to verify formatting, linting, types, tests, and builds.
5. Test and coverage results.
6. Supported release targets.
7. Instructions for local authentication.
8. Instructions for systemd installation.
9. Instructions for exposing the management UI through Traefik or Tailscale.
10. Any Spotify API behavior that could not be verified.
11. Any intentionally deferred functionality.
12. Any known Bun or systemd limitations.
13. A clean git diff with no generated credentials, tokens, local configuration, or build artifacts accidentally committed.

Do not claim completion when required tests, CI, or deployment files are missing.
