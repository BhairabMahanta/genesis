import { z } from "zod";

export const SyncPushPayloadSchema = z.object({
  schemaVersion: z.number().int().nonnegative(),
  workspaceId: z.string().uuid(),
  actorId: z.string().uuid(),
  annotations: z.array(z.record(z.unknown())).default([]),
  rejections: z.array(z.record(z.unknown())).default([]),
  senses: z.array(z.record(z.unknown())).default([]),
});

export const SyncSnapshotSchema = z.object({
  schemaVersion: z.number().int().nonnegative(),
  workspaceId: z.string().uuid(),
  generatedAt: z.string(),
  latestSeq: z.number().int().nonnegative().optional(),
  workspace: z.record(z.unknown()),
  users: z.array(z.record(z.unknown())).default([]),
  members: z.array(z.record(z.unknown())).default([]),
  storedFiles: z.array(z.record(z.unknown())).default([]),
  documents: z.array(z.record(z.unknown())).default([]),
  sentences: z.array(z.record(z.unknown())).default([]),
  tokens: z.array(z.record(z.unknown())).default([]),
  senses: z.array(z.record(z.unknown())).default([]),
  annotations: z.array(z.record(z.unknown())).default([]),
  rejections: z.array(z.record(z.unknown())).default([]),
});

export const SyncChangeSchema = z.object({
  seq: z.coerce.number().int().nonnegative(),
  workspace_id: z.string().uuid(),
  entity: z.enum(["wsd_sense", "wsd_annotation", "wsd_sense_rejection"]),
  entity_id: z.string().uuid(),
  op: z.enum(["INSERT", "UPDATE", "DELETE"]),
  payload: z.record(z.unknown()).nullable().optional(),
  origin: z.string().optional(),
  changed_at: z.string().optional(),
});

export const SyncApplySchema = z.object({
  schemaVersion: z.number().int().nonnegative(),
  workspaceId: z.string().uuid(),
  changes: z.array(SyncChangeSchema).max(500),
});
