'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Cloud,
  Download,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import type { ActionResult } from '@/server/contracts/common';
import { WorkspaceResponse } from '@/features/workspace/workspace.contracts';
import type {
  SyncConflict,
  SyncHealth,
  SyncResult,
  SyncRun,
  SyncStatus,
} from '../sync.contracts';
import {
  getSyncHealthAction,
  getSyncStatusAction,
  listSyncConflictsAction,
  listSyncRunsAction,
  pullAction,
  pushAction,
} from '../sync.actions';

type Busy = 'pull' | 'push' | 'sync' | null;

interface SyncClientProps {
  workspaces: WorkspaceResponse[];
  initialError?: string | null;
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function statusClass(status: string): string {
  if (status === 'success') return 'text-emerald-600 dark:text-emerald-400';
  if (status === 'failed') return 'text-red-600 dark:text-red-400';
  return 'text-amber-600 dark:text-amber-400';
}

export function SyncClient({ workspaces, initialError = null }: SyncClientProps) {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState(workspaces[0]?.id ?? '');
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [health, setHealth] = useState<SyncHealth | null>(null);
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError);

  const refreshHealth = useCallback(async () => {
    const result = await getSyncHealthAction();
    if (result.ok) {
      setHealth(result.data);
      if (!result.data.localDatabase) {
        setError(
          'Local backend/database is offline. Run `pnpm db:start` (or `pnpm db:setup` on first run), then retry.',
        );
      } else {
        setError(null);
      }
    } else {
      setError(`Local backend is unreachable: ${result.error}`);
    }
  }, []);

  const load = useCallback(async (workspaceId: string) => {
    if (!workspaceId) return;
    setError(null);
    const [statusResult, runsResult, healthResult, conflictsResult] = await Promise.all([
      getSyncStatusAction(workspaceId),
      listSyncRunsAction(workspaceId),
      getSyncHealthAction(),
      listSyncConflictsAction(workspaceId),
    ]);

    if (healthResult.ok) {
      setHealth(healthResult.data);
      if (!healthResult.data.localDatabase) {
        setError(
          'Local backend/database is offline. Run `pnpm db:start` (or `pnpm db:setup` on first run), then retry.',
        );
      }
    } else {
      setError(`Local backend is unreachable: ${healthResult.error}`);
    }

    if (!statusResult.ok) {
      setError((current) => current ?? statusResult.error);
    } else {
      setStatus(statusResult.data);
    }
    if (runsResult.ok) {
      setRuns(runsResult.data);
    }
    if (conflictsResult.ok) {
      setConflicts(conflictsResult.data);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  useEffect(() => {
    if (selectedId) void load(selectedId);
  }, [load, selectedId]);

  const run = async (kind: Exclude<Busy, null>) => {
    if (!selectedId || busy) return;
    setBusy(kind);
    setMessage(null);
    setError(null);

    try {
      const results: ActionResult<SyncResult>[] = [];
      if (kind === 'pull') {
        results.push(await pullAction(selectedId));
      } else if (kind === 'push') {
        results.push(await pushAction(selectedId));
      } else {
        // Push first: if the server does not have this workspace yet, the local
        // API bootstraps it. Pull then brings back any server-side changes.
        results.push(await pushAction(selectedId));
        if (results[0].ok) {
          results.push(await pullAction(selectedId));
        }
      }

      const failed = results.find((result) => !result.ok);
      if (failed && !failed.ok) {
        setError(failed.error);
      } else {
        const summaries = results.flatMap((result) =>
          result.ok
            ? [
                `applied ${result.data.applied}, skipped ${result.data.skipped}, conflicts ${result.data.conflicts}`,
              ]
            : [],
        );
        setMessage(summaries.join(' · '));
      }
      await load(selectedId);
      router.refresh();
    } finally {
      setBusy(null);
    }
  };

  const selectedWorkspace = workspaces.find((workspace) => workspace.id === selectedId);
  const localOnline = health?.localDatabase ?? (status !== null);
  const remoteOnline = health?.remoteProxy ?? status?.remoteReachable ?? false;
  const remoteSchema = health?.remoteSchemaVersion ?? status?.remoteSchemaVersion ?? null;
  const remoteError = health?.remoteError ?? status?.remoteError ?? null;

  return (
    <div className="min-h-screen bg-slate-50/70 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200/70 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 backdrop-blur-xl sticky top-0 z-40">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => router.push('/home')}>
              <ArrowLeft className="w-4 h-4 mr-1" />
              Home
            </Button>
            <div className="h-6 w-px bg-slate-200 dark:bg-slate-800" />
            <div className="flex items-center gap-2">
              <Cloud className="w-5 h-5 text-[var(--primary)]" />
              <span className="font-semibold">Sync backend</span>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load(selectedId)}
            disabled={!selectedId || busy !== null}
          >
            <RefreshCw className={`w-4 h-4 mr-1 ${busy ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-8 space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Push and pull annotations</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Local work stays on this machine. Push sends your annotations and rejections
            for the selected workspace to the shared sync backend; pull brings back
            everyone else&apos;s changes.
          </p>
        </div>

        {error && (
          <Card className="border-red-200 dark:border-red-900">
            <CardContent className="pt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2 text-sm text-red-700 dark:text-red-300">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setError(null);
                  void refreshHealth();
                  if (selectedId) void load(selectedId);
                }}
              >
                <RefreshCw className="w-4 h-4 mr-1" />
                Retry
              </Button>
            </CardContent>
          </Card>
        )}

        {workspaces.length === 0 ? (
          error ? null : (
            <Card>
              <CardContent className="pt-6 text-sm text-slate-600 dark:text-slate-400">
                You have no workspaces yet. Create one on the home page, then return here.
                The first push will create it on the server.
              </CardContent>
            </Card>
          )
        ) : (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Workspace</CardTitle>
                <CardDescription>
                  Sync requires workspace admin. The first push creates the workspace on
                  the server if it is missing.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <select
                  value={selectedId}
                  onChange={(event) => setSelectedId(event.target.value)}
                  className="w-full h-10 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-sm"
                  disabled={busy !== null}
                >
                  {workspaces.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name} ({workspace.annotationType})
                    </option>
                  ))}
                </select>

                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => void run('push')}
                    disabled={busy !== null || !selectedId}
                    className="gap-2"
                  >
                    <Upload className="w-4 h-4" />
                    {busy === 'push' ? 'Pushing…' : 'Push to server'}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => void run('pull')}
                    disabled={busy !== null || !selectedId}
                    className="gap-2"
                  >
                    <Download className="w-4 h-4" />
                    {busy === 'pull' ? 'Pulling…' : 'Pull from server'}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => void run('sync')}
                    disabled={busy !== null || !selectedId}
                    className="gap-2"
                  >
                    <RefreshCw className={`w-4 h-4 ${busy === 'sync' ? 'animate-spin' : ''}`} />
                    {busy === 'sync' ? 'Syncing…' : 'Sync both'}
                  </Button>
                </div>

                {message && (
                  <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{message}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2 text-xs text-slate-500 dark:text-slate-400 sm:grid-cols-3">
                  <div>
                    Pending local changes:{' '}
                    <span className="font-mono text-slate-700 dark:text-slate-300">
                      {status?.pendingChanges ?? 0}
                    </span>
                  </div>
                  <div>
                    Server has newer changes:{' '}
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      {status?.hasRemoteChanges ? 'yes' : 'no'}
                    </span>
                  </div>
                  <div>
                    Cursors:{' '}
                    <span className="font-mono">
                      sent {status?.lastSentSeq ?? 0} / remote {status?.lastRemoteSeq ?? 0}
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>

            <div className="grid gap-4 md:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Local database</CardTitle>
                  <CardDescription>{selectedWorkspace?.name ?? '—'}</CardDescription>
                </CardHeader>
                <CardContent className="text-sm space-y-1">
                  <p>
                    Status:{' '}
                    {localOnline ? (
                      <span className="text-emerald-600 dark:text-emerald-400">online</span>
                    ) : (
                      <span className="text-red-600 dark:text-red-400">offline</span>
                    )}
                  </p>
                  <p>
                    Schema:{' '}
                    <span className="font-mono">
                      v{status?.localSchemaVersion ?? '…'}
                    </span>
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Full API + local PostgreSQL on this machine.
                  </p>
                  {!localOnline && (
                    <p className="text-xs text-red-600 dark:text-red-400">
                      Start it with `pnpm db:start` (or `pnpm db:setup` on first run).
                    </p>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Sync proxy / server</CardTitle>
                  <CardDescription>Sync-only service on the shared VM</CardDescription>
                </CardHeader>
                <CardContent className="text-sm space-y-1">
                  <p>
                    Status:{' '}
                    {remoteOnline ? (
                      <span className="text-emerald-600 dark:text-emerald-400">reachable</span>
                    ) : (
                      <span className="text-red-600 dark:text-red-400">offline</span>
                    )}
                  </p>
                  <p>
                    Schema:{' '}
                    <span className="font-mono">
                      {remoteSchema != null ? `v${remoteSchema}` : '—'}
                    </span>
                  </p>
                  {remoteError && (
                    <p className="text-xs text-red-600 dark:text-red-400 break-words">
                      {remoteError}
                    </p>
                  )}
                  {!remoteOnline && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      The Sync button will still try. Check the server URL, Tailscale/VPN,
                      and the `student-genesis` sync API.
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">History</CardTitle>
                <CardDescription>Last 50 sync runs for this workspace.</CardDescription>
              </CardHeader>
              <CardContent>
                {runs.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No sync runs yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          <th className="py-2 pr-4">When</th>
                          <th className="py-2 pr-4">Direction</th>
                          <th className="py-2 pr-4">Status</th>
                          <th className="py-2 pr-4">Applied</th>
                          <th className="py-2 pr-4">Skipped</th>
                          <th className="py-2 pr-4">Conflicts</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runs.map((run) => (
                          <tr
                            key={run.id}
                            className="border-t border-slate-100 dark:border-slate-800"
                          >
                            <td className="py-2 pr-4 whitespace-nowrap">
                              {formatDate(run.startedAt)}
                            </td>
                            <td className="py-2 pr-4 capitalize">{run.direction}</td>
                            <td className={`py-2 pr-4 font-medium ${statusClass(run.status)}`}>
                              {run.status}
                            </td>
                            <td className="py-2 pr-4">{run.applied}</td>
                            <td className="py-2 pr-4">{run.skipped}</td>
                            <td className="py-2 pr-4">{run.conflicts}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Conflicts</CardTitle>
                <CardDescription>
                  Same row changed on both sides. The newer value wins; the conflict is
                  logged here.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {conflicts.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No conflicts.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          <th className="py-2 pr-4">When</th>
                          <th className="py-2 pr-4">Entity</th>
                          <th className="py-2 pr-4">Resolution</th>
                        </tr>
                      </thead>
                      <tbody>
                        {conflicts.map((conflict) => (
                          <tr
                            key={conflict.id}
                            className="border-t border-slate-100 dark:border-slate-800"
                          >
                            <td className="py-2 pr-4 whitespace-nowrap">
                              {formatDate(conflict.createdAt)}
                            </td>
                            <td className="py-2 pr-4 font-mono text-xs">
                              {conflict.entity}
                            </td>
                            <td className="py-2 pr-4 text-xs">
                              {conflict.resolution ?? '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </main>
    </div>
  );
}
