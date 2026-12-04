import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { bearerAuth } from "./auth.js";
import { env } from "./env.js";
import { getSchemaVersion, isDatabaseHealthy } from "./db.js";
import { buildSnapshot } from "./snapshot.js";
import { mergePush } from "./merge.js";
import { bootstrapSnapshot } from "./bootstrap.js";
import { listChanges } from "./changes.js";
import { applyChanges } from "./apply.js";
import { getStatus, listConflicts, listRuns } from "./reports.js";
import { SyncHttpError } from "./errors.js";
import {
  SyncApplySchema,
  SyncPushPayloadSchema,
  SyncSnapshotSchema,
} from "./schemas.js";

const app = new Hono();

app.use("*", async (c, next) => {
  const origin = c.req.header("Origin");
  if (origin && env.corsAllowedOrigins.includes(origin)) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Vary", "Origin");
    c.header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Sync-Peer");
    c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
  if (c.req.method === "OPTIONS") {
    return c.body(null, 204);
  }
  await next();
});

app.get("/health", async (c) => {
  const database = await isDatabaseHealthy();
  return c.json(
    {
      status: database ? "UP" : "DOWN",
      database,
      schemaVersion: database ? await getSchemaVersion() : null,
      now: new Date().toISOString(),
    },
    database ? 200 : 503,
  );
});

app.use("/api/sync/*", bearerAuth);

app.get("/api/sync/status", async (c) => {
  return c.json({
    success: true,
    data: await getStatus(c.req.header("X-Sync-Peer") ?? ""),
  });
});

app.get("/api/sync/snapshot", async (c) => {
  const workspaceId = c.req.query("workspaceId");
  if (!workspaceId) {
    throw new SyncHttpError(400, "workspaceId is required");
  }
  return c.json({ success: true, data: await buildSnapshot(workspaceId) });
});

app.get("/api/sync/changes", async (c) => {
  const workspaceId = c.req.query("workspaceId");
  if (!workspaceId) {
    throw new SyncHttpError(400, "workspaceId is required");
  }
  const since = Number(c.req.query("since") ?? "0");
  const limit = Number(c.req.query("limit") ?? "500");
  const peer = c.req.header("X-Sync-Peer") ?? "";
  const excludeOrigin = peer === "" ? "" : `remote:${peer}`;
  return c.json({
    success: true,
    data: await listChanges(
      workspaceId,
      Number.isFinite(since) ? since : 0,
      excludeOrigin,
      Number.isFinite(limit) ? limit : 500,
    ),
  });
});

app.post("/api/sync/apply", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = SyncApplySchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        issues: parsed.error.issues,
      },
      400,
    );
  }
  const peer = c.req.header("X-Sync-Peer") ?? "local";
  const changes = parsed.data.changes.map((change) => ({
    seq: change.seq,
    workspace_id: change.workspace_id,
    entity: change.entity,
    entity_id: change.entity_id,
    op: change.op,
    payload: change.payload ?? null,
    origin: change.origin ?? "local",
    changed_at: change.changed_at ?? new Date().toISOString(),
  }));
  return c.json({
    success: true,
    data: await applyChanges(
      parsed.data.workspaceId,
      parsed.data.schemaVersion,
      changes,
      peer,
    ),
  });
});

app.post("/api/sync/merge", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = SyncPushPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        issues: parsed.error.issues,
      },
      400,
    );
  }
  const peer = c.req.header("X-Sync-Peer") ?? "local";
  return c.json({ success: true, data: await mergePush(parsed.data, peer) });
});

app.post("/api/sync/bootstrap", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = SyncSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        issues: parsed.error.issues,
      },
      400,
    );
  }
  return c.json({
    success: true,
    data: await bootstrapSnapshot(
      parsed.data,
      c.req.header("X-Sync-Peer") ?? "local",
    ),
  });
});

app.get("/api/sync/runs", async (c) => {
  const workspaceId = c.req.query("workspaceId") ?? null;
  const limit = Number(c.req.query("limit") ?? "50");
  return c.json({
    success: true,
    data: await listRuns(workspaceId, Number.isFinite(limit) ? limit : 50),
  });
});

app.get("/api/sync/conflicts", async (c) => {
  const workspaceId = c.req.query("workspaceId") ?? null;
  const limit = Number(c.req.query("limit") ?? "100");
  return c.json({
    success: true,
    data: await listConflicts(workspaceId, Number.isFinite(limit) ? limit : 100),
  });
});

app.notFound((c) => c.json({ success: false, error: "NOT_FOUND" }, 404));

app.onError((error, c) => {
  if (error instanceof SyncHttpError) {
    return c.json({ success: false, error: error.message }, error.status as 400);
  }
  console.error("[sync-api] unhandled error:", error);
  return c.json({ success: false, error: "INTERNAL_ERROR" }, 500);
});

serve({ fetch: app.fetch, port: env.port, hostname: env.host }, (info) => {
  console.log(`[sync-api] listening on http://${env.host}:${info.port}`);
  void getSchemaVersion()
    .then((version) => console.log(`[sync-api] schema version: ${version}`))
    .catch((error) => console.error("[sync-api] could not read schema version:", error));
});
