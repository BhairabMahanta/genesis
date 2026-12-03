export type SyncRecord = Record<string, unknown>;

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

export interface SyncPushResult {
  runId: string;
  remoteRunId: string;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, unknown>;
}
