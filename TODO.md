# Spotauto implementation backlog

This file is the working implementation backlog. Check an item only when its code, tests, and documentation are complete. Keep `bun run check` green after each completed group.

## Current state

- [x] Bun/TypeScript project, pinned dependencies, Oxfmt, Oxlint, typecheck, compile smoke test.
- [x] Versioned YAML configuration schema, discovery, and migration boundary.
- [x] Branded Spotify resource parsing and core playlist planning/safety logic.
- [x] Basic injected-fetch Spotify client and refresh-token manager.
- [x] Loopback PKCE authorization command and atomic file credential persistence.
- [x] Credential-source precedence: environment, systemd credential, then protected file.
- [x] Basic noninteractive `plan`, `sync`, `doctor`, and `logout` command paths.
- [x] Atomic status file, auth-required marker, and basic synchronization lock.

## Phase 2 — OAuth and Spotify correctness

- [x] Add deterministic OAuth tests using fake fetch and callback requests.
  - [x] PKCE state mismatch never exchanges or writes credentials.
  - [x] User denial and callback timeout return their typed errors.
  - [x] Invalid token/user responses become validation errors.
  - [x] Credentials are written only after token exchange, scope, and user verification succeed.
  - [x] Callback server closes on every terminal outcome.
- [x] Add hosted OAuth session support for the web UI.
  - [x] Derive callback only from `web.externalUrl`.
  - [x] Never derive redirect URL from Host or forwarded headers.
  - [x] Rate-limit authorization starts and expire sessions safely.
  - [x] Add CSRF-protected hosted authorization start/callback routes and keep the server alive while a session is active.
- [x] Tighten Spotify HTTP behavior.
  - [x] Validate every successful response with focused Valibot schemas.
  - [x] Handle malformed Spotify errors without leaking tokens.
  - [x] Recognize structured Development Mode quota exhaustion.
  - [x] Retry only safe/idempotent 5xx operations; respect `Retry-After` for 429.
  - [x] Add fake-fetch tests for 401 refresh/retry, 403, 404, 429, quota, 5xx, timeout, mutation no-retry, and every supported endpoint.

## Phase 3 — planning and unattended sync

- [x] Keep scan-limit reporting as a plan warning rather than fetching an extra episode solely for explain output; episodes outside the configured scan window cannot be represented truthfully as exclusions.
- [x] Test all ordering strategies and weighted round-robin starvation behavior.
  - [x] Apply `inProgressFirst` as a stable post-strategy priority for resumed episodes.
- [x] Complete safety policy: target accessibility/writability, ownership checks, suspicious-removal policy, and non-exclusive adoption guard.
  - [x] Verify current-user ownership/collaboration, reject non-exclusive replacement, and enforce configurable suspicious-removal ratio before mutation.
  - [x] Preserve successful no-op syncs before mutation-only safety checks.
  - [x] Apply the managed playlist description before a content mutation when `updateDescription` is enabled.
- [x] Implement conservative stale-lock reclamation (dead PID plus age threshold).
- [x] Expand `doctor` with scope, credentials, playlist, show, playback-state, storage, notification, and web checks.
  - [x] Check credentials, scopes, current user, playlist owner/collaboration, shows, playback availability, and state-directory write access.
  - [x] Check configured notification and hosted-management credentials without exposing their values.
- [x] Ensure every noninteractive auth failure persists status and exits 3 without any OAuth listener/browser/prompt.
  - [x] `sync` exits before Spotify access when an `auth-required` marker is already present and persists the status again.
  - [x] Subprocess tests cover `plan`, `sync`, and `doctor` missing-credential exits, status persistence, and markers.
- [x] Add stable JSON result/error contracts and CLI integration tests.

## Phase 4 — management UI

- [x] Implement `spotauto serve` with `Bun.serve` over TCP and Unix sockets.
  - [x] Add tested framework-free HTTP handler foundation.
  - [x] Wire the handler to `spotauto serve` with TCP/Unix bindings and idle shutdown.
- [x] Add local-only default bind and static management-token authentication.
  - [x] Add handler-level management-token gate and secure-cookie session primitives.
  - [x] Require a token whenever a hosted external URL is configured, even behind a loopback backend.
- [x] Add secure HttpOnly/SameSite cookies and CSRF protection for every POST.
  - [x] Add handler-level CSRF checks for plan/sync operations.
- [x] Add dashboard, `/health`, `/api/status`, `/runs/latest`, plan, sync, doctor, and OAuth routes.
  - [x] Add dashboard, health, status, latest-run, plan, sync, and doctor handler routes.
  - [x] Display non-secret authorization state, scopes, expiry, and latest playlist counts.
- [x] Add active-operation accounting and idle shutdown that preserves active OAuth/sync/plan work.
  - [x] Active plan and sync HTTP requests defer idle shutdown until their responses are complete.
  - [x] An active hosted OAuth session prevents idle shutdown until it expires or completes.
- [x] Add web tests for auth, CSRF, token secrecy, manual operations, health, and Unix socket startup.
  - [x] Cover health, management authentication, CSRF, OAuth routing, escaped errors, and opt-in Unix-socket binding.
  - [x] Add end-to-end manual plan/sync action coverage through the management HTTP handler.
  - [x] Add a real bound-server manual-operation test (`SPOTAUTO_TEST_LISTENERS=1`), exercised by CI on listener-capable runners.

## Phase 5 — notifications and systemd

- [x] Implement generic JSON webhook notifier and credential-based secret lookup.
  - [x] Implement generic JSON webhook delivery using `SPOTAUTO_NOTIFICATION_WEBHOOK`.
  - [x] Add systemd credential-file resolution keyed by `webhookCredential`.
- [x] Implement notification fingerprints, duplicate suppression, auth reminders, and recovery notification.
- [x] Implement `spotauto notify` and status-driven messaging.
- [ ] Complete and validate systemd service hardening, credential paths, and user installation instructions.
  - [x] Add explicit socket-to-proxy activation, baseline service hardening, credential guidance, and installation instructions.
  - [x] Add static regression tests for unit wiring, hardening, and smoke-script lifecycle checks.
  - [ ] Validate the installed units on a real systemd host.
- [ ] Implement socket-proxy/backend activation smoke test: first request, idle exit, and reactivation.
  - [x] Add guarded Linux socket-activation smoke script for first-request activation, idle exit, and reactivation.
  - [ ] Run the live smoke on an installed systemd host.
- [x] Document cron fallback and Traefik/Tailscale exposure guidance.

## Phase 6 — delivery quality

- [x] Implement interactive `init` and `migrate-env`; complete adoption/create-playlist setup flow.
  - [x] Implement `migrate-env` for legacy `SPOTIFY_SHOWS=ShowID:take` configuration.
  - [x] Implement interactive setup with PKCE, dedicated-playlist creation or explicit adoption, take/scan-limit and hosted-management prompts, doctor, initial plan, and optional first sync.
- [x] Add GitHub CI for Ubuntu/macOS/Windows, coverage threshold, dependency review, and update automation.
  - [x] Add cross-platform install/type/test/binary-smoke CI, dependency review, and Dependabot updates.
  - [x] Enforce an 85% line/function LCOV threshold in CI.
  - [x] Document GitHub CodeQL default setup without adding a redundant custom workflow.
- [x] Add tag-triggered cross-platform release build, SHA256 sums, release notes, and binary smoke tests.
- [x] Expand README into installation, setup, command, YAML, migration, security, and operational reference.
- [x] Remove stale starter files and confirm the final git diff excludes credentials, configuration, and build artifacts.
  - [x] Removed the unused Bun starter `index.ts`; tracked files contain no Go implementation, local credentials/configuration, or build/coverage artifacts.

## Known implementation debt

- [x] Resolve the Oxlint warnings in Spotify/auth modules.
- [x] Replace compact one-line CLI command implementations with focused command modules under `src/cli/commands/`.
  - [x] Extract shared CLI context plus `auth`, `logout`, `migrate-env`, `doctor`, `plan`, `sync`, and `notify` command modules.
  - [x] Extract the remaining command implementations and root command definition.
- [x] Use `Result.gen`/`Result.await` for configuration bootstrap and synchronization orchestration.
