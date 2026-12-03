import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { env } from "./env.js";

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Server-to-server bearer auth. The local full API is the only intended
 * caller; the browser never receives SYNC_TOKEN.
 */
export const bearerAuth: MiddlewareHandler = async (c, next) => {
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (token === "" || !safeEqual(token, env.syncToken)) {
    return c.json({ success: false, error: "UNAUTHORIZED" }, 401);
  }
  await next();
};
