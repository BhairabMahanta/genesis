import { randomUUID } from "node:crypto";
import { pool, getSchemaVersion } from "./db.js";
import { SyncHttpError } from "./errors.js";
import { isUuid } from "./snapshot.js";
import type { SyncRecord, SyncSnapshot } from "./types.js";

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

/**
 * First-time population of the server database from a local workspace snapshot.
 * Idempotent: re-running updates structure and upserts annotations.
 */
export async function bootstrapSnapshot(
  snapshot: SyncSnapshot,
  peer = "local",
): Promise<{ applied: number; skipped: number; conflicts: number; latestSeq: number }> {
  const schemaVersion = await getSchemaVersion();
  if (snapshot.schemaVersion !== schemaVersion) {
    throw new SyncHttpError(
      409,
      `Schema version mismatch: local=${snapshot.schemaVersion} server=${schemaVersion}. Apply migrations on both sides.`,
    );
  }
  if (!isUuid(snapshot.workspaceId) || str(snapshot.workspace, "id") !== snapshot.workspaceId) {
    throw new SyncHttpError(400, "Snapshot workspaceId is invalid");
  }

  const client = await pool.connect();
  let applied = 0;
  let skipped = 0;
  try {
    await client.query("BEGIN");
    // Capture bootstrap rows in the outbox under this peer's origin so the
    // originating client does not pull its own bootstrap back.
    await client.query("SELECT set_config('app.sync_origin', $1, true)", [
      `remote:${peer}`,
    ]);

    for (const user of snapshot.users) {
      const id = str(user, "id");
      if (!isUuid(id)) {
        skipped++;
        continue;
      }

      const email = str(user, "email");
      const username = str(user, "username");
      if (email !== "" || username !== "") {
        const clash = await client.query(
          `SELECT id, email, username FROM users
            WHERE (($1 <> '' AND email = $1) OR ($2 <> '' AND username = $2))
              AND id <> $3::uuid
            LIMIT 1`,
          [email, username, id],
        );
        if (clash.rows.length > 0) {
          throw new SyncHttpError(
            409,
            `A server user with email "${email}" or username "${username}" already exists ` +
              `with a different ID (${clash.rows[0].id}). Rename/remove the existing server user ` +
              `or use a matching local account before pushing.`,
          );
        }
      }

      await client.query(
        `INSERT INTO users
           (id, created_at, created_by, updated_at, updated_by, version,
            account_locked, auth_provider, email, email_verified, enabled,
            first_name, last_name, organization_name, password, username)
         VALUES ($1::uuid, now(), 'sync-bootstrap', now(), 'sync-bootstrap', 0,
                 false, 'LOCAL', $2, true, $3, $4, $5, $6, '!', $7)
         ON CONFLICT (id) DO UPDATE SET
           email = EXCLUDED.email,
           username = EXCLUDED.username,
           first_name = EXCLUDED.first_name,
           last_name = EXCLUDED.last_name,
           organization_name = EXCLUDED.organization_name,
           enabled = EXCLUDED.enabled,
           updated_at = now(),
           updated_by = 'sync-bootstrap'`,
        [
          id,
          str(user, "email", `${id}@local`),
          Boolean(user["enabled"] ?? true),
          str(user, "first_name"),
          str(user, "last_name"),
          optionalStr(user, "organization_name"),
          str(user, "username", id.slice(0, 8)),
        ],
      );
      applied++;
    }

    const workspace = snapshot.workspace;
    await client.query(
      `INSERT INTO workspaces
         (id, created_at, created_by, updated_at, updated_by, version,
          annotation_type, description, name, status, owner_id)
       VALUES ($1::uuid, now(), 'sync-bootstrap', now(), 'sync-bootstrap', 0,
               $2, $3, $4, $5, $6::uuid)
       ON CONFLICT (id) DO UPDATE SET
         annotation_type = EXCLUDED.annotation_type,
         description = EXCLUDED.description,
         name = EXCLUDED.name,
         status = EXCLUDED.status,
         updated_at = now(),
         updated_by = 'sync-bootstrap'`,
      [
        snapshot.workspaceId,
        str(workspace, "annotation_type", "WSD"),
        optionalStr(workspace, "description"),
        str(workspace, "name", "Synced workspace"),
        str(workspace, "status", "ACTIVE"),
        str(workspace, "owner_id"),
      ],
    );
    applied++;

    for (const member of snapshot.members) {
      const userId = str(member, "user_id");
      if (!isUuid(userId)) {
        skipped++;
        continue;
      }
      await client.query(
        `INSERT INTO workspace_members
           (id, created_at, created_by, updated_at, updated_by, version, role, user_id, workspace_id)
         VALUES ($1::uuid, now(), 'sync-bootstrap', now(), 'sync-bootstrap', 0, $2, $3::uuid, $4::uuid)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET
           role = EXCLUDED.role, updated_at = now(), updated_by = 'sync-bootstrap'`,
        [
          isUuid(str(member, "id")) ? str(member, "id") : randomUUID(),
          str(member, "role", "ANNOTATOR"),
          userId,
          snapshot.workspaceId,
        ],
      );
      applied++;
    }

    for (const file of snapshot.storedFiles) {
      const id = str(file, "id");
      if (!isUuid(id)) {
        skipped++;
        continue;
      }
      await client.query(
        `INSERT INTO stored_files
           (id, created_at, created_by, updated_at, updated_by, version,
            content_type, file_size, folder, format, original_filename,
            public_id, resource_type, url)
         VALUES ($1::uuid, now(), 'sync-bootstrap', now(), 'sync-bootstrap', 0,
                 $2, $3, $4, $5, $6, $7, $8, $9)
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
           updated_by = 'sync-bootstrap'`,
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
      applied++;
    }

    for (const doc of snapshot.documents) {
      const id = str(doc, "id");
      if (!isUuid(id)) {
        skipped++;
        continue;
      }
      await client.query(
        `INSERT INTO documents
           (id, created_at, created_by, updated_at, updated_by, version,
            file_size, name, order_index, processing_error, processing_status,
            progress, status, token_end_index, token_start_index, stored_file_id, workspace_id)
         VALUES ($1::uuid, now(), 'sync-bootstrap', now(), 'sync-bootstrap', 0,
                 $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid, $12::uuid)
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
           updated_by = 'sync-bootstrap'`,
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
          snapshot.workspaceId,
        ],
      );
      applied++;
    }

    for (const sentence of snapshot.sentences) {
      const id = str(sentence, "id");
      if (!isUuid(id)) {
        skipped++;
        continue;
      }
      await client.query(
        `INSERT INTO sentences
           (id, created_at, created_by, updated_at, updated_by, version,
            document_id, end_offset, sentence_index, start_offset, text, token_count)
         VALUES ($1::uuid, now(), 'sync-bootstrap', now(), 'sync-bootstrap', 0,
                 $2::uuid, $3, $4, $5, $6, $7)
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
      applied++;
    }

    for (const token of snapshot.tokens) {
      const id = str(token, "id");
      if (!isUuid(id)) {
        skipped++;
        continue;
      }
      await client.query(
        `INSERT INTO tokens
           (id, created_at, created_by, updated_at, updated_by, version,
            document_id, end_offset, form, global_index, lemma, ner_tag, pos,
            sentence_index, start_offset, token_index)
         VALUES ($1::uuid, now(), 'sync-bootstrap', now(), 'sync-bootstrap', 0,
                 $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11)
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
      applied++;
    }

    for (const sense of snapshot.senses) {
      const id = str(sense, "id");
      if (!isUuid(id)) {
        skipped++;
        continue;
      }
      const now = new Date();
      const createdAt = dateValue(sense, "created_at", now);
      const updatedAt = dateValue(sense, "updated_at", createdAt);
      await client.query(
        `INSERT INTO wsd_sense
           (id, created_at, created_by, updated_at, updated_by, version,
            description, gloss, examples, sense_label, word, workspace_id)
         VALUES ($1::uuid, $2, 'sync-bootstrap', $3, 'sync-bootstrap', $4,
                 $5, $6, $7, $8, $9, $10::uuid)
         ON CONFLICT (id) DO UPDATE SET
           description = EXCLUDED.description,
           gloss = EXCLUDED.gloss,
           examples = EXCLUDED.examples,
           sense_label = EXCLUDED.sense_label,
           word = EXCLUDED.word,
           updated_at = EXCLUDED.updated_at,
           updated_by = 'sync-bootstrap'`,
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
          snapshot.workspaceId,
        ],
      );
      applied++;
    }

    for (const annotation of snapshot.annotations) {
      const id = isUuid(str(annotation, "id")) ? str(annotation, "id") : randomUUID();
      const tokenId = str(annotation, "token_id");
      const senseId = str(annotation, "sense_id");
      if (!isUuid(tokenId) || !isUuid(senseId)) {
        skipped++;
        continue;
      }
      const now = new Date();
      const timestamp = dateValue(annotation, "timestamp", now);
      const createdAt = dateValue(annotation, "created_at", timestamp);
      const updatedAt = dateValue(annotation, "updated_at", timestamp);
      await client.query(
        `INSERT INTO wsd_annotation
           (id, created_at, created_by, updated_at, updated_by, version,
            annotator_id, sense_id, timestamp, token_id, workspace_id, document_id)
         VALUES ($1::uuid, $2, 'sync-bootstrap', $3, 'sync-bootstrap', $4,
                 $5, $6::uuid, $7, $8::uuid, $9::uuid, $10::uuid)
         ON CONFLICT (token_id, annotator_id) DO UPDATE SET
           sense_id = EXCLUDED.sense_id,
           timestamp = EXCLUDED.timestamp,
           updated_at = EXCLUDED.updated_at,
           updated_by = 'sync-bootstrap'`,
        [
          id,
          createdAt,
          updatedAt,
          intValue(annotation, "version", 0),
          str(annotation, "annotator_id"),
          senseId,
          timestamp,
          tokenId,
          snapshot.workspaceId,
          str(annotation, "document_id"),
        ],
      );
      applied++;
    }

    for (const rejection of snapshot.rejections) {
      const id = isUuid(str(rejection, "id")) ? str(rejection, "id") : randomUUID();
      const tokenId = str(rejection, "token_id");
      const senseId = str(rejection, "sense_id");
      if (!isUuid(tokenId) || !isUuid(senseId)) {
        skipped++;
        continue;
      }
      await client.query(
        `INSERT INTO wsd_sense_rejection
           (id, workspace_id, document_id, token_id, sense_id, annotator_id, created_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7)
         ON CONFLICT (token_id, sense_id, annotator_id) DO NOTHING`,
        [
          id,
          snapshot.workspaceId,
          str(rejection, "document_id"),
          tokenId,
          senseId,
          str(rejection, "annotator_id"),
          dateValue(rejection, "created_at", new Date()),
        ],
      );
      applied++;
    }

    const latest = await client.query<{ latest: string }>(
      "SELECT COALESCE(MAX(seq), 0)::bigint AS latest FROM sync_outbox WHERE workspace_id = $1::uuid",
      [snapshot.workspaceId],
    );
    await client.query("COMMIT");
    return {
      applied,
      skipped,
      conflicts: 0,
      latestSeq: Number(latest.rows[0]?.latest ?? 0),
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    throw error;
  } finally {
    client.release();
  }
}
