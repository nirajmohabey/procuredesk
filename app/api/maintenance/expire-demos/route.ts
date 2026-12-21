import { timingSafeEqual } from "node:crypto";
import { database, errorResponse, json } from "../../../../src/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const supplied = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from("Bearer " + secret);
  if (!secret || secret.length < 32 || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return json({ error: "Authentication required" }, 401);
  }
  const requestId = crypto.randomUUID();
  try {
    const result = await database().prepare(`
      DELETE FROM workspaces WHERE scope IN (
        SELECT scope FROM workspaces WHERE demo_expires_at <= now()
        ORDER BY demo_expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
      )`).run();
    return json({ expired: result.meta?.changes ?? 0 }, 200, requestId);
  } catch (error) { return errorResponse(error, requestId); }
}
