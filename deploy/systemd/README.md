# Spotauto systemd deployment

These are system units for a single personal Spotauto installation. They use the
`spotauto` service account, systemd-managed configuration/state/runtime directories,
and a short-lived sync process. The timer is the scheduler; Spotauto itself does not
run an internal cron loop.

## Install

1. Install a release binary as `/usr/local/bin/spotauto` and make it executable.
2. Create the dedicated service account:

   ```sh
   sudo useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin spotauto
   ```

3. Copy `config.yaml` to `/etc/spotauto/config.yaml`. Ensure it contains the Spotify
   client ID and a dedicated managed playlist. For Discord alerts, add:

   ```yaml
   notifications:
     enabled: true
     webhookCredential: discord-webhook
   ```

4. Copy these unit files to `/etc/systemd/system/`, then reload systemd:

   ```sh
   sudo cp deploy/systemd/*.{service,socket,timer} /etc/systemd/system/
   sudo systemctl daemon-reload
   ```

5. Authorize as the service account before enabling the timer. For an SSH-only server,
   add `https://svemat01.github.io/spot-auto/auth/` to the Spotify app redirect allowlist,
   then run:

   ```sh
   sudo -u spotauto /usr/local/bin/spotauto auth --config /etc/spotauto/config.yaml
   sudo systemctl enable --now spotauto-sync.timer
   ```

   Open the printed Spotify URL on any browser, approve access, and paste the compact
   result from the callback page back into SSH. No listener runs on the server. Use
   `--loopback` only when the browser is on the same machine as Spotauto.

`ConfigurationDirectory=spotauto`, `StateDirectory=spotauto`, and
`RuntimeDirectory=spotauto` resolve to `/etc/spotauto`, `/var/lib/spotauto`, and
`/run/spotauto` on standard Linux installations. Credential and status files are
created with a restrictive umask. Do not keep configuration or credentials in the
repository.

## Credentials and notifications

Spotify credentials are stored by Spotauto in the systemd state directory with mode
`0600`. A deployment may instead provide a complete JSON credential document as
`LoadCredential=spotify-credentials:/etc/spotauto-secrets/spotify-credentials`; this takes
priority over the file, while `SPOTAUTO_CREDENTIALS` takes priority over both. Notification and
management tokens are not YAML values. Put a credential file
in a directory made available by systemd's `LoadCredential=` directive, then set the
corresponding `webhookCredential` or `managementTokenCredential` value in YAML. For
example, an administrator can add a drop-in such as:

```ini
# /etc/systemd/system/spotauto-notify@.service.d/discord.conf
[Service]
LoadCredential=discord-webhook:/etc/spotauto-secrets/discord-webhook
```

The named file then appears under `$CREDENTIALS_DIRECTORY/discord-webhook` in the
notification service. Its contents are the complete Discord incoming-webhook URL.
`SPOTAUTO_CREDENTIAL_<NAME>` is useful for manual operation, but should not be used
as a long-lived systemd Environment value.

After creating or changing any drop-in, run:

```sh
sudo systemctl daemon-reload
sudo systemctl reset-failed spotauto-sync.service
sudo systemctl start spotauto-sync.service
sudo journalctl -u spotauto-sync.service -u 'spotauto-notify@*.service' --since '10 minutes ago'
```

## Scheduling and failures

The default timer runs daily at 21:00 with up to two minutes of random delay. Override
the schedule with a drop-in, for example:

```ini
# /etc/systemd/system/spotauto-sync.timer.d/schedule.conf
[Timer]
OnCalendar=
OnCalendar=Mon..Fri *-*-* 21:00:00
```

Then run `sudo systemctl daemon-reload` and `sudo systemctl restart spotauto-sync.timer`.
The sync unit runs `spotauto sync --json --non-interactive`; it never opens a browser,
waits for a callback, or prompts. Authorization failures create an `auth-required`
marker, exit with code `3`, and invoke `spotauto-notify@.service` through `OnFailure`.
Use `journalctl -u spotauto-sync.service` to inspect failures.

Cron is a supported fallback when systemd is unavailable:

```cron
0 21 * * * /usr/local/bin/spotauto sync --config /etc/spotauto/config.yaml --json --non-interactive
```

Arrange notification invocation in the cron wrapper if you use this fallback. For example:

```cron
0 21 * * * /usr/local/bin/spotauto sync --config /etc/spotauto/config.yaml --json --non-interactive || /usr/local/bin/spotauto notify --config /etc/spotauto/config.yaml --source cron --non-interactive
```

## Socket-activated management UI

Enable the public loopback socket with:

```sh
sudo systemctl enable --now spotauto-web.socket
```

The flow is `spotauto-web.socket` → `spotauto-web-proxy.service` →
`systemd-socket-proxyd` → `/run/spotauto/backend.sock` →
`spotauto-web-backend.service`. The socket remains owned by systemd, so a later
request can reactivate the proxy and Bun backend after their idle timeout. The socket
unit explicitly names the proxy service; do not rename one without updating the other.

The units listen only on `127.0.0.1:8787`. To expose the UI, put Traefik, Tailscale
Serve, or another authenticated reverse proxy in front of that listener, set
`web.externalUrl`, and configure a management-token credential. Never expose the
management endpoint directly to the public internet without authentication.

## Validation

On a Linux systemd host, validate syntax before enabling the units:

```sh
sudo systemd-analyze verify /etc/systemd/system/spotauto-*.service /etc/systemd/system/spotauto-*.socket /etc/systemd/system/spotauto-*.timer
sudo systemctl start spotauto-sync.service
curl --fail http://127.0.0.1:8787/health
```

`scripts/systemd-smoke.sh` performs a guarded socket-activation smoke check once the
units, executable, configuration, and service account are installed. It confirms a
request starts the proxy/backend, waits for both to exit after their idle timeout, and
confirms a later request activates them again. The default wait is 970 seconds because
the shipped units use 15 minutes; use a matching shorter local unit drop-in for a
quicker manual test, then set `SPOTAUTO_SYSTEMD_SMOKE_IDLE_WAIT_SECONDS` to a little
longer than that value. It intentionally does not run in normal Bun tests because it
needs PID 1 to be systemd and changes live service state.
