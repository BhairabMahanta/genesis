import { pool, getSchemaVersion } from "./db.js";
import { SyncHttpError } from "./errors.js";
import type { SyncSnapshot } from "./types.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export async function buildSnapshot(workspaceId: string): Promise<SyncSnapshot> {
  if (!isUuid(workspaceId)) {
    throw new SyncHttpError(400, "workspaceId must be a UUID");
  }

  const workspace = await pool.query(
    "SELECT * FROM workspaces WHERE id = $1",
    [workspaceId],
  );
  if (workspace.rows.length === 0) {
    throw new SyncHttpError(404, "Workspace not found");
  }

  const [
    schemaVersion,
    latest,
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
    getSchemaVersion(),
    pool.query<{ latest: string }>(
      "SELECT COALESCE(MAX(seq), 0)::bigint AS latest FROM sync_outbox WHERE workspace_id = $1::uuid",
      [workspaceId],
    ),
    pool.query(
      `SELECT id, username, email, first_name, last_name, enabled,
              organization_name, created_at, updated_at
         FROM users
        ORDER BY created_at ASC`,
    ),
    pool.query("SELECT * FROM workspace_members WHERE workspace_id = $1", [workspaceId]),
    pool.query(
      `SELECT sf.*
         FROM stored_files sf
         JOIN documents d ON d.stored_file_id = sf.id
        WHERE d.workspace_id = $1`,
      [workspaceId],
    ),
    pool.query(
      "SELECT * FROM documents WHERE workspace_id = $1 ORDER BY order_index ASC",
      [workspaceId],
    ),
    pool.query(
      `SELECT s.*
         FROM sentences s
         JOIN documents d ON d.id = s.document_id
        WHERE d.workspace_id = $1`,
      [workspaceId],
    ),
    pool.query(
      `SELECT t.*
         FROM tokens t
         JOIN documents d ON d.id = t.document_id
        WHERE d.workspace_id = $1`,
      [workspaceId],
    ),
    pool.query("SELECT * FROM wsd_sense WHERE workspace_id = $1", [workspaceId]),
    pool.query("SELECT * FROM wsd_annotation WHERE workspace_id = $1", [workspaceId]),
    pool.query("SELECT * FROM wsd_sense_rejection WHERE workspace_id = $1", [workspaceId]),
  ]);

  return {
    schemaVersion,
    workspaceId,
    generatedAt: new Date().toISOString(),
    latestSeq: Number(latest.rows[0]?.latest ?? 0),
    workspace: workspace.rows[0] as Record<string, unknown>,
    users: users.rows as Record<string, unknown>[],
    members: members.rows as Record<string, unknown>[],
    storedFiles: storedFiles.rows as Record<string, unknown>[],
    documents: documents.rows as Record<string, unknown>[],
    sentences: sentences.rows as Record<string, unknown>[],
    tokens: tokens.rows as Record<string, unknown>[],
    senses: senses.rows as Record<string, unknown>[],
    annotations: annotations.rows as Record<string, unknown>[],
    rejections: rejections.rows as Record<string, unknown>[],
  };
}
