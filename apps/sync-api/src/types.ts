export type SyncRecord = Record<string, unknown>;

/**
 * Full workspace snapshot. Field names mirror the PostgreSQL columns so both
 * the server sync API and the local full API can move rows without remapping.
 */
export interface SyncSnapshot {
  schemaVersion: number;
  workspaceId: string;
  generatedAt: string;
  /** Outbox head at snapshot time; clients start incremental pulls here. */
  latestSeq?: number;
  workspace: SyncRecord;
  users: SyncRecord[];
  members: SyncRecord[];
  storedFiles: SyncRecord[];
  documents: SyncRecord[];
  sentences: SyncRecord[];
  tokens: SyncRecord[];
  senses: SyncRecord[];
  annotations: SyncRecord[];
  rejections: SyncRecord[];
}

/**
 * Local -> server push. Structure is server-authoritative, so only per-user
 * annotations/rejections and (for admins) senses are pushed.
 */
export interface SyncPushPayload {
  schemaVersion: number;
  workspaceId: string;
  actorId: string;
  annotations: SyncRecord[];
  rejections: SyncRecord[];
  senses: SyncRecord[];
}

export interface SyncMergeResult {
  runId: string;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, { applied: number; skipped: number }>;
}

export interface SyncRunSummary {
  id: string;
  workspaceId: string | null;
  direction: string;
  actorId: string | null;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, unknown> | null;
  error: string | null;
}

export interface SyncWorkspaceSummary {
  id: string;
  name: string;
  annotationType: string;
  status: string;
  documentCount: number;
  senseCount: number;
  annotationCount: number;
  latestSeq: number;
  foreignLatestSeq: number;
}

export interface SyncChange {
  seq: number;
  workspace_id: string;
  entity: string;
  entity_id: string;
  op: "INSERT" | "UPDATE" | "DELETE";
  payload: SyncRecord | null;
  origin: string;
  changed_at: string;
}

export interface SyncChangesPage {
  changes: SyncChange[];
  nextSeq: number;
  latestSeq: number;
  hasMore: boolean;
}

export interface SyncApplyResult {
  runId: string;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, { applied: number; skipped: number }>;
  conflictDetails: Array<{ entity: string; entityId: string; resolution: string }>;
}

export interface SyncStatus {
  schemaVersion: number;
  now: string;
  workspaces: SyncWorkspaceSummary[];
}
