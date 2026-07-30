#!/usr/bin/env bash
# Run only on a prepared Linux server. This verifies socket activation without
# modifying unit definitions or touching credentials.
set -euo pipefail

# The shipped proxy and backend both use a 15 minute idle timeout. Set this only
# when testing a deployment with a shorter matching timeout in a local drop-in.
idle_wait_seconds="${SPOTAUTO_SYSTEMD_SMOKE_IDLE_WAIT_SECONDS:-970}"

if [[ "$(uname -s)" != "Linux" ]] || [[ "$(ps -p 1 -o comm=)" != "systemd" ]]; then
  echo "systemd smoke test skipped: this is not a systemd Linux host"
  exit 0
fi

if [[ "${EUID}" -ne 0 ]]; then
  echo "run as root after installing the Spotauto system units" >&2
  exit 2
fi

systemd-analyze verify \
  /etc/systemd/system/spotauto-*.service \
  /etc/systemd/system/spotauto-*.socket \
  /etc/systemd/system/spotauto-*.timer

if ! [[ "$idle_wait_seconds" =~ ^[1-9][0-9]*$ ]]; then
  echo "SPOTAUTO_SYSTEMD_SMOKE_IDLE_WAIT_SECONDS must be a positive integer" >&2
  exit 2
fi

if systemctl is-active --quiet spotauto-web-proxy.service || \
  systemctl is-active --quiet spotauto-web-backend.service; then
  echo "proxy and backend must be inactive before the smoke test" >&2
  exit 1
fi

socket_was_active=0
if systemctl is-active --quiet spotauto-web.socket; then
  socket_was_active=1
fi
cleanup() {
  if [[ "$socket_was_active" -eq 0 ]]; then
    systemctl stop spotauto-web.socket || true
  fi
}
trap cleanup EXIT

request_health() {
  curl --fail --silent --show-error --max-time 30 --retry 5 --retry-connrefused \
    http://127.0.0.1:8787/health >/dev/null
}

wait_for_idle() {
  local deadline=$(( $(date +%s) + idle_wait_seconds ))
  while [[ $(date +%s) -lt "$deadline" ]]; do
    if ! systemctl is-active --quiet spotauto-web-proxy.service && \
      ! systemctl is-active --quiet spotauto-web-backend.service; then
      return 0
    fi
    sleep 1
  done
  echo "proxy and backend did not exit after ${idle_wait_seconds}s" >&2
  systemctl status spotauto-web-proxy.service spotauto-web-backend.service --no-pager >&2 || true
  return 1
}

systemctl start spotauto-web.socket
request_health
systemctl is-active --quiet spotauto-web-proxy.service
systemctl is-active --quiet spotauto-web-backend.service

wait_for_idle

request_health
systemctl is-active --quiet spotauto-web-proxy.service
systemctl is-active --quiet spotauto-web-backend.service

echo "socket activation, idle shutdown, and reactivation smoke test passed"
