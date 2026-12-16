import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { allowFileRoot } from "@/lib/file-access";
import {
  parseWorkspacesRequest,
  type WorkspacesErrorResponse,
  type WorkspacesRefusalReason,
  type WorkspacesResponse,
} from "@/lib/workspaces-shared";
import {
  readWorkspacesState,
  updateWorkspacesState,
  WorkspacesLockedError,
  WorkspacesRefusalError,
} from "@/lib/workspaces";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// The sidebar's workspaces (lib/workspaces.ts): the ordered directories whose
// sessions the sidebar groups. A workspace's sessions are the families whose
// projectKey is the workspace's; removing a workspace removes the entry only.

const NO_STORE = { "Cache-Control": "no-store" };

function refusal(status: number, reason: WorkspacesRefusalReason, error: string) {
  return NextResponse.json({ error, reason } satisfies WorkspacesErrorResponse, { status, headers: NO_STORE });
}

// GET /api/workspaces
export async function GET() {
  const state = await readWorkspacesState();
  for (const workspace of state.workspaces) allowFileRoot(workspace.root);
  return NextResponse.json({ state } satisfies WorkspacesResponse, { headers: NO_STORE });
}

// POST /api/workspaces - one change; answers with the state after it.
export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return refusal(403, "request-denied", "Untrusted API request");
  }
  if (!hasJsonContentType(req)) {
    return refusal(415, "content-type", "Content-Type must be application/json");
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return refusal(400, "invalid-request", "Invalid JSON body");
  }
  const parsed = parseWorkspacesRequest(body);
  if (!parsed.ok) return refusal(400, "invalid-request", parsed.error);

  try {
    const state = await updateWorkspacesState(parsed.request);
    for (const workspace of state.workspaces) allowFileRoot(workspace.root);
    return NextResponse.json({ state } satisfies WorkspacesResponse, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof WorkspacesLockedError) return refusal(409, "locked", error.message);
    if (error instanceof WorkspacesRefusalError) {
      return refusal(error.reason === "default-workspace" ? 409 : error.reason === "full" ? 409 : 400, error.reason, error.message);
    }
    return refusal(500, "internal", errorMessage(error));
  }
}
