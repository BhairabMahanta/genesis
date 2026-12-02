-- Sync audit + state tables. Shared by the local full API and the server sync API.

CREATE TABLE IF NOT EXISTS sync_runs (
  id          uuid PRIMARY KEY,
  workspace_id uuid,
  direction   varchar(20) NOT NULL,
  actor_id    varchar(100),
  status      varchar(20) NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  applied     integer NOT NULL DEFAULT 0,
  skipped     integer NOT NULL DEFAULT 0,
  conflicts   integer NOT NULL DEFAULT 0,
  details     jsonb,
  error       text
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_workspace_started
  ON sync_runs (workspace_id, started_at DESC);

CREATE TABLE IF NOT EXISTS sync_conflicts (
  id            uuid PRIMARY KEY,
  run_id        uuid REFERENCES sync_runs(id) ON DELETE CASCADE,
  workspace_id  uuid,
  entity        varchar(50) NOT NULL,
  entity_id     text NOT NULL,
  local_payload jsonb,
  remote_payload jsonb,
  resolution    varchar(20),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sync_conflicts_workspace_created
  ON sync_conflicts (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS sync_state (
  workspace_id uuid PRIMARY KEY,
  last_pull_at timestamptz,
  last_push_at timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
