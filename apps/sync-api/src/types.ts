export type SyncRecord = Record<string, unknown>;

/**
 * Full workspace snapshot. Field names mirror the PostgreSQL columns so both
 * the server sync API and the local full API can move rows without remapping.
 */
export interface SyncSnapshot {
  schemaVersion: number;
  workspaceId: string;
  generatedAt: string;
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
}

export interface SyncStatus {
  schemaVersion: number;
  now: string;
  workspaces: SyncWorkspaceSummary[];
}
