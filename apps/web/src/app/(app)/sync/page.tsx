import { redirect } from 'next/navigation';
import { SessionExpiredError } from '@/server/errors';
import { listWorkspaces } from '@/features/workspace/workspace.gateway';
import { SyncClient } from '@/features/sync/components/SyncClient';

export default async function SyncPage() {
  try {
    const workspaces = await listWorkspaces();
    return <SyncClient workspaces={workspaces} />;
  } catch (err) {
    if (err instanceof SessionExpiredError) {
      redirect('/api/auth/end-session');
    }
    throw err;
  }
}
