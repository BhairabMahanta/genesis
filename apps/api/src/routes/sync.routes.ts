import { Hono } from "hono";
import { success } from "../common/response.js";
import { needParam } from "../common/params.js";
import { authMiddleware } from "../middleware/auth.js";
import {
  getSyncHealth,
  getSyncStatus,
  listLocalRuns,
  listSyncConflicts,
  pullWorkspace,
  pushWorkspace,
} from "../services/sync.service.js";

export const syncRoutes = new Hono();

syncRoutes.get("/sync/health", authMiddleware, async (c) => {
  return c.json(success(await getSyncHealth()), 200);
});

syncRoutes.get(
  "/workspaces/:workspaceId/sync/status",
  authMiddleware,
  async (c) => {
    const status = await getSyncStatus(
      needParam(c, "workspaceId"),
      c.get("userId"),
    );
    return c.json(success(status), 200);
  },
);

syncRoutes.get(
  "/workspaces/:workspaceId/sync/runs",
  authMiddleware,
  async (c) => {
    const runs = await listLocalRuns(
      needParam(c, "workspaceId"),
      c.get("userId"),
    );
    return c.json(success(runs), 200);
  },
);

syncRoutes.get(
  "/workspaces/:workspaceId/sync/conflicts",
  authMiddleware,
  async (c) => {
    const conflicts = await listSyncConflicts(
      needParam(c, "workspaceId"),
      c.get("userId"),
    );
    return c.json(success(conflicts), 200);
  },
);

syncRoutes.post(
  "/workspaces/:workspaceId/sync/pull",
  authMiddleware,
  async (c) => {
    const result = await pullWorkspace(
      needParam(c, "workspaceId"),
      c.get("userId"),
    );
    return c.json(success(result, "Pulled from server"), 200);
  },
);

syncRoutes.post(
  "/workspaces/:workspaceId/sync/push",
  authMiddleware,
  async (c) => {
    const result = await pushWorkspace(
      needParam(c, "workspaceId"),
      c.get("userId"),
    );
    return c.json(success(result, "Pushed to server"), 200);
  },
);
