import pg from "pg";
import { config } from "../config.js";
import type { SyncChange, SyncConflict } from "../services/sync.types.js";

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

export interface SyncCursor {
  lastSentSeq: number;
  lastRemoteSeq: number;
}

export async function getCursor(
  peerId: string,
  workspaceId: string,
): Promise<SyncCursor | null> {
  const result = await syncPool.query<{
    last_sent_seq: string;
    last_remote_seq: string;
  }>(
    "SELECT last_sent_seq, last_remote_seq FROM sync_peers WHERE peer_id = $1 AND workspace_id = $2::uuid",
    [peerId, workspaceId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    lastSentSeq: Number(row.last_sent_seq ?? 0),
    lastRemoteSeq: Number(row.last_remote_seq ?? 0),
  };
}

export async function upsertCursor(
  peerId: string,
  workspaceId: string,
  lastSentSeq: number,
  lastRemoteSeq: number,
): Promise<void> {
  await syncPool.query(
    `INSERT INTO sync_peers
       (peer_id, workspace_id, last_sent_seq, last_remote_seq, last_sync_at)
     VALUES ($1, $2::uuid, $3, $4, now())
     ON CONFLICT (peer_id, workspace_id) DO UPDATE SET
       last_sent_seq = GREATEST(sync_peers.last_sent_seq, EXCLUDED.last_sent_seq),
       last_remote_seq = GREATEST(sync_peers.last_remote_seq, EXCLUDED.last_remote_seq),
       last_sync_at = now()`,
    [peerId, workspaceId, lastSentSeq, lastRemoteSeq],
  );
}

export async function localOutboxMax(workspaceId: string): Promise<number> {
  const result = await syncPool.query<{ latest: string }>(
    "SELECT COALESCE(MAX(seq), 0)::bigint AS latest FROM sync_outbox WHERE workspace_id = $1::uuid",
    [workspaceId],
  );
  return Number(result.rows[0]?.latest ?? 0);
}

export async function localPendingCount(
  workspaceId: string,
  since: number,
): Promise<number> {
  const result = await syncPool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM sync_outbox WHERE workspace_id = $1::uuid AND seq > $2",
    [workspaceId, since],
  );
  return result.rows[0]?.count ?? 0;
}

export async function listLocalChanges(
  workspaceId: string,
  since: number,
  limit = 500,
): Promise<SyncChange[]> {
  const capped = Math.min(Math.max(limit, 1), 500);
  const result = await syncPool.query(
    `SELECT seq, workspace_id, entity, entity_id, op, payload, origin, changed_at
       FROM sync_outbox
      WHERE workspace_id = $1::uuid AND seq > $2
      ORDER BY seq ASC
      LIMIT $3`,
    [workspaceId, since, capped],
  );
  return result.rows.map((row) => ({
    seq: Number(row.seq),
    workspace_id: row.workspace_id,
    entity: row.entity,
    entity_id: row.entity_id,
    op: row.op,
    payload: row.payload,
    origin: row.origin,
    changed_at:
      row.changed_at instanceof Date
        ? row.changed_at.toISOString()
        : String(row.changed_at),
  }));
}

export async function listLocalConflicts(
  workspaceId: string,
  limit = 100,
): Promise<SyncConflict[]> {
  const capped = Math.min(Math.max(limit, 1), 500);
  const result = await syncPool.query(
    `SELECT id, entity, entity_id, resolution, created_at, local_payload, remote_payload
       FROM sync_conflicts
      WHERE workspace_id = $1::uuid
      ORDER BY created_at DESC
      LIMIT $2`,
    [workspaceId, capped],
  );
  return result.rows.map((row) => ({
    id: row.id,
    entity: row.entity,
    entityId: row.entity_id,
    resolution: row.resolution,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    localPayload: row.local_payload ?? null,
    remotePayload: row.remote_payload ?? null,
  }));
}
