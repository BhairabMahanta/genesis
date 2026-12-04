import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, getSchemaVersion } from "./db.js";
import { SyncHttpError } from "./errors.js";
import { isUuid } from "./snapshot.js";
import type { SyncApplyResult, SyncChange, SyncRecord } from "./types.js";

type ChangeResult =
  | { result: "applied" }
  | { result: "skipped"; reason: string }
  | { result: "conflict"; reason: string };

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

function intValue(row: SyncRecord, key: string, fallback = 0): number {
  const value = Number(row[key]);
  return Number.isFinite(value) ? value : fallback;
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

async function applySense(
  client: PoolClient,
  change: SyncChange,
  workspaceId: string,
): Promise<ChangeResult> {
  const row = change.payload ?? {};
  const id = str(row, "id", change.entity_id);
  const word = str(row, "word").trim();
  const label = str(row, "sense_label").trim();
  if (!isUuid(id) || word === "" || label === "") {
    return { result: "conflict", reason: "invalid sense payload" };
  }

  const duplicate = await client.query(
    `SELECT id FROM wsd_sense
      WHERE workspace_id = $1::uuid
        AND lower(word) = lower($2)
        AND lower(sense_label) = lower($3)
        AND id <> $4::uuid
      LIMIT 1`,
    [workspaceId, word, label, id],
  );
  if (duplicate.rows.length > 0) {
    return { result: "conflict", reason: "duplicate natural key" };
  }

  const now = new Date();
  const createdAt = dateValue(row, "created_at", now);
  const updatedAt = dateValue(row, "updated_at", createdAt);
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
     WHERE EXCLUDED.updated_at > wsd_sense.updated_at
     RETURNING id`,
    [
      id,
      createdAt,
      str(row, "created_by", "sync"),
      updatedAt,
      str(row, "updated_by", "sync"),
      intValue(row, "version", 0),
      optionalStr(row, "description"),
      optionalStr(row, "gloss"),
      optionalStr(row, "examples"),
      label,
      word,
      workspaceId,
    ],
  );
  return (inserted.rowCount ?? 0) > 0
    ? { result: "applied" }
    : { result: "skipped", reason: "not newer" };
}

async function applyAnnotation(
  client: PoolClient,
  change: SyncChange,
  workspaceId: string,
): Promise<ChangeResult> {
  const row = change.payload ?? {};
  const tokenId = str(row, "token_id");
  const senseId = str(row, "sense_id");
  const annotatorId = str(row, "annotator_id");
  const annotationId = isUuid(str(row, "id")) ? str(row, "id") : change.entity_id;
  if (!isUuid(tokenId) || !isUuid(senseId) || annotatorId === "" || !isUuid(annotationId)) {
    return { result: "conflict", reason: "invalid annotation payload" };
  }

  const token = await client.query<{ document_id: string }>(
    `SELECT t.document_id
       FROM tokens t
       JOIN documents d ON d.id = t.document_id
      WHERE t.id = $1::uuid AND d.workspace_id = $2::uuid`,
    [tokenId, workspaceId],
  );
  if (token.rows.length === 0) {
    return { result: "conflict", reason: "token not found in workspace" };
  }
  const sense = await client.query(
    "SELECT 1 FROM wsd_sense WHERE id = $1::uuid AND workspace_id = $2::uuid",
    [senseId, workspaceId],
  );
  if (sense.rows.length === 0) {
    return { result: "conflict", reason: "sense not found in workspace" };
  }

  const now = new Date();
  const timestamp = dateValue(row, "timestamp", now);
  const createdAt = dateValue(row, "created_at", timestamp);
  const updatedAt = dateValue(row, "updated_at", timestamp);

  const existing = await client.query<{ sense_id: string; updated_at: Date }>(
    "SELECT sense_id, updated_at FROM wsd_annotation WHERE token_id = $1::uuid AND annotator_id = $2 LIMIT 1",
    [tokenId, annotatorId],
  );
  if (existing.rows.length > 0) {
    const current = existing.rows[0];
    const currentTime = new Date(current.updated_at).getTime();
    if (currentTime > updatedAt.getTime()) {
      return { result: "skipped", reason: "older than server row" };
    }
    if (currentTime === updatedAt.getTime()) {
      return current.sense_id === senseId
        ? { result: "skipped", reason: "unchanged" }
        : { result: "conflict", reason: "same timestamp, different sense" };
    }
  }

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
     WHERE EXCLUDED.updated_at > wsd_annotation.updated_at
     RETURNING id`,
    [
      annotationId,
      createdAt,
      str(row, "created_by", "sync"),
      updatedAt,
      str(row, "updated_by", "sync"),
      intValue(row, "version", 0),
      annotatorId,
      senseId,
      timestamp,
      tokenId,
      workspaceId,
      token.rows[0].document_id,
    ],
  );
  return (inserted.rowCount ?? 0) > 0
    ? { result: "applied" }
    : { result: "skipped", reason: "not newer" };
}

async function applyRejection(
  client: PoolClient,
  change: SyncChange,
  workspaceId: string,
): Promise<ChangeResult> {
  const row = change.payload ?? {};
  const tokenId = str(row, "token_id");
  const senseId = str(row, "sense_id");
  const annotatorId = str(row, "annotator_id");
  const rejectionId = isUuid(str(row, "id")) ? str(row, "id") : randomUUID();
  if (!isUuid(tokenId) || !isUuid(senseId) || annotatorId === "") {
    return { result: "conflict", reason: "invalid rejection payload" };
  }

  const token = await client.query<{ document_id: string }>(
    `SELECT t.document_id
       FROM tokens t
       JOIN documents d ON d.id = t.document_id
      WHERE t.id = $1::uuid AND d.workspace_id = $2::uuid`,
    [tokenId, workspaceId],
  );
  if (token.rows.length === 0) {
    return { result: "conflict", reason: "token not found in workspace" };
  }
  const sense = await client.query(
    "SELECT 1 FROM wsd_sense WHERE id = $1::uuid AND workspace_id = $2::uuid",
    [senseId, workspaceId],
  );
  if (sense.rows.length === 0) {
    return { result: "conflict", reason: "sense not found in workspace" };
  }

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
      dateValue(row, "created_at", new Date()),
    ],
  );
  return (inserted.rowCount ?? 0) > 0
    ? { result: "applied" }
    : { result: "skipped", reason: "unchanged" };
}

async function deleteChange(
  client: PoolClient,
  change: SyncChange,
  workspaceId: string,
): Promise<ChangeResult> {
  const row = change.payload ?? {};
  if (change.entity === "wsd_sense") {
    const result = await client.query(
      "DELETE FROM wsd_sense WHERE id = $1::uuid AND workspace_id = $2::uuid",
      [change.entity_id, workspaceId],
    );
    return (result.rowCount ?? 0) > 0
      ? { result: "applied" }
      : { result: "skipped", reason: "already absent" };
  }
  if (change.entity === "wsd_annotation") {
    const tokenId = str(row, "token_id");
    const annotatorId = str(row, "annotator_id");
    const result = isUuid(tokenId) && annotatorId !== ""
      ? await client.query(
          "DELETE FROM wsd_annotation WHERE token_id = $1::uuid AND annotator_id = $2 AND workspace_id = $3::uuid",
          [tokenId, annotatorId, workspaceId],
        )
      : await client.query(
          "DELETE FROM wsd_annotation WHERE id = $1::uuid AND workspace_id = $2::uuid",
          [change.entity_id, workspaceId],
        );
    return (result.rowCount ?? 0) > 0
      ? { result: "applied" }
      : { result: "skipped", reason: "already absent" };
  }
  if (change.entity === "wsd_sense_rejection") {
    const tokenId = str(row, "token_id");
    const senseId = str(row, "sense_id");
    const annotatorId = str(row, "annotator_id");
    const result = isUuid(tokenId) && isUuid(senseId) && annotatorId !== ""
      ? await client.query(
          "DELETE FROM wsd_sense_rejection WHERE token_id = $1::uuid AND sense_id = $2::uuid AND annotator_id = $3 AND workspace_id = $4::uuid",
          [tokenId, senseId, annotatorId, workspaceId],
        )
      : await client.query(
          "DELETE FROM wsd_sense_rejection WHERE id = $1::uuid AND workspace_id = $2::uuid",
          [change.entity_id, workspaceId],
        );
    return (result.rowCount ?? 0) > 0
      ? { result: "applied" }
      : { result: "skipped", reason: "already absent" };
  }
  return { result: "conflict", reason: "deletes are not supported for this entity" };
}

function entityKey(entity: string): "senses" | "annotations" | "rejections" | null {
  if (entity === "wsd_sense") return "senses";
  if (entity === "wsd_annotation") return "annotations";
  if (entity === "wsd_sense_rejection") return "rejections";
  return null;
}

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

  const details = {
    senses: { applied: 0, skipped: 0 },
    annotations: { applied: 0, skipped: 0 },
    rejections: { applied: 0, skipped: 0 },
  };
  let applied = 0;
  let skipped = 0;
  let conflicts = 0;
  const conflictDetails: Array<{
    entity: string;
    entityId: string;
    resolution: string;
  }> = [];

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.sync_origin', $1, true)", [
      `remote:${peer}`,
    ]);

    for (const change of changes) {
      const key = entityKey(change.entity);
      if (!key) {
        conflicts++;
        conflictDetails.push({
          entity: change.entity,
          entityId: change.entity_id,
          resolution: "skipped: unsupported entity",
        });
        continue;
      }
      if (change.workspace_id !== workspaceId) {
        conflicts++;
        conflictDetails.push({
          entity: change.entity,
          entityId: change.entity_id,
          resolution: "skipped: workspace mismatch",
        });
        await recordConflict(
          client,
          runId,
          workspaceId,
          change.entity,
          change.entity_id,
          change.payload,
          null,
          "skipped: workspace mismatch",
        );
        details[key].skipped++;
        skipped++;
        continue;
      }

      try {
        const result = await savepoint(client, async () => {
          if (change.op === "DELETE") {
            return deleteChange(client, change, workspaceId);
          }
          if (change.entity === "wsd_sense") {
            return applySense(client, change, workspaceId);
          }
          if (change.entity === "wsd_annotation") {
            return applyAnnotation(client, change, workspaceId);
          }
          return applyRejection(client, change, workspaceId);
        });

        if (result.result === "applied") {
          applied++;
          details[key].applied++;
        } else if (
          result.result === "skipped" &&
          (result.reason === "unchanged" || result.reason === "already absent")
        ) {
          skipped++;
          details[key].skipped++;
        } else {
          skipped++;
          conflicts++;
          details[key].skipped++;
          conflictDetails.push({
            entity: change.entity,
            entityId: change.entity_id,
            resolution: `skipped: ${result.reason}`,
          });
          await recordConflict(
            client,
            runId,
            workspaceId,
            change.entity,
            change.entity_id,
            change.payload,
            null,
            `skipped: ${result.reason}`,
          );
        }
      } catch (error) {
        skipped++;
        conflicts++;
        details[key].skipped++;
        conflictDetails.push({
          entity: change.entity,
          entityId: change.entity_id,
          resolution: `error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
        await recordConflict(
          client,
          runId,
          workspaceId,
          change.entity,
          change.entity_id,
          change.payload,
          null,
          `error: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    await client.query("COMMIT");

    await pool.query(
      `UPDATE sync_runs
          SET status = 'success', finished_at = now(),
              applied = $2, skipped = $3, conflicts = $4, details = $5
        WHERE id = $1`,
      [
        runId,
        applied,
        skipped,
        conflicts,
        JSON.stringify({ ...details, peer }),
      ],
    );

    return {
      runId,
      applied,
      skipped,
      conflicts,
      details,
      conflictDetails,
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
