#!/bin/sh
# Keep the server-side PostgreSQL cluster and sync-only API alive across
# logout/reboot. This runs from the student user's crontab and never touches
# gautam's Docker stack, ports 80/8080, or the system PostgreSQL cluster.
set -u

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
STATE="$HOME/.local/state/student-genesis"
PIDFILE="$STATE/sync-api.pid"
LOG="$STATE/watchdog.log"
PGDATA_DIR="${PGDATA_DIR:-$HOME/.local/share/student-genesis/server-pgdata}"
export PGDATA_DIR

mkdir -p "$STATE"

# Avoid overlapping runs when cron fires while a start is in progress.
exec 9>"$STATE/watchdog.lock"
if command -v flock >/dev/null 2>&1; then
  flock -n 9 || exit 0
fi

cd "$REPO" || exit 1

ts() { date '+%Y-%m-%d %H:%M:%S'; }

if [ -f "$LOG" ] && [ "$(wc -c < "$LOG" 2>/dev/null || echo 0)" -gt 1048576 ]; then
  tail -n 500 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

if ! pg_isready -h 127.0.0.1 -p 55432 >/dev/null 2>&1; then
  echo "[$(ts)] PostgreSQL is down; starting $PGDATA_DIR" >> "$LOG"
  if ! sh scripts/pg.sh start >> "$LOG" 2>&1 9>&-; then
    echo "[$(ts)] PostgreSQL start failed" >> "$LOG"
  fi
fi

if ! curl -sf --max-time 3 http://127.0.0.1:8199/health >/dev/null 2>&1; then
  echo "[$(ts)] sync API is down; restarting" >> "$LOG"
  if [ -f "$PIDFILE" ]; then
    PID=$(cat "$PIDFILE" 2>/dev/null || true)
    if [ -n "${PID:-}" ] && kill -0 "$PID" 2>/dev/null; then
      CMD=$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null || true)
      case "$CMD" in
        *apps/sync-api/dist/index.js*) kill "$PID" 2>/dev/null || true; sleep 1 ;;
      esac
    fi
  fi
  setsid sh scripts/server/start-sync.sh >> "$STATE/sync-api.log" 2>&1 < /dev/null 9>&- &
  echo $! > "$PIDFILE"
fi
