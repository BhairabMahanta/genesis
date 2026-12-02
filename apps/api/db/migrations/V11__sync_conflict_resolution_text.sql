-- Conflict resolutions are human-readable ("skipped: older than local row"),
-- so varchar(20) is too small. Keep the column unbounded.
ALTER TABLE sync_conflicts ALTER COLUMN resolution TYPE text;
