# Setup (native, no Docker)

This project runs the **full app locally** and a **sync-only API on the shared
VM**. There is no Docker workflow. Read [`SAFETY.md`](SAFETY.md) first — the
shared VM also runs gautam's production stack, which must not be touched.

## 1. Prerequisites

- Node.js **20+** (22 recommended)
- pnpm **11**
- PostgreSQL **16** binaries (`psql`, `initdb`, `pg_ctl`)
- Linux/macOS shell for the `scripts/pg.sh` helper (Windows: use WSL, or point
  `DATABASE_URL` at an existing PostgreSQL and set `DEV_PG_AUTO=false`)

On Ubuntu:

```bash
sudo apt update && sudo apt install -y postgresql postgresql-contrib
# Node 22 via nvm (user-space):
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc
nvm install 22
npm install -g pnpm@11.24.0
```

## 2. Local full app (each user's laptop)

```bash
git clone <repo> && cd genesis
pnpm install
pnpm db:setup      # user-owned cluster on :55432 + database + V1-V11
pnpm dev
```

`pnpm db:setup` creates:

- data: `~/.local/share/student-genesis/pgdata`
- log: `~/.local/state/student-genesis/postgres.log`
- database: `student_genesis`
- URL: `postgresql://student@127.0.0.1:55432/student_genesis`

`pnpm dev` then:

1. loads `.env.local`, then `.env`;
2. starts the user-owned PostgreSQL cluster if it is down;
3. applies migrations (`DEV_MIGRATE=true`);
4. starts the full API on `:8099` and Next.js on `:3000`;
5. seeds `demo` / `Demo@12345` (`DEV_SEED_DEMO=true`).

No Docker is invoked at any point.

### Manual database control

```bash
pnpm db:init       # initdb only
pnpm db:start      # pg_ctl start
pnpm db:stop       # pg_ctl stop
pnpm db:status     # pg_isready
pnpm db:create     # createdb
pnpm db:migrate    # psql V1-V11
pnpm db:setup      # all of the above
```

## 3. Server sync-only API (shared VM)

This VM runs **only** `apps/sync-api` and a user-owned PostgreSQL cluster. Do
not run `pnpm dev` here. See [`SAFETY.md`](SAFETY.md) for the full checklist.

```bash
# 1. Node 22 + pnpm as above
# 2. PostgreSQL binaries as above (do not use the system cluster)
# 3. User-owned server cluster:
PGDATA_DIR="$HOME/.local/share/student-genesis/server-pgdata" sh scripts/pg.sh setup
# 4. Configure and build:
cp .env.server.example .env.server
# set DATABASE_URL and a long SYNC_TOKEN in .env.server
pnpm install
pnpm --filter @genesis/sync-api build
# 5. Start:
setsid sh scripts/server/start-sync.sh \
  > "$HOME/.local/state/student-genesis/sync-api.log" 2>&1 < /dev/null &
echo $! > "$HOME/.local/state/student-genesis/sync-api.pid"
```

Health: `curl http://127.0.0.1:8199/health`
Status: `curl -H "Authorization: Bearer $SYNC_TOKEN" http://127.0.0.1:8199/api/sync/status`

The sync API binds `0.0.0.0:8199` so the local API (and, if configured, the
frontend) can reach it. Use Tailscale/VPN or HTTPS in front of it if the server
is reachable from outside the college network. Never expose the database port.

## 4. Local → server sync

On the laptop, add to `.env.local`:

```env
SYNC_REMOTE_URL=http://<server-ip>:8199
SYNC_REMOTE_TOKEN=<server SYNC_TOKEN>
```

Then use the **Sync** button in the frontend header (or `/sync`). The local API
does the work:

- **Push** sends the local user's annotations/rejections and the workspace's
  senses. If the server does not have the workspace yet, it bootstraps the
  workspace/users/documents/tokens/senses first.
- **Pull** fetches the server snapshot and merges it into the local database.
- **Sync both** = push, then pull.
- Every run is logged in `sync_runs` / `sync_conflicts` and shown in the Sync
  page history.

The server database is never accessed directly by the local app. The only
channel is the sync API.

## 5. Environment variables

### Local (`.env.local` or `.env`)

```env
API_PORT=8099
WEB_PORT=3000
DATABASE_URL=postgresql://student@127.0.0.1:55432/student_genesis
JWT_SECRET=dev-only-insecure-secret-min-32-chars-long!!
STORAGE_PROVIDER=local
SYNC_REMOTE_URL=http://<server-ip>:8199
SYNC_REMOTE_TOKEN=<server SYNC_TOKEN>
```

### Server (`.env.server`, git-ignored)

```env
DATABASE_URL=postgresql://student@127.0.0.1:55432/student_genesis
SYNC_TOKEN=<long random secret>
PORT=8199
HOST=0.0.0.0
```

Generate a token:

```bash
node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"
```

## 6. Migrations

- `apps/api/db/migrations/baseline/V1-V8` — baseline schema (moved out of the
  deleted legacy Java tree).
- `apps/api/db/migrations/V9+` — TypeScript-owned migrations.
- `V10__sync.sql` — `sync_runs`, `sync_conflicts`, `sync_state`.
- `V11__sync_conflict_resolution_text.sql` — widen the conflict resolution.

Apply with `pnpm db:migrate` (uses `DATABASE_URL` and `psql`). Do not use
`prisma migrate` or `prisma db push`; Prisma is only a query client.

## 7. Troubleshooting

**`pnpm dev` says PostgreSQL is not accepting connections**
Run `pnpm db:setup` once, or `pnpm db:start` if the cluster already exists.
Check `pnpm db:status`.

**`initdb` says the directory is not empty**
The cluster already exists. Use `pnpm db:start`; to reset, stop it and remove
only `~/.local/share/student-genesis/pgdata` (back up first).

**`psql: command not found`**
Install PostgreSQL 16 (`sudo apt install postgresql postgresql-contrib`). The
user-owned cluster still runs under your account; the system cluster on `5432`
is not used.

**Sync says schema version mismatch**
Both sides must be on the same migration. Run `pnpm db:migrate` locally and
apply the same migrations to the server database, then restart the sync API.

**Sync says it cannot reach the server**
Check `SYNC_REMOTE_URL`, the server's `:8199` listener, and the network path
(Tailscale/VPN/firewall). The frontend never talks to the server database.

**`pnpm dev` port 8099 or 3000 is in use**
Stop the existing process or change `API_PORT`/`WEB_PORT` in `.env.local`.
Never use `80`, `8080`, or `5432` on the shared VM.

**Do not run Docker commands as a workaround.** There is no Docker workflow in
this repository. See [`SAFETY.md`](SAFETY.md).
