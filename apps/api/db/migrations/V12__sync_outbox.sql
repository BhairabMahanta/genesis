-- Incremental sync: outbox for WSD entities + local cursors.
--
-- Only user-editable WSD data is captured here (senses, annotations,
-- rejections). Documents/tokens/users/workspaces remain bootstrap/snapshot
-- data and are server-authoritative.
--
-- When applying remote changes:
--   SET LOCAL app.sync_suppress = 'on'          -- local DB: do not echo
--   SET LOCAL app.sync_origin = 'remote:<peer>' -- server DB: tag origin
-- The triggers read those settings.

CREATE TABLE IF NOT EXISTS sync_outbox (
  seq          bigserial PRIMARY KEY,
  workspace_id uuid,
  entity       varchar(50) NOT NULL,
  entity_id    uuid NOT NULL,
  op           varchar(10) NOT NULL CHECK (op IN ('INSERT', 'UPDATE', 'DELETE')),
  payload      jsonb,
  origin       varchar(120) NOT NULL DEFAULT 'local',
  changed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sync_outbox_workspace_seq
  ON sync_outbox (workspace_id, seq);

CREATE TABLE IF NOT EXISTS sync_peers (
  peer_id         varchar(120) NOT NULL,
  workspace_id    uuid NOT NULL,
  last_sent_seq   bigint NOT NULL DEFAULT 0,
  last_remote_seq bigint NOT NULL DEFAULT 0,
  last_sync_at    timestamptz,
  PRIMARY KEY (peer_id, workspace_id)
);

CREATE OR REPLACE FUNCTION sync_capture_outbox() RETURNS trigger AS $$
DECLARE
  v_origin   text := coalesce(current_setting('app.sync_origin', true), 'local');
  v_suppress text := coalesce(current_setting('app.sync_suppress', true), 'off');
  v_workspace uuid;
  v_entity_id uuid;
  v_op        text;
  v_payload   jsonb;
BEGIN
  IF v_suppress = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_workspace := OLD.workspace_id;
    v_entity_id := OLD.id;
    v_op := 'DELETE';
    v_payload := to_jsonb(OLD);
  ELSE
    v_workspace := NEW.workspace_id;
    v_entity_id := NEW.id;
    v_op := TG_OP;
    v_payload := to_jsonb(NEW);
  END IF;

  INSERT INTO sync_outbox (workspace_id, entity, entity_id, op, payload, origin)
  VALUES (v_workspace, TG_TABLE_NAME, v_entity_id, v_op, v_payload, v_origin);

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sync_outbox_wsd_sense ON wsd_sense;
CREATE TRIGGER sync_outbox_wsd_sense
  AFTER INSERT OR UPDATE OR DELETE ON wsd_sense
  FOR EACH ROW EXECUTE FUNCTION sync_capture_outbox();

DROP TRIGGER IF EXISTS sync_outbox_wsd_annotation ON wsd_annotation;
CREATE TRIGGER sync_outbox_wsd_annotation
  AFTER INSERT OR UPDATE OR DELETE ON wsd_annotation
  FOR EACH ROW EXECUTE FUNCTION sync_capture_outbox();

DROP TRIGGER IF EXISTS sync_outbox_wsd_sense_rejection ON wsd_sense_rejection;
CREATE TRIGGER sync_outbox_wsd_sense_rejection
  AFTER INSERT OR UPDATE OR DELETE ON wsd_sense_rejection
  FOR EACH ROW EXECUTE FUNCTION sync_capture_outbox();
