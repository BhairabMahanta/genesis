import { pool, getSchemaVersion } from "./db.js";
import type { SyncRunSummary, SyncStatus, SyncWorkspaceSummary } from "./types.js";

export async function getStatus(excludePeer = ""): Promise<SyncStatus> {
  const schemaVersion = await getSchemaVersion();
  const excludeOrigin = excludePeer === "" ? "" : `remote:${excludePeer}`;
  const result = await pool.query<{
    id: string;
    name: string;
    annotation_type: string;
    status: string;
    document_count: number;
    sense_count: number;
    annotation_count: number;
    latest_seq: string;
    foreign_seq: string;
  }>(
    `SELECT w.id, w.name, w.annotation_type, w.status,
            (SELECT count(*)::int FROM documents d WHERE d.workspace_id = w.id) AS document_count,
            (SELECT count(*)::int FROM wsd_sense s WHERE s.workspace_id = w.id) AS sense_count,
            (SELECT count(*)::int FROM wsd_annotation a WHERE a.workspace_id = w.id) AS annotation_count,
            (SELECT COALESCE(MAX(o.seq), 0)::bigint FROM sync_outbox o WHERE o.workspace_id = w.id) AS latest_seq,
            (SELECT COALESCE(MAX(o.seq), 0)::bigint FROM sync_outbox o
              WHERE o.workspace_id = w.id
                AND ($1 = '' OR o.origin IS DISTINCT FROM $1)) AS foreign_seq
       FROM workspaces w
      ORDER BY w.name ASC`,
    [excludeOrigin],
  );

  const workspaces: SyncWorkspaceSummary[] = result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    annotationType: row.annotation_type,
    status: row.status,
    documentCount: row.document_count,
    senseCount: row.sense_count,
    annotationCount: row.annotation_count,
    latestSeq: Number(row.latest_seq ?? 0),
    foreignLatestSeq: Number(row.foreign_seq ?? 0),
  }));

  return { schemaVersion, now: new Date().toISOString(), workspaces };
}

interface RunRow {
  id: string;
  workspace_id: string | null;
  direction: string;
  actor_id: string | null;
  status: string;
  started_at: Date;
  finished_at: Date | null;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, unknown> | null;
  error: string | null;
}

function mapRun(row: RunRow): SyncRunSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    direction: row.direction,
    actorId: row.actor_id,
    status: row.status,
    startedAt: row.started_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
    applied: row.applied,
    skipped: row.skipped,
    conflicts: row.conflicts,
    details: row.details,
    error: row.error,
  };
}

export async function listRuns(
  workspaceId: string | null,
  limit = 50,
): Promise<SyncRunSummary[]> {
  const capped = Math.min(Math.max(limit, 1), 200);
  const result = workspaceId
    ? await pool.query<RunRow>(
        `SELECT * FROM sync_runs WHERE workspace_id = $1 ORDER BY started_at DESC LIMIT $2`,
        [workspaceId, capped],
      )
    : await pool.query<RunRow>(
        `SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT $1`,
        [capped],
      );
  return result.rows.map(mapRun);
}

export async function listConflicts(
  workspaceId: string | null,
  limit = 100,
): Promise<Array<Record<string, unknown>>> {
  const capped = Math.min(Math.max(limit, 1), 500);
  const result = workspaceId
    ? await pool.query(
        `SELECT * FROM sync_conflicts WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [workspaceId, capped],
      )
    : await pool.query(
        `SELECT * FROM sync_conflicts ORDER BY created_at DESC LIMIT $1`,
        [capped],
      );
  return result.rows as Array<Record<string, unknown>>;
}
