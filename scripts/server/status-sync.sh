#!/bin/sh
# Health/status for the sync-only API and the user-owned PostgreSQL cluster.
set -eu
PORT="${PORT:-8199}"
echo "== sync API =="
curl -sS --max-time 5 "http://127.0.0.1:$PORT/health" || echo "unreachable"
echo
echo "== PostgreSQL (55432) =="
pg_isready -h 127.0.0.1 -p 55432 || true
