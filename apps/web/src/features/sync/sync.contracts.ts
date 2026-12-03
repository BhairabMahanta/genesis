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
}

export interface SyncHealth {
  localDatabase: boolean;
  remoteProxy: boolean;
  remoteUrl: string | null;
  remoteSchemaVersion: number | null;
  remoteError: string | null;
}

export interface SyncResult {
  runId: string;
  remoteRunId?: string;
  applied: number;
  skipped: number;
  conflicts: number;
  details: Record<string, unknown>;
}
