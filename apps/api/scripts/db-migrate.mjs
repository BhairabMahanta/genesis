#!/usr/bin/env node
/**
 * Cross-platform migration runner for Genesis.
 *
 * Replaces the old `scripts/db-migrate.sh` + `psql` path used by `pnpm dev`,
 * which failed on Windows PowerShell because `sh`/`psql` are usually absent.
 * Uses the `pg` package that is already installed with the API.
 *
 * Usage:
 *   DATABASE_URL=postgresql://... node apps/api/scripts/db-migrate.mjs
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Client } = pg;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const baselineDir = path.join(repoRoot, "apps/api/db/migrations/baseline");
const apiDir = path.join(repoRoot, "apps/api/db/migrations");
const BASELINE_MAX = 8;

function connectionString() {
  const url = process.env.DATABASE_URL ?? process.env.DB_URL;
  if (!url || url.trim() === "") {
    throw new Error("DATABASE_URL (or DB_URL) must be set");
  }
  return url;
}

function listMigrations() {
  const entries = [];
  for (const dir of [baselineDir, apiDir]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const match = /^V(\d+)__(.+)\.sql$/.exec(name);
      if (!match) continue;
      const version = Number(match[1]);
      if (!Number.isFinite(version)) continue;
      entries.push({ version, name, file: path.join(dir, name) });
    }
  }

  entries.sort((a, b) => a.version - b.version || a.name.localeCompare(b.name));

  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.version)) {
      throw new Error(`Duplicate migration version V${entry.version} (${entry.name})`);
    }
    seen.add(entry.version);
  }

  if (entries.length === 0) {
    throw new Error("No migration files found under apps/api/db/migrations");
  }
  return entries;
}

async function main() {
  const files = listMigrations();
  const client = new Client({ connectionString: connectionString() });

  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.genesis_schema_migrations (
        version    integer PRIMARY KEY,
        name       text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const recorded = await client.query(
      "SELECT count(*)::int AS count FROM public.genesis_schema_migrations",
    );
    const hasSchema = await client.query(
      "SELECT to_regclass('public.workspaces') IS NOT NULL AS present",
    );

    if ((recorded.rows[0]?.count ?? 0) === 0 && hasSchema.rows[0]?.present) {
      console.log(
        `[migrate] existing schema found: recording V1-V${BASELINE_MAX} as applied`,
      );
      for (const file of files.filter((entry) => entry.version <= BASELINE_MAX)) {
        await client.query(
          `INSERT INTO public.genesis_schema_migrations (version, name)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [file.version, file.name.replace(/\.sql$/, "")],
        );
      }
    }

    let applied = 0;
    for (const file of files) {
      const already = await client.query(
        "SELECT 1 FROM public.genesis_schema_migrations WHERE version = $1",
        [file.version],
      );
      if ((already.rowCount ?? 0) > 0) {
        continue;
      }

      console.log(`[migrate] applying ${file.name}`);
      const sql = readFileSync(file.file, "utf8");

      await client.query("BEGIN");
      try {
        // V1 sets search_path to '' via pg_dump output. Reset it before and
        // after each file so the version insert and later migrations see public.
        await client.query("SET LOCAL search_path TO public");
        await client.query(sql);
        await client.query("SET LOCAL search_path TO public");
        await client.query(
          `INSERT INTO public.genesis_schema_migrations (version, name)
           VALUES ($1, $2)`,
          [file.version, file.name.replace(/\.sql$/, "")],
        );
        await client.query("COMMIT");
        applied += 1;
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(
          `failed applying ${file.name}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    console.log(`[migrate] done (${applied} applied)`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(
    `[migrate] ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
