import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { BadRequestException } from "../common/errors.js";
import { config } from "../config.js";
import { localSchemaVersion, syncPool } from "../store/sync-db.js";
import {
  getCursor,
  listLocalChanges,
  listLocalConflicts,
  localOutboxMax,
  localPendingCount,
  upsertCursor,
} from "../store/sync-db.js";
import { onWsdAnnotationChanged } from "./document.service.js";
import { applySyncChanges } from "@genesis/sync-core";
import { requireAdmin, requireMember } from "./workspace.service.js";
import type {
  SyncChange,
  SyncChangesPage,
  SyncConflict,
  SyncHealth,
  SyncPullResult,
  SyncPushResult,
  SyncRecord,
  SyncRunSummary,
  SyncSnapshot,
  SyncStatus,
} from "./sync.types.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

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

function remoteBase(): string {
  const url = config.syncRemoteUrl.trim();
  if (!url) {
    throw new BadRequestException(
      "SYNC_REMOTE_URL is not configured. Set it in .env.local to the server sync API URL.",
    );
  }
  return url.replace(/\/+$/, "");
}

function remoteToken(): string {
  const token = config.syncRemoteToken.trim();
  if (!token) {
    throw new BadRequestException(
      "SYNC_REMOTE_TOKEN is not configured. Set it to the server's SYNC_TOKEN.",
    );
  }
  return token;
}

async function remoteFetch(
  path: string,
  init: RequestInit = {},
  peerId = config.syncPeerId || "local",
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${remoteToken()}`);
  headers.set("X-Sync-Peer", peerId);
  if (typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(`${remoteBase()}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    throw new Error(
      `Cannot reach the server sync API at ${remoteBase()}: ${(error as Error).message}`,
    );
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Server sync API returned ${response.status}: ${body.slice(0, 800) || response.statusText}`,
    );
  }
  return response;
}

async function startRun(
  workspaceId: string,
  direction: "push" | "pull",
  actorId: string,
  details: Record<string, unknown>,
): Promise<string> {
  const runId = randomUUID();
  await syncPool.query(
    `INSERT INTO sync_runs (id, workspace_id, direction, actor_id, status, details)
     VALUES ($1, $2, $3, $4, 'running', $5)`,
    [runId, workspaceId, direction, actorId, JSON.stringify(details)],
  );
  return runId;
}

async function finishRun(
  runId: string,
  status: "success" | "failed",
  applied: number,
  skipped: number,
  conflicts: number,
  details: Record<string, unknown>,
  error: string | null = null,
): Promise<void> {
  await syncPool.query(
    `UPDATE sync_runs
        SET status = $2, finished_at = now(), applied = $3, skipped = $4,
            conflicts = $5, details = $6, error = $7
      WHERE id = $1`,
    [runId, status, applied, skipped, conflicts, JSON.stringify(details), error],
  );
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

interface ApplyCounts {
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, { applied: number; skipped: number }>;
}

async function applySnapshot(
  client: PoolClient,
  snapshot: SyncSnapshot,
  runId: string,
  workspaceId: string,
): Promise<ApplyCounts> {
  // Snapshot rows are remote data; do not echo them into the local outbox.
  await client.query("SELECT set_config('app.sync_suppress', 'on', true)");

  const details: ApplyCounts["details"] = {
    users: { applied: 0, skipped: 0 },
    workspace: { applied: 0, skipped: 0 },
    members: { applied: 0, skipped: 0 },
    storedFiles: { applied: 0, skipped: 0 },
    documents: { applied: 0, skipped: 0 },
    sentences: { applied: 0, skipped: 0 },
    tokens: { applied: 0, skipped: 0 },
    senses: { applied: 0, skipped: 0 },
    annotations: { applied: 0, skipped: 0 },
    rejections: { applied: 0, skipped: 0 },
  };
  let applied = 0;
  let skipped = 0;
  let conflicts = 0;

  const bump = (
    key: keyof ApplyCounts["details"],
    kind: "applied" | "skipped",
    conflict = false,
  ) => {
    details[key][kind]++;
    if (kind === "applied") applied++;
    else skipped++;
    if (conflict) conflicts++;
  };

  // --- Users ---------------------------------------------------------------
  for (const user of snapshot.users) {
    const id = str(user, "id");
    if (!isUuid(id)) {
      bump("users", "skipped", true);
      await recordConflict(client, runId, workspaceId, "users", id || "invalid", user, null, "skipped: invalid id");
      continue;
    }
    try {
      const result = await savepoint(client, async () => {
        const clash = await client.query(
          "SELECT id FROM users WHERE (email = $2 OR username = $3) AND id <> $1::uuid LIMIT 1",
          [id, str(user, "email"), str(user, "username")],
        );
        if (clash.rows.length > 0) return { conflict: "email/username already used by another local user" };
        await client.query(
          `INSERT INTO users
             (id, created_at, created_by, updated_at, updated_by, version,
              account_locked, auth_provider, email, email_verified, enabled,
              first_name, last_name, organization_name, password, username)
           VALUES ($1::uuid, now(), 'sync', now(), 'sync', 0,
                   false, 'LOCAL', $2, true, $3, $4, $5, $6, '!', $7)
           ON CONFLICT (id) DO UPDATE SET
             email = EXCLUDED.email,
             username = EXCLUDED.username,
             first_name = EXCLUDED.first_name,
             last_name = EXCLUDED.last_name,
             organization_name = EXCLUDED.organization_name,
             enabled = EXCLUDED.enabled,
             updated_at = now(),
             updated_by = 'sync'`,
          [
            id,
            str(user, "email"),
            Boolean(user["enabled"] ?? true),
            str(user, "first_name"),
            str(user, "last_name"),
            optionalStr(user, "organization_name"),
            str(user, "username"),
          ],
        );
        return { ok: true };
      });
      if ("conflict" in result) {
        bump("users", "skipped", true);
        await recordConflict(client, runId, workspaceId, "users", id, null, user, `skipped: ${result.conflict}`);
      } else {
        bump("users", "applied");
      }
    } catch (error) {
      bump("users", "skipped", true);
      await recordConflict(client, runId, workspaceId, "users", id, null, user, `error: ${(error as Error).message}`);
    }
  }

  // --- Workspace -----------------------------------------------------------
  const workspace = snapshot.workspace;
  const workspaceIdFromSnapshot = str(workspace, "id");
  if (workspaceIdFromSnapshot !== workspaceId) {
    throw new Error("Snapshot workspaceId does not match the requested workspace");
  }
  const ownerId = str(workspace, "owner_id");
  if (!isUuid(ownerId)) {
    throw new Error("Snapshot workspace has no valid owner_id");
  }
  await client.query(
    `INSERT INTO workspaces
       (id, created_at, created_by, updated_at, updated_by, version,
        annotation_type, description, name, status, owner_id)
     VALUES ($1::uuid, now(), 'sync', now(), 'sync', 0, $2, $3, $4, $5, $6::uuid)
     ON CONFLICT (id) DO UPDATE SET
       annotation_type = EXCLUDED.annotation_type,
       description = EXCLUDED.description,
       name = EXCLUDED.name,
       status = EXCLUDED.status,
       updated_at = now(),
       updated_by = 'sync'`,
    [
      workspaceId,
      str(workspace, "annotation_type", "WSD"),
      optionalStr(workspace, "description"),
      str(workspace, "name", "Synced workspace"),
      str(workspace, "status", "ACTIVE"),
      ownerId,
    ],
  );
  bump("workspace", "applied");

  // --- Members -------------------------------------------------------------
  for (const member of snapshot.members) {
    const userId = str(member, "user_id");
    if (!isUuid(userId)) {
      bump("members", "skipped", true);
      continue;
    }
    await client.query(
      `INSERT INTO workspace_members
         (id, created_at, created_by, updated_at, updated_by, version, role, user_id, workspace_id)
       VALUES ($1::uuid, now(), 'sync', now(), 'sync', 0, $2, $3::uuid, $4::uuid)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET
         role = EXCLUDED.role, updated_at = now(), updated_by = 'sync'`,
      [
        isUuid(str(member, "id")) ? str(member, "id") : randomUUID(),
        str(member, "role", "ANNOTATOR"),
        userId,
        workspaceId,
      ],
    );
    bump("members", "applied");
  }

  // --- Stored files (metadata only; raw bytes stay on the server) ----------
  for (const file of snapshot.storedFiles) {
    const id = str(file, "id");
    if (!isUuid(id)) {
      bump("storedFiles", "skipped", true);
      continue;
    }
    try {
      await savepoint(client, async () => {
        await client.query(
          `INSERT INTO stored_files
             (id, created_at, created_by, updated_at, updated_by, version,
              content_type, file_size, folder, format, original_filename,
              public_id, resource_type, url)
           VALUES ($1::uuid, now(), 'sync', now(), 'sync', 0, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO UPDATE SET
             content_type = EXCLUDED.content_type,
             file_size = EXCLUDED.file_size,
             folder = EXCLUDED.folder,
             format = EXCLUDED.format,
             original_filename = EXCLUDED.original_filename,
             public_id = EXCLUDED.public_id,
             resource_type = EXCLUDED.resource_type,
             url = EXCLUDED.url,
             updated_at = now(),
             updated_by = 'sync'`,
          [
            id,
            optionalStr(file, "content_type"),
            file["file_size"] == null ? null : String(file["file_size"]),
            optionalStr(file, "folder"),
            optionalStr(file, "format"),
            str(file, "original_filename", "document"),
            str(file, "public_id"),
            optionalStr(file, "resource_type"),
            str(file, "url"),
          ],
        );
      });
      bump("storedFiles", "applied");
    } catch (error) {
      bump("storedFiles", "skipped", true);
      await recordConflict(client, runId, workspaceId, "stored_files", id, null, file, `error: ${(error as Error).message}`);
    }
  }

  // --- Documents -----------------------------------------------------------
  for (const doc of snapshot.documents) {
    const id = str(doc, "id");
    if (!isUuid(id)) {
      bump("documents", "skipped", true);
      continue;
    }
    try {
      await savepoint(client, async () => {
        await client.query(
          `INSERT INTO documents
             (id, created_at, created_by, updated_at, updated_by, version,
              file_size, name, order_index, processing_error, processing_status,
              progress, status, token_end_index, token_start_index, stored_file_id, workspace_id)
           VALUES ($1::uuid, now(), 'sync', now(), 'sync', 0, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid, $12::uuid)
           ON CONFLICT (id) DO UPDATE SET
             file_size = EXCLUDED.file_size,
             name = EXCLUDED.name,
             order_index = EXCLUDED.order_index,
             processing_error = EXCLUDED.processing_error,
             processing_status = EXCLUDED.processing_status,
             progress = EXCLUDED.progress,
             status = EXCLUDED.status,
             token_end_index = EXCLUDED.token_end_index,
             token_start_index = EXCLUDED.token_start_index,
             stored_file_id = EXCLUDED.stored_file_id,
             updated_at = now(),
             updated_by = 'sync'`,
          [
            id,
            doc["file_size"] == null ? null : String(doc["file_size"]),
            str(doc, "name", "document"),
            intValue(doc, "order_index", 0),
            optionalStr(doc, "processing_error"),
            optionalStr(doc, "processing_status"),
            doc["progress"] == null ? null : Number(doc["progress"]),
            str(doc, "status", "UPLOADED"),
            doc["token_end_index"] == null ? null : intValue(doc, "token_end_index"),
            doc["token_start_index"] == null ? null : intValue(doc, "token_start_index"),
            optionalStr(doc, "stored_file_id"),
            workspaceId,
          ],
        );
      });
      bump("documents", "applied");
    } catch (error) {
      bump("documents", "skipped", true);
      await recordConflict(client, runId, workspaceId, "documents", id, null, doc, `error: ${(error as Error).message}`);
    }
  }

  // --- Sentences -----------------------------------------------------------
  for (const sentence of snapshot.sentences) {
    const id = str(sentence, "id");
    if (!isUuid(id)) {
      bump("sentences", "skipped", true);
      continue;
    }
    try {
      await client.query(
        `INSERT INTO sentences
           (id, created_at, created_by, updated_at, updated_by, version,
            document_id, end_offset, sentence_index, start_offset, text, token_count)
         VALUES ($1::uuid, now(), 'sync', now(), 'sync', 0, $2::uuid, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          str(sentence, "document_id"),
          intValue(sentence, "end_offset"),
          intValue(sentence, "sentence_index"),
          intValue(sentence, "start_offset"),
          optionalStr(sentence, "text"),
          sentence["token_count"] == null ? null : intValue(sentence, "token_count"),
        ],
      );
      bump("sentences", "applied");
    } catch {
      bump("sentences", "skipped");
    }
  }

  // --- Tokens --------------------------------------------------------------
  for (const token of snapshot.tokens) {
    const id = str(token, "id");
    if (!isUuid(id)) {
      bump("tokens", "skipped", true);
      continue;
    }
    try {
      await client.query(
        `INSERT INTO tokens
           (id, created_at, created_by, updated_at, updated_by, version,
            document_id, end_offset, form, global_index, lemma, ner_tag, pos,
            sentence_index, start_offset, token_index)
         VALUES ($1::uuid, now(), 'sync', now(), 'sync', 0, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          str(token, "document_id"),
          intValue(token, "end_offset"),
          str(token, "form"),
          intValue(token, "global_index"),
          optionalStr(token, "lemma"),
          optionalStr(token, "ner_tag"),
          optionalStr(token, "pos"),
          intValue(token, "sentence_index"),
          intValue(token, "start_offset"),
          intValue(token, "token_index"),
        ],
      );
      bump("tokens", "applied");
    } catch {
      bump("tokens", "skipped");
    }
  }

  // --- Senses --------------------------------------------------------------
  for (const sense of snapshot.senses) {
    const id = str(sense, "id");
    if (!isUuid(id)) {
      bump("senses", "skipped", true);
      continue;
    }
    try {
      const result = await savepoint(client, async () => {
        const clash = await client.query(
          `SELECT id FROM wsd_sense
            WHERE workspace_id = $1::uuid
              AND lower(word) = lower($2)
              AND lower(sense_label) = lower($3)
              AND id <> $4::uuid
            LIMIT 1`,
          [workspaceId, str(sense, "word"), str(sense, "sense_label"), id],
        );
        if (clash.rows.length > 0) return { conflict: "duplicate natural key" };
        const now = new Date();
        const createdAt = dateValue(sense, "created_at", now);
        const updatedAt = dateValue(sense, "updated_at", createdAt);
        await client.query(
          `INSERT INTO wsd_sense
             (id, created_at, created_by, updated_at, updated_by, version,
              description, gloss, examples, sense_label, word, workspace_id)
           VALUES ($1::uuid, $2, 'sync', $3, 'sync', $4, $5, $6, $7, $8, $9, $10::uuid)
           ON CONFLICT (id) DO UPDATE SET
             description = EXCLUDED.description,
             gloss = EXCLUDED.gloss,
             examples = EXCLUDED.examples,
             sense_label = EXCLUDED.sense_label,
             word = EXCLUDED.word,
             updated_at = EXCLUDED.updated_at,
             updated_by = 'sync',
             version = COALESCE(wsd_sense.version, 0) + 1
           WHERE EXCLUDED.updated_at >= wsd_sense.updated_at`,
          [
            id,
            createdAt,
            updatedAt,
            intValue(sense, "version", 0),
            optionalStr(sense, "description"),
            optionalStr(sense, "gloss"),
            optionalStr(sense, "examples"),
            str(sense, "sense_label"),
            str(sense, "word"),
            workspaceId,
          ],
        );
        return { ok: true };
      });
      if ("conflict" in result) {
        bump("senses", "skipped", true);
        await recordConflict(client, runId, workspaceId, "wsd_sense", id, null, sense, `skipped: ${result.conflict}`);
      } else {
        bump("senses", "applied");
      }
    } catch (error) {
      bump("senses", "skipped", true);
      await recordConflict(client, runId, workspaceId, "wsd_sense", id, null, sense, `error: ${(error as Error).message}`);
    }
  }

  // --- Annotations ---------------------------------------------------------
  for (const annotation of snapshot.annotations) {
    const id = isUuid(str(annotation, "id")) ? str(annotation, "id") : randomUUID();
    const tokenId = str(annotation, "token_id");
    const senseId = str(annotation, "sense_id");
    if (!isUuid(tokenId) || !isUuid(senseId)) {
      bump("annotations", "skipped", true);
      continue;
    }
    try {
      const result = await savepoint(client, async () => {
        const now = new Date();
        const timestamp = dateValue(annotation, "timestamp", now);
        const createdAt = dateValue(annotation, "created_at", timestamp);
        const updatedAt = dateValue(annotation, "updated_at", timestamp);
        const annotatorId = str(annotation, "annotator_id");

        const existing = await client.query<{ sense_id: string; updated_at: Date }>(
          "SELECT sense_id, updated_at FROM wsd_annotation WHERE token_id = $1::uuid AND annotator_id = $2 LIMIT 1",
          [tokenId, annotatorId],
        );
        if (existing.rows.length > 0) {
          const row = existing.rows[0];
          const existingTime = new Date(row.updated_at).getTime();
          if (existingTime > updatedAt.getTime()) {
            return { kind: "skipped" as const };
          }
          if (existingTime === updatedAt.getTime()) {
            return row.sense_id === senseId
              ? { kind: "skipped" as const }
              : {
                  kind: "conflict" as const,
                  reason: "local row has a different sense at the same timestamp",
                };
          }
        }

        const inserted = await client.query(
          `INSERT INTO wsd_annotation
             (id, created_at, created_by, updated_at, updated_by, version,
              annotator_id, sense_id, timestamp, token_id, workspace_id, document_id)
           VALUES ($1::uuid, $2, 'sync', $3, 'sync', $4, $5, $6::uuid, $7, $8::uuid, $9::uuid, $10::uuid)
           ON CONFLICT (token_id, annotator_id) DO UPDATE SET
             sense_id = EXCLUDED.sense_id,
             timestamp = EXCLUDED.timestamp,
             updated_at = EXCLUDED.updated_at,
             updated_by = 'sync',
             version = COALESCE(wsd_annotation.version, 0) + 1
           WHERE EXCLUDED.updated_at > wsd_annotation.updated_at
           RETURNING id`,
          [
            id,
            createdAt,
            updatedAt,
            intValue(annotation, "version", 0),
            annotatorId,
            senseId,
            timestamp,
            tokenId,
            workspaceId,
            str(annotation, "document_id"),
          ],
        );
        return (inserted.rowCount ?? 0) > 0
          ? { kind: "applied" as const }
          : { kind: "conflict" as const, reason: "local row is newer" };
      });

      if (result.kind === "applied") {
        bump("annotations", "applied");
      } else if (result.kind === "skipped") {
        bump("annotations", "skipped");
      } else {
        bump("annotations", "skipped", true);
        await recordConflict(
          client,
          runId,
          workspaceId,
          "wsd_annotation",
          id,
          null,
          annotation,
          `skipped: ${result.reason}`,
        );
      }
    } catch (error) {
      console.error("[sync] annotation apply failed:", error);
      bump("annotations", "skipped", true);
      await recordConflict(client, runId, workspaceId, "wsd_annotation", id, null, annotation, `error: ${(error as Error).message}`);
    }
  }

  // --- Rejections ----------------------------------------------------------
  for (const rejection of snapshot.rejections) {
    const id = isUuid(str(rejection, "id")) ? str(rejection, "id") : randomUUID();
    const tokenId = str(rejection, "token_id");
    const senseId = str(rejection, "sense_id");
    if (!isUuid(tokenId) || !isUuid(senseId)) {
      bump("rejections", "skipped", true);
      continue;
    }
    try {
      await client.query(
        `INSERT INTO wsd_sense_rejection
           (id, workspace_id, document_id, token_id, sense_id, annotator_id, created_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7)
         ON CONFLICT (token_id, sense_id, annotator_id) DO NOTHING`,
        [
          id,
          workspaceId,
          str(rejection, "document_id"),
          tokenId,
          senseId,
          str(rejection, "annotator_id"),
          dateValue(rejection, "created_at", new Date()),
        ],
      );
      bump("rejections", "applied");
    } catch {
      bump("rejections", "skipped");
    }
  }

  return { applied, skipped, conflicts, details };
}

async function recomputeProgress(workspaceId: string): Promise<void> {
  const result = await syncPool.query<{ document_id: string }>(
    "SELECT DISTINCT document_id FROM wsd_annotation WHERE workspace_id = $1::uuid",
    [workspaceId],
  );
  for (const row of result.rows) {
    try {
      await onWsdAnnotationChanged(row.document_id);
    } catch (error) {
      console.warn(`[sync] progress recompute failed for ${row.document_id}:`, error);
    }
  }
}

async function buildLocalSnapshot(workspaceId: string): Promise<SyncSnapshot> {
  const workspace = await syncPool.query(
    "SELECT * FROM workspaces WHERE id = $1::uuid",
    [workspaceId],
  );
  if (workspace.rows.length === 0) {
    throw new BadRequestException("Workspace not found");
  }

  const [
    schemaVersion,
    users,
    members,
    storedFiles,
    documents,
    sentences,
    tokens,
    senses,
    annotations,
    rejections,
  ] = await Promise.all([
    localSchemaVersion(),
    syncPool.query(
      `SELECT u.id, u.username, u.email, u.first_name, u.last_name, u.enabled,
              u.organization_name, u.created_at, u.updated_at
         FROM users u
        WHERE u.id = (SELECT owner_id FROM workspaces WHERE id = $1::uuid)
           OR EXISTS (
                SELECT 1 FROM workspace_members m
                 WHERE m.workspace_id = $1::uuid AND m.user_id = u.id
              )
           OR EXISTS (
                SELECT 1 FROM wsd_annotation a
                 WHERE a.workspace_id = $1::uuid AND a.annotator_id = u.id::text
              )
           OR EXISTS (
                SELECT 1 FROM wsd_sense_rejection r
                 WHERE r.workspace_id = $1::uuid AND r.annotator_id = u.id::text
              )
        ORDER BY u.created_at ASC`,
      [workspaceId],
    ),
    syncPool.query("SELECT * FROM workspace_members WHERE workspace_id = $1::uuid", [workspaceId]),
    syncPool.query(
      `SELECT sf.*
         FROM stored_files sf
         JOIN documents d ON d.stored_file_id = sf.id
        WHERE d.workspace_id = $1::uuid`,
      [workspaceId],
    ),
    syncPool.query(
      "SELECT * FROM documents WHERE workspace_id = $1::uuid ORDER BY order_index ASC",
      [workspaceId],
    ),
    syncPool.query(
      `SELECT s.*
         FROM sentences s
         JOIN documents d ON d.id = s.document_id
        WHERE d.workspace_id = $1::uuid`,
      [workspaceId],
    ),
    syncPool.query(
      `SELECT t.*
         FROM tokens t
         JOIN documents d ON d.id = t.document_id
        WHERE d.workspace_id = $1::uuid`,
      [workspaceId],
    ),
    syncPool.query("SELECT * FROM wsd_sense WHERE workspace_id = $1::uuid", [workspaceId]),
    syncPool.query("SELECT * FROM wsd_annotation WHERE workspace_id = $1::uuid", [workspaceId]),
    syncPool.query("SELECT * FROM wsd_sense_rejection WHERE workspace_id = $1::uuid", [workspaceId]),
  ]);

  return {
    schemaVersion,
    workspaceId,
    generatedAt: new Date().toISOString(),
    workspace: workspace.rows[0] as SyncRecord,
    users: users.rows as SyncRecord[],
    members: members.rows as SyncRecord[],
    storedFiles: storedFiles.rows as SyncRecord[],
    documents: documents.rows as SyncRecord[],
    sentences: sentences.rows as SyncRecord[],
    tokens: tokens.rows as SyncRecord[],
    senses: senses.rows as SyncRecord[],
    annotations: annotations.rows as SyncRecord[],
    rejections: rejections.rows as SyncRecord[],
  };
}

async function remoteWorkspaceInfo(
  workspaceId: string,
): Promise<{ exists: boolean; latestSeq: number }> {
  const response = await remoteFetch("/api/sync/status");
  const body = (await response.json()) as {
    data?: { workspaces?: Array<{ id: string; latestSeq?: number }> };
  };
  const workspace = body.data?.workspaces?.find((item) => item.id === workspaceId);
  return {
    exists: Boolean(workspace),
    latestSeq: Number(workspace?.latestSeq ?? 0),
  };
}

export async function getSyncHealth(): Promise<SyncHealth> {
  let localDatabase = false;
  try {
    await syncPool.query("SELECT 1");
    localDatabase = true;
  } catch {
    localDatabase = false;
  }

  const remoteUrl = config.syncRemoteUrl.trim();
  let remoteProxy = false;
  let remoteSchemaVersion: number | null = null;
  let remoteError: string | null = null;

  if (!remoteUrl || !config.syncRemoteToken.trim()) {
    remoteError =
      "SYNC_REMOTE_URL / SYNC_REMOTE_TOKEN are not configured on the local API.";
  } else {
    try {
      const response = await remoteFetch("/api/sync/status");
      const body = (await response.json()) as {
        data?: { schemaVersion?: number };
      };
      remoteProxy = true;
      remoteSchemaVersion = body.data?.schemaVersion ?? null;
    } catch (error) {
      remoteError = (error as Error).message;
    }
  }

  return {
    localDatabase,
    remoteProxy,
    remoteUrl: remoteUrl || null,
    remoteSchemaVersion,
    remoteError,
  };
}

export async function getSyncStatus(
  workspaceId: string,
  userId: string,
): Promise<SyncStatus> {
  await requireMember(workspaceId, userId);
  const localVersion = await localSchemaVersion();
  const peerId = userId;
  const cursor = await getCursor(peerId, workspaceId);
  const pendingChanges = await localPendingCount(
    workspaceId,
    cursor?.lastSentSeq ?? 0,
  );

  let remoteReachable = false;
  let remoteSchemaVersion: number | null = null;
  let remoteError: string | null = null;
  let remoteLatestSeq: number | null = null;
  try {
    const response = await remoteFetch("/api/sync/status", {}, userId);
    const body = (await response.json()) as {
      data?: {
        schemaVersion?: number;
        workspaces?: Array<{
          id: string;
          latestSeq?: number;
          foreignLatestSeq?: number;
        }>;
      };
    };
    remoteSchemaVersion = body.data?.schemaVersion ?? null;
    const remoteWorkspace = body.data?.workspaces?.find(
      (workspace) => workspace.id === workspaceId,
    );
    remoteLatestSeq = remoteWorkspace
      ? Number(remoteWorkspace.foreignLatestSeq ?? remoteWorkspace.latestSeq ?? 0)
      : null;
    remoteReachable = true;
  } catch (error) {
    remoteError = (error as Error).message;
  }

  return {
    localSchemaVersion: localVersion,
    remoteReachable,
    remoteSchemaVersion,
    remoteError,
    lastRuns: await listLocalRuns(workspaceId, userId),
    pendingChanges,
    lastSentSeq: cursor?.lastSentSeq ?? 0,
    lastRemoteSeq: cursor?.lastRemoteSeq ?? 0,
    remoteLatestSeq,
    hasRemoteChanges:
      remoteLatestSeq != null && remoteLatestSeq > (cursor?.lastRemoteSeq ?? 0),
  };
}

export async function listLocalRuns(
  workspaceId: string,
  userId: string,
): Promise<SyncRunSummary[]> {
  await requireMember(workspaceId, userId);
  const result = await syncPool.query<{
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
  }>(
    `SELECT * FROM sync_runs WHERE workspace_id = $1::uuid ORDER BY started_at DESC LIMIT 50`,
    [workspaceId],
  );
  return result.rows.map((row) => ({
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
  }));
}

export async function pullWorkspace(
  workspaceId: string,
  userId: string,
): Promise<SyncPullResult> {
  await requireAdmin(workspaceId, userId);
  const peerId = userId;
  const remote = await remoteWorkspaceInfo(workspaceId);
  if (!remote.exists) {
    throw new BadRequestException(
      "This workspace is not on the server yet. Push it first.",
    );
  }

  const cursor = await getCursor(peerId, workspaceId);

  if (!cursor) {
    const response = await remoteFetch(
      `/api/sync/snapshot?workspaceId=${encodeURIComponent(workspaceId)}`,
      {},
      peerId,
    );
    const body = (await response.json()) as { data?: SyncSnapshot };
    const snapshot = body.data;
    if (!snapshot) throw new Error("Server returned an empty snapshot");

    const localVersion = await localSchemaVersion();
    if (snapshot.schemaVersion !== localVersion) {
      throw new BadRequestException(
        `Schema version mismatch: server=${snapshot.schemaVersion} local=${localVersion}. Apply migrations on both sides.`,
      );
    }

    const runId = await startRun(workspaceId, "pull", userId, { mode: "snapshot" });
    const client = await syncPool.connect();
    try {
      await client.query("BEGIN");
      const result = await applySnapshot(client, snapshot, runId, workspaceId);
      await client.query("COMMIT");
      await upsertCursor(peerId, workspaceId, 0, snapshot.latestSeq ?? 0);
      await finishRun(
        runId,
        "success",
        result.applied,
        result.skipped,
        result.conflicts,
        { ...result.details, mode: "snapshot" },
      );
      await recomputeProgress(workspaceId);
      return {
        runId,
        applied: result.applied,
        skipped: result.skipped,
        conflicts: result.conflicts,
        details: result.details,
      };
    } catch (error) {
      console.error("[sync] snapshot pull failed:", error);
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore
      }
      await finishRun(runId, "failed", 0, 0, 0, {}, (error as Error).message);
      throw error;
    } finally {
      client.release();
    }
  }

  const runId = await startRun(workspaceId, "pull", userId, {
    mode: "incremental",
    since: cursor.lastRemoteSeq,
  });
  let lastRemote = cursor.lastRemoteSeq;
  let applied = 0;
  let skipped = 0;
  let conflicts = 0;
  let pages = 0;
  const details: Record<string, { applied: number; skipped: number }> = {};

  const client = await syncPool.connect();
  try {
    await client.query("BEGIN");
    let hasMore = true;
    while (hasMore) {
      const response = await remoteFetch(
        `/api/sync/changes?workspaceId=${encodeURIComponent(workspaceId)}&since=${lastRemote}&limit=500`,
        {},
        peerId,
      );
      const body = (await response.json()) as { data?: SyncChangesPage };
      const page = body.data;
      if (!page) throw new Error("Server returned an empty changes page");

      if (page.changes.length > 0) {
        const result = await applySyncChanges(
          client,
          page.changes,
          runId,
          workspaceId,
          { incomingSide: "remote", suppressLocalOutbox: true },
        );
        applied += result.applied;
        skipped += result.skipped;
        conflicts += result.conflicts;
        for (const [key, counts] of Object.entries(result.details)) {
          const current = details[key] ?? { applied: 0, skipped: 0 };
          details[key] = {
            applied: current.applied + counts.applied,
            skipped: current.skipped + counts.skipped,
          };
        }
        pages += 1;
      }

      const next = Number(page.nextSeq);
      hasMore = Boolean(page.hasMore);
      if (hasMore && next <= lastRemote) break;
      lastRemote = next;
    }
    await client.query("COMMIT");
    await upsertCursor(peerId, workspaceId, cursor.lastSentSeq, lastRemote);
    await finishRun(runId, "success", applied, skipped, conflicts, {
      ...details,
      mode: "incremental",
      pages,
    });
    if (applied > 0) await recomputeProgress(workspaceId);
    return { runId, applied, skipped, conflicts, details };
  } catch (error) {
    console.error("[sync] incremental pull failed:", error);
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    await finishRun(runId, "failed", 0, 0, 0, {}, (error as Error).message);
    throw error;
  } finally {
    client.release();
  }
}

export async function pushWorkspace(
  workspaceId: string,
  userId: string,
): Promise<SyncPushResult> {
  await requireAdmin(workspaceId, userId);
  const peerId = userId;
  const remote = await remoteWorkspaceInfo(workspaceId);
  const cursor = await getCursor(peerId, workspaceId);

  if (!remote.exists || !cursor) {
    const sentBefore = await localOutboxMax(workspaceId);
    const snapshot = await buildLocalSnapshot(workspaceId);
    const runId = await startRun(workspaceId, "push", userId, { mode: "bootstrap" });

    try {
      const response = await remoteFetch(
        "/api/sync/bootstrap",
        { method: "POST", body: JSON.stringify(snapshot) },
        peerId,
      );
      const body = (await response.json()) as {
        data?: {
          applied?: number;
          skipped?: number;
          conflicts?: number;
          latestSeq?: number;
        };
      };
      const data = body.data ?? {};
      await upsertCursor(peerId, workspaceId, sentBefore, 0);
      const details = {
        mode: "bootstrap",
        bootstrapped: true,
        remoteLatestSeq: Number(data.latestSeq ?? 0),
      };
      await finishRun(
        runId,
        "success",
        Number(data.applied ?? 0),
        Number(data.skipped ?? 0),
        Number(data.conflicts ?? 0),
        details,
      );
      return {
        runId,
        applied: Number(data.applied ?? 0),
        skipped: Number(data.skipped ?? 0),
        conflicts: Number(data.conflicts ?? 0),
        details,
      };
    } catch (error) {
      await finishRun(runId, "failed", 0, 0, 0, {}, (error as Error).message);
      throw error;
    }
  }

  const changes = await listLocalChanges(workspaceId, cursor.lastSentSeq, 500);
  if (changes.length === 0) {
    const runId = await startRun(workspaceId, "push", userId, {
      mode: "incremental",
      sent: 0,
    });
    const details = { mode: "incremental", sent: 0 };
    await finishRun(runId, "success", 0, 0, 0, details);
    return { runId, applied: 0, skipped: 0, conflicts: 0, details };
  }

  const schemaVersion = await localSchemaVersion();
  const runId = await startRun(workspaceId, "push", userId, {
    mode: "incremental",
    sent: changes.length,
  });
  try {
    const response = await remoteFetch(
      "/api/sync/apply",
      {
        method: "POST",
        body: JSON.stringify({ schemaVersion, workspaceId, changes }),
      },
      peerId,
    );
    const body = (await response.json()) as {
      data?: {
        runId?: string;
        applied?: number;
        skipped?: number;
        conflicts?: number;
        details?: Record<string, unknown>;
        conflictDetails?: Array<{
          entity: string;
          entityId: string;
          resolution: string;
        }>;
      };
    };
    const data = body.data;
    if (!data) throw new Error("Server returned an empty apply result");

    const conflictDetails = data.conflictDetails ?? [];
    for (const conflict of conflictDetails) {
      try {
        await syncPool.query(
          `INSERT INTO sync_conflicts
             (id, run_id, workspace_id, entity, entity_id, local_payload, remote_payload, resolution)
           VALUES ($1, $2, $3, $4, $5, null, null, $6)`,
          [
            randomUUID(),
            runId,
            workspaceId,
            conflict.entity,
            conflict.entityId,
            conflict.resolution,
          ],
        );
      } catch (error) {
        console.warn("[sync] could not mirror server conflict locally:", error);
      }
    }

    const lastSeq = changes[changes.length - 1]?.seq ?? cursor.lastSentSeq;
    await upsertCursor(peerId, workspaceId, lastSeq, cursor.lastRemoteSeq);
    const details = {
      ...(data.details ?? {}),
      mode: "incremental",
      sent: changes.length,
      remoteRunId: data.runId,
    };
    await finishRun(
      runId,
      "success",
      Number(data.applied ?? 0),
      Number(data.skipped ?? 0),
      Number(data.conflicts ?? 0),
      details,
    );
    return {
      runId,
      remoteRunId: data.runId,
      applied: Number(data.applied ?? 0),
      skipped: Number(data.skipped ?? 0),
      conflicts: Number(data.conflicts ?? 0),
      details,
      conflictDetails,
    };
  } catch (error) {
    await finishRun(runId, "failed", 0, 0, 0, {}, (error as Error).message);
    throw error;
  }
}

export async function listSyncConflicts(
  workspaceId: string,
  userId: string,
): Promise<SyncConflict[]> {
  await requireMember(workspaceId, userId);
  return listLocalConflicts(workspaceId);
}
