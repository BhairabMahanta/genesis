import 'server-only';

import type { ApiResponse } from '@/server/contracts/common';
import { serverFetch } from '@/server/http';
import type { SyncConflict, SyncHealth, SyncResult, SyncRun, SyncStatus } from './sync.contracts';

export async function getSyncHealth(): Promise<SyncHealth> {
  const res = await serverFetch<ApiResponse<SyncHealth>>('/api/sync/health');
  return res.data;
}

export async function getSyncStatus(workspaceId: string): Promise<SyncStatus> {
  const res = await serverFetch<ApiResponse<SyncStatus>>(
    `/api/workspaces/${workspaceId}/sync/status`,
  );
  return res.data;
}

export async function listSyncConflicts(workspaceId: string): Promise<SyncConflict[]> {
  const res = await serverFetch<ApiResponse<SyncConflict[]>>(
    `/api/workspaces/${workspaceId}/sync/conflicts`,
  );
  return res.data;
}

export async function listSyncRuns(workspaceId: string): Promise<SyncRun[]> {
  const res = await serverFetch<ApiResponse<SyncRun[]>>(
    `/api/workspaces/${workspaceId}/sync/runs`,
  );
  return res.data;
}

export async function pullWorkspace(workspaceId: string): Promise<SyncResult> {
  const res = await serverFetch<ApiResponse<SyncResult>>(
    `/api/workspaces/${workspaceId}/sync/pull`,
    { method: 'POST' },
  );
  return res.data;
}

export async function pushWorkspace(workspaceId: string): Promise<SyncResult> {
  const res = await serverFetch<ApiResponse<SyncResult>>(
    `/api/workspaces/${workspaceId}/sync/push`,
    { method: 'POST' },
  );
  return res.data;
}
