#!/bin/sh
# Stop only the sync API we started (PID file under the student state dir).
set -eu
PID_FILE="$HOME/.local/state/student-genesis/sync-api.pid"
if [ ! -f "$PID_FILE" ]; then
  echo "[sync] no pid file at $PID_FILE"
  exit 0
fi
PID=$(cat "$PID_FILE")
if kill -0 "$PID" 2>/dev/null; then
  kill "$PID"
  echo "[sync] stopped pid $PID"
else
  echo "[sync] pid $PID is not running"
fi
rm -f "$PID_FILE"
