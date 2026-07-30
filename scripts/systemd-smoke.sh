#!/usr/bin/env bash
# Run only on a prepared Linux server. This verifies socket activation without
# modifying unit definitions or touching credentials.
set -euo pipefail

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

systemctl stop spotauto-web-proxy.service spotauto-web-backend.service || true
systemctl start spotauto-web.socket

if systemctl is-active --quiet spotauto-web-backend.service; then
  echo "backend was already active before the request" >&2
  exit 1
fi

curl --fail --silent --show-error --max-time 30 http://127.0.0.1:8787/health >/dev/null
systemctl is-active --quiet spotauto-web-proxy.service
systemctl is-active --quiet spotauto-web-backend.service

echo "socket activation smoke test passed"
