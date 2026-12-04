export interface SyncRun {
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

export interface SyncStatus {
  localSchemaVersion: number;
  remoteReachable: boolean;
  remoteSchemaVersion: number | null;
  remoteError: string | null;
  lastRuns: SyncRun[];
  pendingChanges: number;
  lastSentSeq: number;
  lastRemoteSeq: number;
  remoteLatestSeq: number | null;
  hasRemoteChanges: boolean;
}

export interface SyncHealth {
  localDatabase: boolean;
  remoteProxy: boolean;
  remoteUrl: string | null;
  remoteSchemaVersion: number | null;
  remoteError: string | null;
}

export interface SyncConflict {
  id: string;
  entity: string;
  entityId: string;
  resolution: string | null;
  createdAt: string;
  localPayload: Record<string, unknown> | null;
  remotePayload: Record<string, unknown> | null;
}

export interface SyncResult {
  runId: string;
  remoteRunId?: string;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, unknown>;
  conflictDetails?: Array<{
    entity: string;
    entityId: string;
    resolution: string;
  }>;
}
