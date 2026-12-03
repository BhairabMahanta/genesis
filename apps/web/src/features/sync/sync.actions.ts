'use server';

import type { ActionResult } from '@/server/contracts/common';
import { toActionError } from '@/server/contracts/common';
import type { SyncHealth, SyncResult, SyncRun, SyncStatus } from './sync.contracts';
import {
  getSyncHealth,
  getSyncStatus,
  listSyncRuns,
  pullWorkspace,
  pushWorkspace,
} from './sync.gateway';

export async function getSyncHealthAction(): Promise<ActionResult<SyncHealth>> {
  try {
    return { ok: true, data: await getSyncHealth() };
  } catch (error) {
    return toActionError(error, 'Failed to reach the local backend');
  }
}

export async function getSyncStatusAction(
  workspaceId: string,
): Promise<ActionResult<SyncStatus>> {
  try {
    return { ok: true, data: await getSyncStatus(workspaceId) };
  } catch (error) {
    return toActionError(error, 'Failed to load sync status');
  }
}

export async function listSyncRunsAction(
  workspaceId: string,
): Promise<ActionResult<SyncRun[]>> {
  try {
    return { ok: true, data: await listSyncRuns(workspaceId) };
  } catch (error) {
    return toActionError(error, 'Failed to load sync history');
  }
}

export async function pullAction(
  workspaceId: string,
): Promise<ActionResult<SyncResult>> {
  try {
    return { ok: true, data: await pullWorkspace(workspaceId) };
  } catch (error) {
    return toActionError(error, 'Pull failed');
  }
}

export async function pushAction(
  workspaceId: string,
): Promise<ActionResult<SyncResult>> {
  try {
    return { ok: true, data: await pushWorkspace(workspaceId) };
  } catch (error) {
    return toActionError(error, 'Push failed');
  }
}
