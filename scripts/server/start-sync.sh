#!/bin/sh
# Start the sync-only API on the shared VM. Never starts the full app or Docker.
set -e
cd "$(dirname "$0")/../.."
if [ -f .env.server ]; then
  set -a
  . ./.env.server
  set +a
fi

# Use the user's nvm Node 22 directly. Sourcing nvm.sh under `set -u` fails in
# dash ("_: parameter not set"), so avoid it here; cron also runs this with sh.
NODE_BIN=""
for candidate in "$HOME"/.nvm/versions/node/v22*/bin/node; do
  if [ -x "$candidate" ]; then
    NODE_BIN="$candidate"
  fi
done
if [ -z "$NODE_BIN" ]; then
  if command -v node >/dev/null 2>&1; then
    NODE_BIN=$(command -v node)
  else
    echo "[sync] node not found (expected ~/.nvm/versions/node/v22*/bin/node)" >&2
    exit 1
  fi
fi

mkdir -p "$HOME/.local/state/student-genesis"
exec "$NODE_BIN" apps/sync-api/dist/index.js
