import { redirect } from 'next/navigation';
import { SessionExpiredError } from '@/server/errors';
import { listWorkspaces } from '@/features/workspace/workspace.gateway';
import { SyncClient } from '@/features/sync/components/SyncClient';

function friendlySyncError(error: unknown): string {
  const message =
    error instanceof Error ? error.message : 'Could not reach the local backend.';
  if (
    /Can't reach database server|ECONNREFUSED|connect ECONNREFUSED|Connection refused/i.test(
      message,
    )
  ) {
    return 'Local backend/database is offline. Run `pnpm db:start` (or `pnpm db:setup` on first run), then retry.';
  }
  if (/fetch failed|NetworkError|Cannot reach server/i.test(message)) {
    return 'Local backend is unreachable on :8099. Start it with `pnpm dev:api`.';
  }
  return message;
}

export default async function SyncPage() {
  let workspaces: Awaited<ReturnType<typeof listWorkspaces>> = [];
  let initialError: string | null = null;

  try {
    workspaces = await listWorkspaces();
  } catch (error) {
    if (error instanceof SessionExpiredError) {
      redirect('/api/auth/end-session');
    }
    initialError = friendlySyncError(error);
  }

  return <SyncClient workspaces={workspaces} initialError={initialError} />;
}
