import { admissionSource, checkOrigin, database, owner, json, errorResponse, readJson } from "../../../src/server/http";
import { actorFor, DomainError, ensureWorkspace, snapshot } from "../../../src/server/service";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const requestId = crypto.randomUUID();
  try {
    const url = new URL(request.url);
    const userId = await owner();
    const result = await snapshot(database(), userId, url.searchParams.get("org") || "atlas", url.searchParams.get("actor") || "alex");
    return json(result, 200, requestId);
  } catch (error) {
    if (error instanceof DomainError && error.code === "WORKSPACE_REQUIRED") return json({ needsWorkspace: true }, 200, requestId);
    return errorResponse(error, requestId);
  }
}

export async function POST(request: Request) {
  const requestId = crypto.randomUUID();
  try {
    checkOrigin(request);
    const { org, actor } = await readJson(request);
    actorFor(actor);
    if (!["atlas", "nova"].includes(org)) throw new DomainError("NOT_FOUND", "Workspace not found.", 404);
    const source = admissionSource(request);
    const userId = await owner(true);
    const db = database();
    await ensureWorkspace(db, userId, org, source);
    return json(await snapshot(db, userId, org, actor), 200, requestId);
  } catch (error) { return errorResponse(error, requestId); }
}
