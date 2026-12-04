# CLAUDE.md

Guidance for AI coding agents working in this repository.

## Read this first

**Read [`SAFETY.md`](SAFETY.md) before doing anything on the shared VM.**
Hard rules:

- **Never run `docker`** (no `docker ps`, no `docker compose`, nothing).
- **Never stop/restart/kill** gautam's Java API (`:8080`), Next.js (`:80`),
  PostgreSQL, or any process you did not start.
- **Never bind** `80`, `8080`, `5432`, `22`, or `3389`.
- **Never run the full app (`pnpm dev`) on the shared VM.** Only
  `apps/sync-api` runs there.
- Our paths: repo `/home/student/annotation_tool/genesis`; data
  `/home/student/.local/share/student-genesis`; ports `8099` (local API),
  `3000` (local web), `8199` (server sync API), `55432` (our PostgreSQL).

## Repository

- **Local path:** `/home/student/annotation_tool/genesis`
- **GitHub:** `https://github.com/BhairabMahanta/genesis`
- **Active backend:** `apps/api` — Hono + Prisma + PostgreSQL (full local app)
- **Sync-only server:** `apps/sync-api` — Hono + `pg` (no annotation CRUD)
- **Frontend:** `apps/web` — Next.js 15 App Router, React 19, Tailwind v4
- **Shared contracts:** `packages/contracts`
- **Legacy Java tree:** removed. Do not recreate or reference it.
- **Docker:** removed from this repository. Do not reintroduce Dockerfiles,
  compose files, or Docker bootstrap code.

The schema authority is SQL in `apps/api/db/migrations/`:

- `baseline/V1-V8` — baseline schema
- `V9+` — TypeScript-owned migrations (`V10__sync.sql`, `V11__sync_conflict_resolution_text.sql`)

Prisma is a typed query client only. Do not use `prisma migrate` or
`prisma db push`; add the next `V<n>__*.sql` and mirror it in
`apps/api/prisma/schema.prisma`.

## Commands

```bash
pnpm install
pnpm db:setup       # user-owned PostgreSQL cluster on :55432 + DB + migrations
pnpm dev            # full API :8099 + frontend :3000 (local only)
pnpm dev:api        # API only
pnpm dev:web        # frontend only
pnpm db:start       # start the user-owned cluster
pnpm db:stop        # stop it
pnpm db:status      # pg_isready
pnpm db:migrate     # apply V1-V12 with Node + pg (no psql)
pnpm --filter @genesis/api test
pnpm --filter @genesis/api typecheck
pnpm --filter @genesis/sync-api typecheck
pnpm --filter @genesis/web exec tsc --noEmit
pnpm build
```

Server sync-only:

```bash
cp .env.server.example .env.server
pnpm --filter @genesis/sync-api build
setsid sh scripts/server/start-sync.sh \
  > "$HOME/.local/state/student-genesis/sync-api.log" 2>&1 < /dev/null &
echo $! > "$HOME/.local/state/student-genesis/sync-api.pid"
# Keep PostgreSQL + the sync API alive across logout/reboot:
sh scripts/server/install-cron.sh
```

Never run `pnpm dev` on the shared VM.

## Local runtime

`pnpm dev` runs `scripts/dev.mjs`, which:

- loads `.env.local`, then `.env`;
- auto-detects `pgdata` (laptop) vs `server-pgdata` (VM) and starts the cluster if `DEV_PG_AUTO=true`;
- initializes the cluster via `db:setup` on first run;
- **exits with a clear error if PostgreSQL is still unreachable** (no API 503 spam);
- applies migrations if `DEV_MIGRATE=true`;
- starts the full API (`tsx watch src/index.ts`) on `:8099`;
- starts Next dev on `:3000`;
- seeds the demo account if `DEV_SEED_DEMO=true`.

No Docker, no compose, no container checks.

## Sync architecture

- Local: `apps/api` owns the local PostgreSQL and exposes
  `/api/sync/health` plus
  `/api/workspaces/:id/sync/{status,runs,conflicts,pull,push}`.
- Server: `apps/sync-api` owns the server PostgreSQL and exposes
  `/api/sync/{status,snapshot,changes,apply,merge,bootstrap,runs,conflicts}`.
- The local API calls the server API with `SYNC_REMOTE_URL` +
  `SYNC_REMOTE_TOKEN`; the server validates `SYNC_TOKEN`.
- The browser only calls the local API. The server database is never exposed.
- First push bootstraps the workspace/users/documents/tokens/senses on the
  server. After that, PostgreSQL triggers write changed WSD rows
  (senses/annotations/rejections, including deletes) to `sync_outbox`; pushes
  and pulls exchange only changes after the per-workspace cursors in
  `sync_peers`.
- Pull applies changes with last-write-wins and mirrors conflicts into the local
  `sync_conflicts` table. The Sync page shows pending/remote counts and the
  conflict list.
- The header **Sync** button always calls `/api/sync/health` before opening
  `/sync`. Local DB/API failures show a Retry card; a down proxy shows
  “offline” while Push/Pull still attempt the call and report the exact error.
- Frontend changes are limited to the **Sync** button in the home header and
  the `/sync` page. Normal annotation UI is unchanged.

## Frontend conventions

- Feature code stays inside `src/features/<feature>/` (contracts, gateway,
  actions, components).
- Gateways imported by server code use `server-only`; browser code goes through
  Server Actions or route handlers.
- `src/server/http.ts` is the server-side API client; it reads HttpOnly cookies.
- `src/middleware.ts` handles proactive refresh and route protection.
- Do not reintroduce mock mode or Docker-specific frontend config.

## Do not reintroduce

- Docker or `docker compose`
- `legacy/genesis-java`
- Mock/offline mode
- A second API base URL baked into the browser bundle for the sync server
- Direct local-to-server database connections
