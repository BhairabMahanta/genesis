#!/usr/bin/env node
/**
 * Local development launcher (no Docker).
 *
 * `pnpm dev`            -> API + web, prefixed logs, fixed ports
 * `pnpm dev:api`        -> API only
 * `pnpm dev:web`        -> web only
 *
 * Database: a user-owned PostgreSQL cluster on 127.0.0.1:55432, managed by
 * `scripts/pg.sh` (init/start/stop). Set DEV_PG_AUTO=false to manage it
 * yourself, and DEV_MIGRATE=false to skip migrations on startup.
 *
 * Reads optional `.env.local` / `.env` files from the repository root.
 * Existing process environment variables always win over file values.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] ?? "all";

if (!["all", "api", "web"].includes(mode)) {
  console.error(`[dev] Unknown mode "${mode}". Use one of: all, api, web.`);
  process.exit(1);
}

function loadEnvFile(file) {
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    if (process.env[key] !== undefined) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      const comment = value.indexOf(" #");
      if (comment >= 0) value = value.slice(0, comment).trim();
    }
    process.env[key] = value;
  }
}

// `.env.local` is the higher-precedence local override; `.env` fills the rest.
loadEnvFile(path.join(root, ".env.local"));
loadEnvFile(path.join(root, ".env"));

const apiPort = process.env.API_PORT ?? "8099";
const webPort = process.env.WEB_PORT ?? "3000";
const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? `http://localhost:${apiPort}`;
const internalApiUrl = process.env.INTERNAL_API_URL ?? apiUrl;
const localApiUrl = `http://localhost:${apiPort}`;

const baseEnv = {
  ...process.env,
  API_REQUEST_LOGS: process.env.API_REQUEST_LOGS ?? "true",
  NEXT_PUBLIC_API_URL: apiUrl,
  INTERNAL_API_URL: internalApiUrl,
  CORS_ALLOWED_ORIGINS:
    process.env.CORS_ALLOWED_ORIGINS ??
    `http://localhost:${webPort},http://127.0.0.1:${webPort}`,
  STORAGE_PROVIDER: process.env.STORAGE_PROVIDER ?? "local",
  NEXT_TELEMETRY_DISABLED: "1",
};

if (!baseEnv.DATABASE_URL && !baseEnv.DB_URL) {
  baseEnv.DATABASE_URL = "postgresql://student@127.0.0.1:55432/student_genesis";
}
if (!baseEnv.JWT_SECRET) {
  baseEnv.JWT_SECRET = "dev-only-insecure-secret-min-32-chars-long!!";
}

// The managed cluster is always on 55432. The API URL may point elsewhere
// (external DB); `databaseReachable()` uses the URL's host/port.
baseEnv.PGPORT = process.env.PGPORT ?? "55432";
try {
  const database = new URL(baseEnv.DATABASE_URL);
  baseEnv.PGDATABASE =
    process.env.PGDATABASE ?? (database.pathname.replace(/^\//, "") || "student_genesis");
} catch {
  baseEnv.PGDATABASE = process.env.PGDATABASE ?? "student_genesis";
}
baseEnv.PGDATA_DIR = process.env.PGDATA_DIR ?? resolvePgDataDir();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: baseEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  const stdout = (result.stdout ?? "").trim();
  const stderr = (result.stderr ?? "").trim();
  return {
    ok: result.status === 0 && !result.error,
    status: result.status,
    error: result.error,
    stdout,
    stderr,
    out: [stdout, stderr].filter(Boolean).join("\n"),
  };
}

function warn(message) {
  console.warn(`[dev] ${message}`);
}

function usesLocalDatabase() {
  try {
    const url = new URL(baseEnv.DATABASE_URL);
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

function resolvePgDataDir() {
  if (process.env.PGDATA_DIR) return process.env.PGDATA_DIR;
  const base = path.join(homedir(), ".local/share/student-genesis");
  const local = path.join(base, "pgdata");
  const server = path.join(base, "server-pgdata");
  if (
    existsSync(path.join(server, "PG_VERSION")) &&
    !existsSync(path.join(local, "PG_VERSION"))
  ) {
    return server;
  }
  return local;
}

function dbHost() {
  try {
    return new URL(baseEnv.DATABASE_URL).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return "127.0.0.1";
  }
}

function dbPort() {
  try {
    return new URL(baseEnv.DATABASE_URL).port || "5432";
  } catch {
    return "5432";
  }
}

function pgScript(args) {
  return run("sh", [path.join(root, "scripts", "pg.sh"), ...args]);
}

function clusterInitialized() {
  return existsSync(path.join(baseEnv.PGDATA_DIR, "PG_VERSION"));
}

function databaseReachable() {
  return new Promise((resolve) => {
    const socket = net.createConnection({
      host: dbHost(),
      port: Number(dbPort()),
    });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(2000);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function fatal(message) {
  console.error(`[dev] ${message}`);
  process.exit(1);
}

async function ensureDatabase() {
  const local = usesLocalDatabase();
  const auto = !["false", "0", "no", "off"].includes(
    (process.env.DEV_PG_AUTO ?? "true").toLowerCase(),
  );

  if (process.platform === "win32" && local && !(await databaseReachable())) {
    fatal(
      "PostgreSQL is not reachable on Windows. Start your existing PostgreSQL service/container and set DATABASE_URL. " +
        "The user-owned `pg.sh` helper is POSIX-only; migrations run through Node and do not need `psql`.",
    );
  }

  if (local && auto && !(await databaseReachable())) {
    if (!clusterInitialized()) {
      console.log(`[dev] PostgreSQL cluster not initialized at ${baseEnv.PGDATA_DIR}`);
      console.log("[dev] running `pnpm db:setup` (init + database + migrations)...");
      const setup = pgScript(["setup"]);
      if (setup.out) console.log(indent(setup.out));
      if (!setup.ok) {
        fatal("could not set up PostgreSQL. Run `pnpm db:setup` manually.");
      }
    } else {
      console.log("[dev] starting the user-owned PostgreSQL cluster...");
      const started = pgScript(["start"]);
      if (started.out) console.log(indent(started.out));
      if (!started.ok) {
        fatal("could not start PostgreSQL. Run `pnpm db:start` and try again.");
      }
    }
    for (let i = 0; i < 30 && !(await databaseReachable()); i++) await sleep(500);
  }

  if (!(await databaseReachable())) {
    const hint = local
      ? "Run `pnpm db:setup` on first use, or `pnpm db:start` if the cluster exists."
      : "Check DATABASE_URL and that the external database is running.";
    fatal(`PostgreSQL is not reachable at ${dbHost()}:${dbPort()}. ${hint}`);
  }

  if (!["false", "0", "no", "off"].includes((process.env.DEV_MIGRATE ?? "true").toLowerCase())) {
    console.log("[dev] applying migrations...");
    const migrated = run(process.execPath, [
      path.join(root, "apps/api/scripts/db-migrate.mjs"),
    ]);
    if (migrated.out) {
      for (const line of migrated.out.split(/\r?\n/)) {
        if (line.trim()) console.log(line);
      }
    }
    if (!migrated.ok) {
      if (migrated.error) {
        console.error(`[migrate] ${migrated.error.message}`);
      }
      fatal("migrations failed; see the error above and re-run `pnpm dev`.");
    }
  }
}

function indent(text) {
  return text.split(/\r?\n/).map((line) => `  ${line}`).join("\n");
}

async function waitForApi(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${localApiUrl}/api/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) return true;
    } catch {
      // API still starting, or the port is not listening yet.
    }
    await sleep(1000);
  }
  return false;
}

const colorEnabled = process.stdout.isTTY && !process.env.NO_COLOR;
const colors = {
  backend: "\x1b[34m",
  frontend: "\x1b[32m",
  reset: "\x1b[0m",
};

function prefixFor(name) {
  const label = `[${name.toUpperCase()}]`;
  return colorEnabled && name in colors
    ? `${colors[name]}${label}${colors.reset}`
    : label;
}

function prefixStream(stream, prefix, target) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      target.write(`${prefix} ${line}\n`);
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) target.write(`${prefix} ${buffer}\n`);
  });
}

function portAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(Number(port));
  });
}

const checks = [];
if (mode !== "web") checks.push(["backend", apiPort]);
if (mode !== "api") checks.push(["frontend", webPort]);

for (const [name, port] of checks) {
  if (!(await portAvailable(port))) {
    const variable = name === "backend" ? "API_PORT" : "WEB_PORT";
    console.error(`[dev] ${name} port ${port} is already in use.`);
    console.error(`[dev] Stop the existing process or set ${variable} to a free port.`);
    process.exit(1);
  }
}

if (mode !== "web") {
  await ensureDatabase();
}

console.log(
  `[dev] ${mode === "web" ? "expecting backend" : "backend"}  http://localhost:${apiPort}`,
);
if (mode !== "api") console.log(`[dev] frontend http://localhost:${webPort}`);
try {
  const database = new URL(baseEnv.DATABASE_URL);
  console.log(
    `[dev] database ${database.hostname}:${database.port || "5432"}${database.pathname}`,
  );
} catch {
  // Non-URL database values are validated by the API itself.
}
console.log("[dev] Press Ctrl+C to stop all processes.\n");

let shuttingDown = false;
const children = new Set();

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      shell: true,
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\n[dev] stopping backend/frontend...");
  for (const child of children) killTree(child);
  setTimeout(() => process.exit(code), 800).unref();
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

function pnpmInvocation(args) {
  const execPath = process.env.npm_execpath;
  if (!execPath) {
    if (process.platform === "win32") {
      const quoted = args.map((arg) => `"${arg.replace(/"/g, '\\"')}"`).join(" ");
      return {
        command: process.env.ComSpec ?? "cmd.exe",
        args: ["/d", "/s", "/c", `pnpm ${quoted}`],
      };
    }
    return { command: "pnpm", args };
  }
  if (/\.(?:c?js|mjs)$/i.test(execPath)) {
    return { command: process.execPath, args: [execPath, ...args] };
  }
  if (/\.cmd$/i.test(execPath)) {
    const quoted = args.map((arg) => `"${arg.replace(/"/g, '\\"')}"`).join(" ");
    return {
      command: process.env.ComSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", `"${execPath}" ${quoted}`],
    };
  }
  return { command: execPath, args };
}

function start(name, args, env) {
  const invocation = pnpmInvocation(args);
  const child = spawn(invocation.command, invocation.args, {
    cwd: root,
    env,
    stdio: ["inherit", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  children.add(child);
  const prefix = prefixFor(name);
  prefixStream(child.stdout, prefix, process.stdout);
  prefixStream(child.stderr, prefix, process.stderr);
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (shuttingDown) return;
    console.log(`${prefix} exited (${signal ?? code ?? "unknown"})`);
    shutdown(code ?? 1);
  });
  return child;
}

async function seedDemo() {
  if (process.env.NODE_ENV === "production") {
    console.log("[seed] skipped (NODE_ENV=production)");
    return;
  }
  if (["false", "0", "no", "off"].includes((process.env.DEV_SEED_DEMO ?? "").toLowerCase())) {
    console.log("[seed] skipped (DEV_SEED_DEMO is off)");
    return;
  }
  console.log("[seed] waiting for the API to become healthy...");
  if (!(await waitForApi())) {
    warn("API was not healthy within 90s; run `pnpm seed:demo` once it is up.");
    return;
  }
  const child = spawn(process.execPath, [path.join(root, "scripts", "seed-demo.mjs")], {
    cwd: root,
    env: { ...baseEnv, API_URL: localApiUrl, WEB_URL: `http://localhost:${webPort}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  const prefix = prefixFor("seed");
  prefixStream(child.stdout, prefix, process.stdout);
  prefixStream(child.stderr, prefix, process.stderr);
  child.on("exit", (code) => {
    children.delete(child);
    if (shuttingDown) return;
    if (code === 0) console.log("[seed] demo login: demo (or demo@genesis.local) / Demo@12345");
    else warn("demo seeding failed; run `pnpm seed:demo` once the API is up to retry.");
  });
}

if (mode !== "web") {
  start("backend", ["--filter", "@genesis/api", "dev"], {
    ...baseEnv,
    PORT: apiPort,
  });
}
if (mode !== "api") {
  start(
    "frontend",
    ["--filter", "@genesis/web", "exec", "next", "dev", "-p", webPort],
    {
      ...baseEnv,
      PORT: webPort,
    },
  );
}
if (mode !== "web") {
  void seedDemo();
}
