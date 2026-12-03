#!/bin/sh
# Install the student-owned cron watchdog for the server sync stack.
# No sudo, no system-wide service, no Docker.
set -eu

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
WATCHDOG="$REPO/scripts/server/watchdog.sh"

chmod +x \
  "$WATCHDOG" \
  "$REPO/scripts/server/start-sync.sh" \
  "$REPO/scripts/server/stop-sync.sh" \
  "$REPO/scripts/server/status-sync.sh" 2>/dev/null || true

existing=$(crontab -l 2>/dev/null || true)

{
  printf '%s\n' "$existing" | grep -v 'scripts/server/watchdog.sh' || true
  echo "@reboot $WATCHDOG"
  echo "*/2 * * * * $WATCHDOG"
} | crontab -

echo "[cron] installed for user $(id -un):"
crontab -l | grep 'scripts/server/watchdog.sh'
