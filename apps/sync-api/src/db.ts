import pg from "pg";
import { env } from "./env.js";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 5,
  idleTimeoutMillis: 30_000,
});

pool.on("error", (error) => {
  console.error("[sync-api] unexpected PostgreSQL pool error:", error);
});

export async function getSchemaVersion(): Promise<number> {
  const result = await pool.query<{ version: number }>(
    "SELECT COALESCE(MAX(version), 0)::int AS version FROM genesis_schema_migrations",
  );
  return result.rows[0]?.version ?? 0;
}

export async function isDatabaseHealthy(): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
