# @genesis/sync-api

Sync-only backend for the shared server. It is intentionally small:

- No frontend, no auth/user management, no annotation CRUD.
- Only sync/status/snapshot/merge/log endpoints.
- Talks to its own PostgreSQL database.
- The local full API calls it server-to-server with `SYNC_TOKEN`.

## Run (no Docker)

```bash
cp .env.server.example .env.server   # then set DATABASE_URL and SYNC_TOKEN
pnpm --filter @genesis/sync-api build
setsid sh scripts/server/start-sync.sh \
  > "$HOME/.local/state/student-genesis/sync-api.log" 2>&1 < /dev/null &
echo $! > "$HOME/.local/state/student-genesis/sync-api.pid"
```

Health: `curl http://127.0.0.1:8199/health`

## Endpoints

All `/api/sync/*` endpoints require `Authorization: Bearer $SYNC_TOKEN`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | liveness + DB + schema version |
| GET | `/api/sync/status` | schema version and workspace counts |
| GET | `/api/sync/snapshot?workspaceId=...` | full workspace snapshot |
| POST | `/api/sync/merge` | push annotations/rejections/senses |
| GET | `/api/sync/runs?workspaceId=...` | sync history |
| GET | `/api/sync/conflicts?workspaceId=...` | conflict log |

## Safety

Never run `pnpm dev` on the shared VM. This service must not bind to `80`, `8080`,
or `5432`. See `SAFETY.md` at the repository root.
