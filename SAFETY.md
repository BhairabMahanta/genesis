# Student Genesis — Hard Safety Rules & Setup Verification

**Status: mandatory for every agent/developer on this shared VM.**
**Repo:** `/home/student/annotation_tool/genesis`
**Branch:** `student-genesis-native`

This machine also runs **gautam's original Genesis stack** (Java API + Next.js + PostgreSQL) in Docker.
That stack is production for someone else. It must remain untouched.

---

## 0. Absolute prohibitions

1. **Never run any `docker` command.**
   No `docker ps`, `docker compose`, `docker stop`, `docker rm`, `docker volume`, `docker network`,
   `docker system prune`, etc. The Docker daemon and every container/volume/network/image belong to
   gautam's workflow. We do not inspect, stop, restart, rebuild, or delete any of them.

2. **Never stop, restart, kill, or signal a process you did not start.**
   In particular: `java -jar app.jar` (PID 1661), `next-server` (PID 1663), PostgreSQL (PID 1671 and
   its workers), `dockerd`, `containerd`, `containerd-shim`, and anything owned by `gautam`, `root`,
   or UID 70.

3. **Never bind to ports `80`, `8080`, `5432`, `22`, `3389`, or `3350`.**
   Those are gautam's or the system's. Our ports are:
   - `8099` — local full API (on the user's laptop, not this shared VM)
   - `8199` — server sync API (this VM)
   - `3000` — local frontend (on the user's laptop)
   - `55432` — our user-owned PostgreSQL cluster (this VM and the laptop)

4. **Never touch these paths:**
   - `/home/gautam`, `/home/chandan`
   - `/var/lib/docker`, `/var/lib/postgresql`, `/etc/postgresql`
   - `/etc/systemd/system`, `/etc/nginx`, `/etc/apache2`
   - any file outside `/home/student/annotation_tool/genesis` and
     `/home/student/.local/share/student-genesis`

5. **Never use the system PostgreSQL cluster.**
   We create a separate, user-owned cluster under
   `/home/student/.local/share/student-genesis/pgdata` on port `55432`.
   The system cluster on `5432` (if the apt package creates one) is left alone and unused.

6. **Never run `pnpm dev` on this shared VM.**
   The full API + frontend + local database run on each user's laptop.
   This VM runs **only** `apps/sync-api` (sync-only service) and its PostgreSQL cluster.

7. **Never connect the local app directly to the server database.**
   The only channel is the sync API over HTTP:
   `local API -> server sync API -> server database`.
   The server database is never exposed to the browser or the local API.

8. **Never commit secrets.**
   `.env`, `.env.local`, `.env.student`, and any token/password file are git-ignored.
   `SYNC_TOKEN` is generated locally and never committed.

9. **No destructive git operations on other people's work.**
   Do not `git reset --hard`, `git clean -fd`, force-push, or rewrite history on shared branches.
   Work on `student-genesis-native` and commit normally.

---

## 1. Baseline that must remain unchanged

Captured on 2026-12-02 14:51 IST, before any change:

### Processes (must still be present after our work)

| PID | User | Command |
|---|---|---|
| 1661 | root | `java -jar app.jar` |
| 1663 | gautam | `next-server` |
| 1671 | 70 | `postgres` |
| 2148 | 70 | `postgres: checkpointer` |
| 2149 | 70 | `postgres: background writer` |
| 2157 | 70 | `postgres: walwriter` |
| 2158 | 70 | `postgres: autovacuum launcher` |
| 2159 | 70 | `postgres: logical replication launcher` |
| 1163 | root | `dockerd` |
| 1588/1595/1596 | root | `containerd-shim` for gautam's containers |

### Listening ports (must remain)

| Port | Owner |
|---|---|
| `80` | gautam's Next.js |
| `8080` | gautam's Java API |
| `22` | SSH |
| `3389` | xrdp |
| `3350` | xrdp-sesman |
| `631` | CUPS |
| `53` | systemd-resolved |
| `13420` | opencode |
| `46653`, `35781`, `37207` | VS Code server |

### Verification commands (read-only; never use Docker)

```bash
ps -eo pid,user,etime,cmd | grep -E 'java -jar app.jar|next-server|postgres:' | grep -v grep
ss -ltnp
```

The output must still show gautam's processes and ports `80`/`8080`. Our new listeners are only
`8199` (sync API) and `55432` (our PostgreSQL).

---

## 2. Architecture

```
Laptop (each user)                                 Shared VM (this server)
┌─────────────────────────────┐                    ┌─────────────────────────────┐
│ Next.js frontend :3000      │                    │ apps/sync-api :8199         │
│        │                    │                    │        │                    │
│        ▼                    │   HTTP sync        │        ▼                    │
│ full API :8099  ────────────┼───────────────────►│ server PostgreSQL :55432    │
│        │                    │  (SYNC_TOKEN)      │                             │
│        ▼                    │                    │ sync-only, no annotation UI │
│ local PostgreSQL :55432     │                    │ no frontend, no full API    │
└─────────────────────────────┘                    └─────────────────────────────┘
```

- The **full API** (annotations, auth, documents, WSD editor) runs only on the laptop.
- The **sync API** is a small Hono service with only sync/status/log endpoints.
- Both databases use the same schema and migrations.
- The frontend only gets a **Sync** button/page; normal annotation work is unchanged.

---

## 3. Paths and ports

| Thing | Path / port |
|---|---|
| Repo | `/home/student/annotation_tool/genesis` |
| Node 22 | `/home/student/.nvm` |
| pnpm store | `/home/student/.local/share/pnpm` |
| Server PostgreSQL data | `/home/student/.local/share/student-genesis/server-pgdata` |
| Server PostgreSQL port | `55432` |
| Server sync API | `0.0.0.0:8199` |
| Local PostgreSQL data (laptop) | `~/.local/share/student-genesis/pgdata` |
| Local full API | `127.0.0.1:8099` |
| Local frontend | `127.0.0.1:3000` |
| Logs | `/home/student/.local/state/student-genesis/` |

---

## 4. Server setup (this VM)

### 4.1 Install PostgreSQL (binaries only; we do not use the system cluster)

```bash
sudo apt update
sudo apt install -y postgresql postgresql-contrib
```

### 4.2 Install Node 22 + pnpm (user-space)

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc
nvm install 22
nvm alias default 22
npm install -g pnpm@11.24.0
```

### 4.3 Create the user-owned cluster

```bash
cd /home/student/annotation_tool/genesis
PGDATA_DIR="$HOME/.local/share/student-genesis/server-pgdata" sh scripts/pg.sh setup
```

This runs `initdb`, writes the cluster config (port `55432`, loopback only),
starts it, creates `student_genesis`, and applies V1–V12. It never touches the
system cluster on `5432`.

### 4.4 Apply migrations

The V1–V8 baseline lives in `apps/api/db/migrations/baseline/` (moved out of `legacy/`).
V9+ lives in `apps/api/db/migrations/`.

```bash
cd /home/student/annotation_tool/genesis
DATABASE_URL=postgresql://student@127.0.0.1:55432/student_genesis \
  node apps/api/scripts/db-migrate.mjs
```

The Node runner uses `pg` (already installed) and does not need `sh` or `psql`,
so it works on Linux, macOS, and Windows PowerShell. `scripts/db-migrate.sh`
remains as a POSIX fallback only.

### 4.5 Build and start the sync API

```bash
cd /home/student/annotation_tool/genesis
cp .env.server.example .env.server
# Set DATABASE_URL and a long SYNC_TOKEN in .env.server.
# Generate one with:
#   node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"
pnpm install
pnpm --filter @genesis/sync-api build
setsid sh scripts/server/start-sync.sh \
  > "$HOME/.local/state/student-genesis/sync-api.log" 2>&1 < /dev/null &
echo $! > "$HOME/.local/state/student-genesis/sync-api.pid"
```

Do **not** run `pnpm dev` on this VM.

### 4.6 Keep it running (watchdog + cron)

The server processes are tied to the login session unless supervised. Install the
student-owned watchdog once:

```bash
cd /home/student/annotation_tool/genesis
sh scripts/server/install-cron.sh
crontab -l
```

It installs:

```cron
@reboot /home/student/annotation_tool/genesis/scripts/server/watchdog.sh
*/2 * * * * /home/student/annotation_tool/genesis/scripts/server/watchdog.sh
```

The watchdog:

- starts `server-pgdata` on `55432` if `pg_isready` fails;
- restarts `apps/sync-api` on `:8199` if `/health` fails;
- never starts the full app and never touches Docker/gautam;
- uses a lock file and only kills a PID if its `/proc/<pid>/cmdline` is
  `apps/sync-api/dist/index.js`.

This is a **user crontab**, no sudo, no system service, and it survives SSH
logout and reboot.

---

## 5. Local setup (each user's laptop)

```bash
git clone <repo> && cd genesis
# Node 22 + pnpm as above
pnpm install
# Create a user-owned cluster on 55432 (same commands as 4.3, data under ~/.local)
pnpm db:migrate
pnpm dev          # full API :8099 + frontend :3000
```

The local `.env.local` contains:

```env
DATABASE_URL=postgresql://student@127.0.0.1:55432/student_genesis
SYNC_REMOTE_URL=http://<server-ip>:8199
SYNC_REMOTE_TOKEN=<same as server SYNC_TOKEN>
```

---

## 6. Sync API surface (server)

All endpoints require `Authorization: Bearer $SYNC_TOKEN` except `/health`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | liveness + DB check |
| GET | `/api/sync/status` | schema version, workspace list, outbox heads |
| GET | `/api/sync/snapshot?workspaceId=...` | full workspace snapshot for pull/bootstrap |
| GET | `/api/sync/changes?workspaceId=...&since=...` | incremental outbox changes |
| POST | `/api/sync/apply` | apply incremental inserts/updates/deletes |
| POST | `/api/sync/merge` | legacy full WSD push |
| POST | `/api/sync/bootstrap` | first-time workspace/structure upload |
| GET | `/api/sync/runs?workspaceId=...` | sync history |
| GET | `/api/sync/conflicts?workspaceId=...` | conflict log |

The local API exposes
`/api/workspaces/:id/sync/{status,runs,conflicts,pull,push}` to the frontend
and calls the server sync API with `SYNC_TOKEN`.

---

## 7. Verification checklist (run before and after)

### 7.1 Gautam's stack unchanged

```bash
ps -eo pid,user,etime,cmd | grep -E 'java -jar app.jar|next-server|postgres:' | grep -v grep
ss -ltnp | grep -E ':80 |:8080 '
```

Expected: PIDs 1661, 1663, 1671 and workers still present; ports `80` and `8080` still listening.
If any is missing, **stop and report** — do not try to restart them.

### 7.2 Our stack

```bash
ss -ltnp | grep -E ':8199 |:55432 '
pg_isready -h 127.0.0.1 -p 55432
curl -s http://127.0.0.1:8199/health
curl -s -H "Authorization: Bearer $SYNC_TOKEN" http://127.0.0.1:8199/api/sync/status
```

Expected: `8199` and `55432` listening; `pg_isready` says accepting connections; health `UP`;
status returns `schemaVersion` and workspace counts.

### 7.3 Current state (2026-12-03, verified)

| Item | Value |
|---|---|
| Sync API | `node apps/sync-api/dist/index.js`, `0.0.0.0:8199`, health `UP`, schema `12` |
| Supervisor | user crontab: `@reboot` + `*/2 * * * *` → `scripts/server/watchdog.sh` |
| Our PostgreSQL | `127.0.0.1:55432`, data `~/.local/share/student-genesis/server-pgdata` |
| Cluster detection | `scripts/pg.sh` and `scripts/dev.mjs` auto-detect `pgdata` (laptop) vs `server-pgdata` (VM) |
| Server DB | `student_genesis`; currently has the demo workspace; the first local push bootstraps the local workspace |
| Incremental sync | V12 `sync_outbox` + triggers on WSD tables; `sync_peers` cursors; deletes captured |
| Sync token | `~/.local/state/student-genesis/sync-token` (mode 600) |
| Server env | `.env.server` at the repo root (git-ignored) |
| System PostgreSQL | `16/main` on `127.0.0.1:5432` (created by apt, unused) |
| Gautam's stack | Java `:8080`, Next.js `:80`, PostgreSQL, all still running |

Additional behavior:

- `pnpm dev` now **fails fast** if PostgreSQL is unreachable; it does not start
  the API and spam 503s. On first run it initializes the cluster via
  `pnpm db:setup`.
- Migrations run through `apps/api/scripts/db-migrate.mjs` (Node + `pg`); no
  `sh` or `psql` is required. Windows uses the same path with an existing
  PostgreSQL and `DATABASE_URL`.
- The local API exposes `GET /api/sync/health` with:
  `localDatabase`, `remoteProxy`, `remoteUrl`, `remoteSchemaVersion`,
  `remoteError`.
- The frontend header **Sync** button always calls the local API before opening
  `/sync`. If the local backend/database is down it shows a clear error with a
  Retry button; if only the server proxy is down it shows “offline” and the
  Sync buttons still attempt the call.
- After the first bootstrap, pushes/pulls are incremental: only changed WSD
  rows (senses/annotations/rejections, including deletes) are exchanged by
  outbox sequence. The Sync page shows pending/remote counts and a conflicts
  table.

Verification commands:

```bash
pgrep -af 'apps/sync-api/dist/index.js'
ss -ltnp | grep -E ':8199 |:55432 '
curl -s http://127.0.0.1:8199/health
curl -s -H "Authorization: Bearer $(cat "$HOME/.local/state/student-genesis/sync-token")" \
  http://127.0.0.1:8199/api/sync/status
crontab -l | grep watchdog
```

The sync API is reachable on the VM's LAN address (`hostname -I`, port 8199).
If the frontend/laptop is outside that network, use Tailscale/VPN or HTTPS in
front of `8199`; never expose `55432`.

### 7.4 No Docker usage

We never run `docker`. To prove it, the shell history / command log for this work contains no
`docker` command. Do not use `docker ps` as verification.

### 7.5 Git state

```bash
git status --short
git log --oneline -3
```

Expected: only intended files changed; no `.env`, tokens, or database files staged.

---

## 8. Rollback

If something goes wrong:

```bash
# Stop only our sync API (PID from the pid file)
kill "$(cat /home/student/.local/state/student-genesis/sync-api.pid)"

# Stop only our PostgreSQL cluster
/usr/lib/postgresql/16/bin/pg_ctl \
  -D /home/student/.local/share/student-genesis/server-pgdata stop

# Delete only our data (after backup)
rm -rf /home/student/.local/share/student-genesis/server-pgdata
```

Never use `docker compose down`, `docker stop`, or any Docker command as rollback.

---

## 9. Change log

| Date | Change | Verified |
|---|---|---|
| 2026-12-02 | Safety file created; baseline recorded | yes |
| 2026-12-02 | PostgreSQL 16 + Node 22/pnpm installed under `/home/student` | yes |
| 2026-12-02 | User-owned server cluster on `:55432`; V1–V12 applied | yes |
| 2026-12-02 | `legacy/` removed after baseline migration copy | yes |
| 2026-12-02 | Docker files removed from this repo | yes |
| 2026-12-02 | `apps/sync-api` added; server sync API on `:8199` | yes |
| 2026-12-02 | Sync bootstrap/push/pull tested end-to-end with a temporary workspace | yes |
| 2026-12-02 | Frontend Sync button/page added; typecheck passed | yes |
| 2026-12-03 | Diagnosed DB outage: session cleanup + `pgdata` vs `server-pgdata` | yes |
| 2026-12-03 | `pg.sh`/`dev.mjs` auto-detect the cluster; `pnpm dev` fails fast if DB is down | yes |
| 2026-12-03 | Watchdog + user cron (`@reboot`, every 2 min) installed; PG/API recovery tested | yes |
| 2026-12-03 | `/api/sync/health` + frontend Sync button/status error handling added | yes |
| 2026-12-03 | Node/`pg` migration runner added; `pnpm dev` no longer needs `sh`/`psql` | yes |
| 2026-12-03 | Server demo identity collision diagnosed; demo user renamed; bootstrap 409 guard added | yes |
| 2026-12-03 | V12 outbox/triggers/cursors: incremental push, pull, and deletes tested | yes |
| 2026-12-03 | Sync page pending/remote counts + conflict list added; typecheck passed | yes |
| 2026-12-03 | Server PostgreSQL + sync API restarted (schema 12); gautam's stack untouched | yes |
