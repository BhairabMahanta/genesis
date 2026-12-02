import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { bearerAuth } from "./auth.js";
import { env } from "./env.js";
import { getSchemaVersion, isDatabaseHealthy } from "./db.js";
import { buildSnapshot } from "./snapshot.js";
import { mergePush } from "./merge.js";
import { bootstrapSnapshot } from "./bootstrap.js";
import { getStatus, listConflicts, listRuns } from "./reports.js";
import { SyncHttpError } from "./errors.js";
import { SyncPushPayloadSchema, SyncSnapshotSchema } from "./schemas.js";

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
  return c.json({ success: true, data: await getStatus() });
});

app.get("/api/sync/snapshot", async (c) => {
  const workspaceId = c.req.query("workspaceId");
  if (!workspaceId) {
    throw new SyncHttpError(400, "workspaceId is required");
  }
  return c.json({ success: true, data: await buildSnapshot(workspaceId) });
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
  return c.json({ success: true, data: await bootstrapSnapshot(parsed.data) });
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
