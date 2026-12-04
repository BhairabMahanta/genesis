import { pool } from "./db.js";
import { SyncHttpError } from "./errors.js";
import { isUuid } from "./snapshot.js";
import type { SyncChange, SyncChangesPage } from "./types.js";

export async function listChanges(
  workspaceId: string,
  since: number,
  excludeOrigin: string,
  limit = 500,
): Promise<SyncChangesPage> {
  if (!isUuid(workspaceId)) {
    throw new SyncHttpError(400, "workspaceId must be a UUID");
  }
  const safeSince = Number.isFinite(since) ? Math.max(0, Math.trunc(since)) : 0;
  const capped = Math.min(Math.max(Math.trunc(limit), 1), 500);

  const result = await pool.query(
    `SELECT seq, workspace_id, entity, entity_id, op, payload, origin, changed_at
       FROM sync_outbox
      WHERE workspace_id = $1::uuid
        AND seq > $2
        AND ($3 = '' OR origin IS DISTINCT FROM $3)
      ORDER BY seq ASC
      LIMIT $4`,
    [workspaceId, safeSince, excludeOrigin, capped],
  );

  const latest = await pool.query<{ latest: string }>(
    "SELECT COALESCE(MAX(seq), 0)::bigint AS latest FROM sync_outbox WHERE workspace_id = $1::uuid",
    [workspaceId],
  );

  const changes: SyncChange[] = result.rows.map((row) => ({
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

  return {
    changes,
    nextSeq: changes.length > 0 ? changes[changes.length - 1].seq : safeSince,
    latestSeq: Number(latest.rows[0]?.latest ?? 0),
    hasMore: changes.length === capped,
  };
}
