import { randomUUID } from "node:crypto";
import { applySyncChanges } from "@genesis/sync-core";
import { pool, getSchemaVersion } from "./db.js";
import { SyncHttpError } from "./errors.js";
import { isUuid } from "./snapshot.js";
import type { SyncApplyResult, SyncChange } from "./types.js";

/**
 * Server-side apply wrapper. The entity merge/upsert logic lives in
 * `@genesis/sync-core` and is shared with the local full API.
 */
export async function applyChanges(
  workspaceId: string,
  schemaVersion: number,
  changes: SyncChange[],
  peer: string,
): Promise<SyncApplyResult> {
  if (!isUuid(workspaceId)) {
    throw new SyncHttpError(400, "workspaceId must be a UUID");
  }
  const serverVersion = await getSchemaVersion();
  if (schemaVersion !== serverVersion) {
    throw new SyncHttpError(
      409,
      `Schema version mismatch: local=${schemaVersion} server=${serverVersion}. Apply migrations on both sides.`,
    );
  }

  const workspace = await pool.query("SELECT 1 FROM workspaces WHERE id = $1::uuid", [
    workspaceId,
  ]);
  if (workspace.rows.length === 0) {
    throw new SyncHttpError(404, "Workspace not found");
  }

  if (changes.length > 500) {
    throw new SyncHttpError(413, "Too many changes in one batch (max 500)");
  }

  const runId = randomUUID();
  await pool.query(
    `INSERT INTO sync_runs (id, workspace_id, direction, actor_id, status, details)
     VALUES ($1, $2, 'apply', $3, 'running', $4)`,
    [runId, workspaceId, peer, JSON.stringify({ peer })],
  );

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Tag applied rows with this peer's origin so other clients receive them,
    // while the originating client excludes its own changes on pull.
    await client.query("SELECT set_config('app.sync_origin', $1, true)", [
      `remote:${peer}`,
    ]);

    const result = await applySyncChanges(client, changes, runId, workspaceId, {
      incomingSide: "local",
      suppressLocalOutbox: false,
    });

    await client.query("COMMIT");

    await pool.query(
      `UPDATE sync_runs
          SET status = 'success', finished_at = now(),
              applied = $2, skipped = $3, conflicts = $4, details = $5
        WHERE id = $1`,
      [
        runId,
        result.applied,
        result.skipped,
        result.conflicts,
        JSON.stringify({ ...result.details, peer }),
      ],
    );

    return {
      runId,
      applied: result.applied,
      skipped: result.skipped,
      conflicts: result.conflicts,
      details: result.details,
      conflictDetails: result.conflictDetails,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    await pool.query(
      `UPDATE sync_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
      [runId, error instanceof Error ? error.message : String(error)],
    );
    throw error;
  } finally {
    client.release();
  }
}
