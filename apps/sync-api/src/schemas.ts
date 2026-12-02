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
