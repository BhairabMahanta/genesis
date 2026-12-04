export type SyncRecord = Record<string, unknown>;

export interface SyncSnapshot {
  schemaVersion: number;
  workspaceId: string;
  generatedAt: string;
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

export interface SyncPushPayload {
  schemaVersion: number;
  workspaceId: string;
  actorId: string;
  annotations: SyncRecord[];
  rejections: SyncRecord[];
  senses: SyncRecord[];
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
  localSchemaVersion: number;
  remoteReachable: boolean;
  remoteSchemaVersion: number | null;
  remoteError: string | null;
  lastRuns: SyncRunSummary[];
  pendingChanges: number;
  lastSentSeq: number;
  lastRemoteSeq: number;
  remoteLatestSeq: number | null;
  hasRemoteChanges: boolean;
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

export interface SyncConflict {
  id: string;
  entity: string;
  entityId: string;
  resolution: string | null;
  createdAt: string;
  localPayload: SyncRecord | null;
  remotePayload: SyncRecord | null;
}

export interface SyncHealth {
  localDatabase: boolean;
  remoteProxy: boolean;
  remoteUrl: string | null;
  remoteSchemaVersion: number | null;
  remoteError: string | null;
}

export interface SyncPullResult {
  runId: string;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, { applied: number; skipped: number }>;
}

export interface SyncConflictDetail {
  entity: string;
  entityId: string;
  resolution: string;
}

export interface SyncPushResult {
  runId: string;
  remoteRunId?: string;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, unknown>;
  conflictDetails?: SyncConflictDetail[];
}
