# Genesis (Monorepo)

A full-stack NLP annotation platform. The active tool is **WSD** (word-sense
disambiguation); the local app also keeps the shared auth/workspace/document
infrastructure.

> **Shared-server safety:** read [`SAFETY.md`](SAFETY.md) before touching this
> machine. It documents the hard rule: **never run Docker, never touch gautam's
> running stack, and never run the full app on the shared VM.**

## Architecture

```text
genesis/
├── apps/
│   ├── web/          # Next.js 15 frontend (runs on the user's laptop)
│   ├── api/          # Full local API: auth, workspaces, documents, WSD, sync client
│   └── sync-api/     # Small server-only sync service (no annotation UI/CRUD)
├── packages/
│   └── contracts/    # Shared Zod schemas and types
├── scripts/
│   ├── dev.mjs       # Native local launcher (no Docker)
│   ├── pg.sh         # User-owned PostgreSQL cluster helper
│   ├── db-migrate.sh # POSIX fallback (Node runner is used by `pnpm dev`)
│   └── server/       # start/stop/status for the sync-only API
├── apps/api/db/migrations/
│   ├── baseline/     # V1-V8 (moved out of the deleted legacy Java tree)
│   └── V9+           # TypeScript-owned migrations
└── SAFETY.md         # Mandatory operating rules for the shared VM
```

- The **full app** (frontend + API + PostgreSQL) runs locally on each user's
  machine.
- The **shared VM** runs only `apps/sync-api` and its own PostgreSQL cluster.
- Sync is **API-only**: local API → server sync API → server database. The
  server database is never exposed.
- **No Docker. No legacy Java tree.** Both were removed from this repository.

## Local quick start (no Docker)

Prerequisites: Node 20+ (22 recommended), pnpm 11, and PostgreSQL 16 binaries.

```bash
pnpm install
pnpm db:setup      # creates ~/.local/share/student-genesis/pgdata on :55432,
                   # creates student_genesis, applies V1-V12
pnpm dev           # full API :8099 + frontend :3000
```

Open `http://localhost:3000` and sign in with the seeded demo account:

| Username | Email | Password |
|---|---|---|
| `demo` | `demo@genesis.local` | `Demo@12345` |

`pnpm dev` starts the user-owned PostgreSQL cluster if it is down, applies
migrations, starts both services, and seeds the demo account. If PostgreSQL is
still unreachable after the auto-start attempt, `pnpm dev` **exits with a clear
error** instead of starting the API and spamming 503s. Useful variants:

```bash
pnpm dev:api       # API only
pnpm dev:web       # frontend only (expects an API on :8099)
pnpm db:start      # start the user-owned cluster
pnpm db:stop       # stop it
pnpm db:status     # pg_isready
pnpm db:migrate    # apply migrations only
```

## Server sync-only setup (shared VM)

Do **not** run `pnpm dev` on the shared VM. See [`SAFETY.md`](SAFETY.md) for the
full checklist. Short version:

```bash
cp .env.server.example .env.server   # set DATABASE_URL + a long SYNC_TOKEN
pnpm --filter @genesis/sync-api build
setsid sh scripts/server/start-sync.sh \
  > "$HOME/.local/state/student-genesis/sync-api.log" 2>&1 < /dev/null &
echo $! > "$HOME/.local/state/student-genesis/sync-api.pid"
# Keep PostgreSQL + the sync API alive across logout/reboot (user cron, no sudo):
sh scripts/server/install-cron.sh
```

The watchdog runs `@reboot` and every 2 minutes. It starts the server cluster if
`pg_isready` fails and restarts the sync API if `:8199/health` fails. It never
starts the full app and never touches Docker/gautam.

The sync API listens on `0.0.0.0:8199`. The local API reaches it with:

```env
SYNC_REMOTE_URL=http://<server-ip>:8199
SYNC_REMOTE_TOKEN=<same as the server's SYNC_TOKEN>
```

The frontend only gets a **Sync** button/page. Normal annotation work stays on
the local backend. The first push bootstraps the workspace on the server; later
pushes send the local user's annotations/rejections and pulls bring back
everyone else's changes. Every run is logged in `sync_runs`/`sync_conflicts`
and shown in the Sync page history.

The header **Sync** button always calls the local API first
(`GET /api/sync/health`). If the local backend/database is down, the sync page
shows a clear error with a Retry button; if only the server proxy is down, it
shows “offline” and Push/Pull still attempt the call and report the exact
failure.

After the first bootstrap, sync is **incremental**: PostgreSQL triggers write
only changed WSD rows (senses, annotations, rejections) into a `sync_outbox`,
including deletes. Push and pull exchange changes after per-workspace cursors
instead of whole snapshots. The Sync page shows pending/remote counts and a
conflict list.

## Configuration

| Variable | Used by | Purpose |
|---|---|---|
| `API_PORT` | Local launcher | Full API port, default `8099` |
| `WEB_PORT` | Local launcher | Frontend port, default `3000` |
| `DATABASE_URL` | API / sync client | Local PostgreSQL, default `postgresql://student@127.0.0.1:55432/student_genesis` |
| `JWT_SECRET` | Local API | Access-token signing key; required in production |
| `CORS_ALLOWED_ORIGINS` | Local API | Browser origins |
| `STORAGE_PROVIDER` | Local API | `local` (default) or `cloudinary` |
| `SYNC_REMOTE_URL` | Local API | Server sync API base URL |
| `SYNC_REMOTE_TOKEN` | Local API | Server `SYNC_TOKEN` |
| `SYNC_TOKEN` | Server sync API | Shared server-to-server secret |
| `PORT` / `HOST` | Server sync API | Default `8199` / `0.0.0.0` |
| `DEV_PG_AUTO` | Local launcher | Auto-start the user cluster (default `true`) |
| `DEV_MIGRATE` | Local launcher | Apply migrations on startup (default `true`) |
| `DEV_SEED_DEMO` | Local launcher | Seed the demo account (default `true`) |

## Migrations

The schema authority is SQL, not Prisma:

- `apps/api/db/migrations/baseline/V1-V8` — baseline schema (formerly the
  Flyway files inside `legacy/genesis-java`).
- `apps/api/db/migrations/V9+` — TypeScript-owned migrations, including
  `V10__sync.sql` (sync logs), `V11__sync_conflict_resolution_text.sql`, and
  `V12__sync_outbox.sql` (incremental WSD outbox + cursors).

Apply them with `pnpm db:migrate` (Node + `pg`; no `psql`/`sh` required). Do **not**
use `prisma migrate` or `prisma db push`.

## Tests and checks

```bash
pnpm --filter @genesis/api test          # API integration suite (needs local PostgreSQL)
pnpm --filter @genesis/api typecheck
pnpm --filter @genesis/sync-api typecheck
pnpm --filter @genesis/web exec tsc --noEmit
pnpm build                               # set NEXT_PUBLIC_API_URL first
```

## Safety

- No `docker` commands anywhere in this repo's workflow.
- Never stop/restart gautam's Java API (`:8080`), Next.js (`:80`), or PostgreSQL.
- Our ports: `8099` (local API), `3000` (local web), `8199` (server sync API),
  `55432` (our PostgreSQL). Never bind `80`, `8080`, `5432`, `22`, `3389`.
- Our data lives under `/home/student/.local/share/student-genesis`.

See [`SAFETY.md`](SAFETY.md) for the full rules and verification checklist.
