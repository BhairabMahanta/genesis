#!/bin/sh
# Start the sync-only API on the shared VM. Never starts the full app or Docker.
set -eu
cd "$(dirname "$0")/../.."
if [ -f .env.server ]; then
  set -a
  . ./.env.server
  set +a
fi
mkdir -p "$HOME/.local/state/student-genesis"
exec node apps/sync-api/dist/index.js
