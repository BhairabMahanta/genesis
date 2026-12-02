import pg from "pg";
import { config } from "../config.js";

const { Pool } = pg;
const connectionString = process.env["DATABASE_URL"] ?? config.databaseUrl;

if (!connectionString) {
  throw new Error("DATABASE_URL is required for the sync module");
}

/**
 * Dedicated pg pool for sync snapshot/apply SQL. The rest of the API keeps
 * using Prisma; sync needs bulk upserts and compound conflict targets that are
 * clearer in raw SQL.
 */
export const syncPool = new Pool({
  connectionString,
  max: 5,
  idleTimeoutMillis: 30_000,
});

syncPool.on("error", (error) => {
  console.error("[sync] unexpected PostgreSQL pool error:", error);
});

export async function localSchemaVersion(): Promise<number> {
  const result = await syncPool.query<{ version: number }>(
    "SELECT COALESCE(MAX(version), 0)::int AS version FROM genesis_schema_migrations",
  );
  return result.rows[0]?.version ?? 0;
}
