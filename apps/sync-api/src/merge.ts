import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, getSchemaVersion } from "./db.js";
import { SyncHttpError } from "./errors.js";
import { isUuid } from "./snapshot.js";
import type { SyncMergeResult, SyncPushPayload, SyncRecord } from "./types.js";

function str(row: SyncRecord, key: string, fallback = ""): string {
  const value = row[key];
  if (typeof value === "string") return value;
  if (value == null) return fallback;
  return String(value);
}

function optionalStr(row: SyncRecord, key: string): string | null {
  const value = row[key];
  if (value == null) return null;
  return typeof value === "string" ? value : String(value);
}

function dateValue(row: SyncRecord, key: string, fallback: Date): Date {
  const value = row[key];
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return fallback;
}

function intValue(row: SyncRecord, key: string, fallback = 0): number {
  const value = Number(row[key]);
  return Number.isFinite(value) ? value : fallback;
}

async function recordConflict(
  client: PoolClient,
  runId: string,
  workspaceId: string,
  entity: string,
  entityId: string,
  localPayload: unknown,
  remotePayload: unknown,
  resolution: string,
): Promise<void> {
  await client.query(
    `INSERT INTO sync_conflicts
       (id, run_id, workspace_id, entity, entity_id, local_payload, remote_payload, resolution)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      randomUUID(),
      runId,
      workspaceId,
      entity,
      entityId,
      localPayload == null ? null : JSON.stringify(localPayload),
      remotePayload == null ? null : JSON.stringify(remotePayload),
      resolution,
    ],
  );
}

async function savepoint<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
  await client.query("SAVEPOINT sync_item");
  try {
    const result = await fn();
    await client.query("RELEASE SAVEPOINT sync_item");
    return result;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT sync_item");
    throw error;
  }
}

export async function mergePush(
  payload: SyncPushPayload,
  peer: string,
): Promise<SyncMergeResult> {
  const { workspaceId, actorId } = payload;
  if (!isUuid(workspaceId)) {
    throw new SyncHttpError(400, "workspaceId must be a UUID");
  }
  if (!isUuid(actorId)) {
    throw new SyncHttpError(400, "actorId must be a UUID");
  }

  const schemaVersion = await getSchemaVersion();
  if (payload.schemaVersion !== schemaVersion) {
    throw new SyncHttpError(
      409,
      `Schema version mismatch: local=${payload.schemaVersion} server=${schemaVersion}. Apply migrations on both sides.`,
    );
  }

  const workspace = await pool.query(
    "SELECT id, owner_id FROM workspaces WHERE id = $1",
    [workspaceId],
  );
  if (workspace.rows.length === 0) {
    throw new SyncHttpError(404, "Workspace not found");
  }

  const roleResult = await pool.query<{ role: string | null }>(
    `SELECT CASE WHEN w.owner_id = $2::uuid THEN 'ADMIN' ELSE m.role END AS role
       FROM workspaces w
       LEFT JOIN workspace_members m
         ON m.workspace_id = w.id AND m.user_id = $2::uuid
      WHERE w.id = $1::uuid`,
    [workspaceId, actorId],
  );
  const actorRole = roleResult.rows[0]?.role ?? null;
  if (!actorRole) {
    throw new SyncHttpError(403, "actor is not a workspace member");
  }
  const isAdmin = actorRole === "ADMIN";

  const runId = randomUUID();
  await pool.query(
    `INSERT INTO sync_runs (id, workspace_id, direction, actor_id, status, details)
     VALUES ($1, $2, 'push', $3, 'running', $4)`,
    [runId, workspaceId, actorId, JSON.stringify({ peer })],
  );

  const details = {
    senses: { applied: 0, skipped: 0 },
    annotations: { applied: 0, skipped: 0 },
    rejections: { applied: 0, skipped: 0 },
  };
  let applied = 0;
  let skipped = 0;
  let conflicts = 0;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // --- Senses (admin only) -------------------------------------------------
    if (!isAdmin && payload.senses.length > 0) {
      conflicts += payload.senses.length;
      details.senses.skipped += payload.senses.length;
      skipped += payload.senses.length;
      for (const sense of payload.senses) {
        await recordConflict(
          client,
          runId,
          workspaceId,
          "wsd_sense",
          str(sense, "id", "unknown"),
          sense,
          null,
          "skipped: actor is not an admin",
        );
      }
    } else if (isAdmin) {
      for (const sense of payload.senses) {
        const senseId = str(sense, "id");
        const word = str(sense, "word").trim();
        const label = str(sense, "sense_label").trim();
        if (!isUuid(senseId) || word === "" || label === "") {
          conflicts++;
          details.senses.skipped++;
          skipped++;
          await recordConflict(client, runId, workspaceId, "wsd_sense", senseId || "invalid", sense, null, "skipped: invalid sense");
          continue;
        }

        try {
          const result = await savepoint(client, async () => {
            const duplicate = await client.query(
              `SELECT id FROM wsd_sense
                WHERE workspace_id = $1::uuid
                  AND lower(word) = lower($2)
                  AND lower(sense_label) = lower($3)
                  AND id <> $4::uuid
                LIMIT 1`,
              [workspaceId, word, label, senseId],
            );
            if (duplicate.rows.length > 0) {
              return { conflict: "duplicate natural key" as const };
            }

            const now = new Date();
            const createdAt = dateValue(sense, "created_at", now);
            const updatedAt = dateValue(sense, "updated_at", createdAt);
            const inserted = await client.query(
              `INSERT INTO wsd_sense
                 (id, created_at, created_by, updated_at, updated_by, version,
                  description, gloss, examples, sense_label, word, workspace_id)
               VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid)
               ON CONFLICT (id) DO UPDATE SET
                 description = EXCLUDED.description,
                 gloss = EXCLUDED.gloss,
                 examples = EXCLUDED.examples,
                 sense_label = EXCLUDED.sense_label,
                 word = EXCLUDED.word,
                 updated_at = EXCLUDED.updated_at,
                 updated_by = EXCLUDED.updated_by,
                 version = COALESCE(wsd_sense.version, 0) + 1
               WHERE EXCLUDED.updated_at >= wsd_sense.updated_at
               RETURNING id`,
              [
                senseId,
                createdAt,
                str(sense, "created_by", actorId),
                updatedAt,
                actorId,
                intValue(sense, "version", 0),
                optionalStr(sense, "description"),
                optionalStr(sense, "gloss"),
                optionalStr(sense, "examples"),
                label,
                word,
                workspaceId,
              ],
            );
            return { updated: (inserted.rowCount ?? 0) > 0 };
          });

          if ("conflict" in result) {
            conflicts++;
            details.senses.skipped++;
            skipped++;
            await recordConflict(client, runId, workspaceId, "wsd_sense", senseId, sense, null, `skipped: ${result.conflict}`);
          } else if (result.updated) {
            applied++;
            details.senses.applied++;
          } else {
            skipped++;
            details.senses.skipped++;
            await recordConflict(client, runId, workspaceId, "wsd_sense", senseId, sense, null, "skipped: older than server row");
          }
        } catch (error) {
          conflicts++;
          details.senses.skipped++;
          skipped++;
          await recordConflict(client, runId, workspaceId, "wsd_sense", senseId, sense, null, `error: ${(error as Error).message}`);
        }
      }
    }

    // --- Annotations ---------------------------------------------------------
    for (const annotation of payload.annotations) {
      const annotationId = isUuid(str(annotation, "id")) ? str(annotation, "id") : randomUUID();
      const tokenId = str(annotation, "token_id");
      const senseId = str(annotation, "sense_id");
      const annotatorId = str(annotation, "annotator_id");

      if (!isUuid(tokenId) || !isUuid(senseId) || annotatorId === "") {
        conflicts++;
        details.annotations.skipped++;
        skipped++;
        await recordConflict(client, runId, workspaceId, "wsd_annotation", annotationId, annotation, null, "skipped: invalid ids");
        continue;
      }
      if (annotatorId !== actorId) {
        conflicts++;
        details.annotations.skipped++;
        skipped++;
        await recordConflict(client, runId, workspaceId, "wsd_annotation", annotationId, annotation, null, "skipped: annotator is not the sync actor");
        continue;
      }

      try {
        const result = await savepoint(client, async () => {
          const token = await client.query<{ document_id: string }>(
            `SELECT t.document_id
               FROM tokens t
               JOIN documents d ON d.id = t.document_id
              WHERE t.id = $1::uuid AND d.workspace_id = $2::uuid`,
            [tokenId, workspaceId],
          );
          if (token.rows.length === 0) return { conflict: "token not found in workspace" as const };

          const sense = await client.query(
            "SELECT 1 FROM wsd_sense WHERE id = $1::uuid AND workspace_id = $2::uuid",
            [senseId, workspaceId],
          );
          if (sense.rows.length === 0) return { conflict: "sense not found in workspace" as const };

          const now = new Date();
          const timestamp = dateValue(annotation, "timestamp", now);
          const createdAt = dateValue(annotation, "created_at", timestamp);
          const updatedAt = dateValue(annotation, "updated_at", timestamp);
          const inserted = await client.query(
            `INSERT INTO wsd_annotation
               (id, created_at, created_by, updated_at, updated_by, version,
                annotator_id, sense_id, timestamp, token_id, workspace_id, document_id)
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::uuid, $9, $10::uuid, $11::uuid, $12::uuid)
             ON CONFLICT (token_id, annotator_id) DO UPDATE SET
               sense_id = EXCLUDED.sense_id,
               timestamp = EXCLUDED.timestamp,
               updated_at = EXCLUDED.updated_at,
               updated_by = EXCLUDED.updated_by,
               version = COALESCE(wsd_annotation.version, 0) + 1
             WHERE EXCLUDED.updated_at >= wsd_annotation.updated_at
             RETURNING id`,
            [
              annotationId,
              createdAt,
              str(annotation, "created_by", actorId),
              updatedAt,
              actorId,
              intValue(annotation, "version", 0),
              annotatorId,
              senseId,
              timestamp,
              tokenId,
              workspaceId,
              token.rows[0].document_id,
            ],
          );
          return { updated: (inserted.rowCount ?? 0) > 0 };
        });

        if ("conflict" in result) {
          conflicts++;
          details.annotations.skipped++;
          skipped++;
          await recordConflict(client, runId, workspaceId, "wsd_annotation", annotationId, annotation, null, `skipped: ${result.conflict}`);
        } else if (result.updated) {
          applied++;
          details.annotations.applied++;
        } else {
          skipped++;
          details.annotations.skipped++;
          await recordConflict(client, runId, workspaceId, "wsd_annotation", annotationId, annotation, null, "skipped: older than server row");
        }
      } catch (error) {
        conflicts++;
        details.annotations.skipped++;
        skipped++;
        await recordConflict(client, runId, workspaceId, "wsd_annotation", annotationId, annotation, null, `error: ${(error as Error).message}`);
      }
    }

    // --- Rejections ----------------------------------------------------------
    for (const rejection of payload.rejections) {
      const rejectionId = isUuid(str(rejection, "id")) ? str(rejection, "id") : randomUUID();
      const tokenId = str(rejection, "token_id");
      const senseId = str(rejection, "sense_id");
      const annotatorId = str(rejection, "annotator_id");

      if (!isUuid(tokenId) || !isUuid(senseId) || annotatorId === "") {
        conflicts++;
        details.rejections.skipped++;
        skipped++;
        await recordConflict(client, runId, workspaceId, "wsd_sense_rejection", rejectionId, rejection, null, "skipped: invalid ids");
        continue;
      }
      if (annotatorId !== actorId) {
        conflicts++;
        details.rejections.skipped++;
        skipped++;
        await recordConflict(client, runId, workspaceId, "wsd_sense_rejection", rejectionId, rejection, null, "skipped: annotator is not the sync actor");
        continue;
      }

      try {
        const result = await savepoint(client, async () => {
          const token = await client.query<{ document_id: string }>(
            `SELECT t.document_id
               FROM tokens t
               JOIN documents d ON d.id = t.document_id
              WHERE t.id = $1::uuid AND d.workspace_id = $2::uuid`,
            [tokenId, workspaceId],
          );
          if (token.rows.length === 0) return { conflict: "token not found in workspace" as const };

          const sense = await client.query(
            "SELECT 1 FROM wsd_sense WHERE id = $1::uuid AND workspace_id = $2::uuid",
            [senseId, workspaceId],
          );
          if (sense.rows.length === 0) return { conflict: "sense not found in workspace" as const };

          const inserted = await client.query(
            `INSERT INTO wsd_sense_rejection
               (id, workspace_id, document_id, token_id, sense_id, annotator_id, created_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7)
             ON CONFLICT (token_id, sense_id, annotator_id) DO NOTHING
             RETURNING id`,
            [
              rejectionId,
              workspaceId,
              token.rows[0].document_id,
              tokenId,
              senseId,
              annotatorId,
              dateValue(rejection, "created_at", new Date()),
            ],
          );
          return { updated: (inserted.rowCount ?? 0) > 0 };
        });

        if ("conflict" in result) {
          conflicts++;
          details.rejections.skipped++;
          skipped++;
          await recordConflict(client, runId, workspaceId, "wsd_sense_rejection", rejectionId, rejection, null, `skipped: ${result.conflict}`);
        } else if (result.updated) {
          applied++;
          details.rejections.applied++;
        } else {
          skipped++;
          details.rejections.skipped++;
        }
      } catch (error) {
        conflicts++;
        details.rejections.skipped++;
        skipped++;
        await recordConflict(client, runId, workspaceId, "wsd_sense_rejection", rejectionId, rejection, null, `error: ${(error as Error).message}`);
      }
    }

    await client.query("COMMIT");

    await pool.query(
      `UPDATE sync_runs
          SET status = 'success', finished_at = now(),
              applied = $2, skipped = $3, conflicts = $4, details = $5
        WHERE id = $1`,
      [runId, applied, skipped, conflicts, JSON.stringify({ ...details, peer })],
    );

    return { runId, applied, skipped, conflicts, details };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failures
    }
    await pool.query(
      `UPDATE sync_runs
          SET status = 'failed', finished_at = now(), error = $2
        WHERE id = $1`,
      [runId, (error as Error).message],
    );
    throw error;
  } finally {
    client.release();
  }
}
