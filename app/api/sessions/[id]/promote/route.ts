import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { promoteSubagentSession, SessionForkError } from "@/lib/session-fork";
import {
  cacheSessionPath,
  invalidateSessionListCache,
  invalidateSessionPathCache,
  readLatestSessionEntryId,
  readSessionInfo,
  resolveSessionPath,
} from "@/lib/session-reader";
import type { SessionInfo } from "@/lib/types";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// The Agents switcher's Promote: copies a settled subagent's branch into a new
// session file read as an ordinary agent (lib/session-fork.ts's
// promoteSubagentSession()). File-level work like the sidebar's Fork: it never
// starts, prompts or shuts down an AgentSession, and the child's own file keeps
// its parent's run records.

const NO_STORE = { "Cache-Control": "no-store" };

interface SessionPromoteResponse {
  sessionId: string;
  /** The new session's catalogue row, as GET /api/sessions will list it. */
  session: SessionInfo;
}

function refusal(status: number, code: string, error: string) {
  return NextResponse.json({ error, code }, { status, headers: NO_STORE });
}

// POST /api/sessions/[id]/promote - body {}: answers with the new session.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isApiRequestAllowed(req)) return refusal(403, "request-denied", "Untrusted API request");
  if (!hasJsonContentType(req)) return refusal(415, "request-denied", "Content-Type must be application/json");
  const { id } = await params;

  try {
    const opened = getRpcSession(id);
    const sourcePath = (opened?.isAlive() ? opened.sessionFile : "") || await resolveSessionPath(id);
    if (!sourcePath) {
      invalidateSessionListCache();
      return refusal(404, "not_found", "Session not found");
    }

    // The leaf is the one GET /api/sessions/[id] shows: the open wrapper's,
    // else the file's; an idle wrapper the file has moved past is ignored, as
    // the sidebar's Fork does.
    const wrapper = getRpcSession(id);
    let liveLeafId = wrapper?.isAlive() ? wrapper.inner.sessionManager.getLeafId() : undefined;
    if (wrapper && liveLeafId !== undefined && !wrapper.isRunning()) {
      const diskLatest = readLatestSessionEntryId(wrapper.sessionFile);
      if (diskLatest && !wrapper.inner.sessionManager.getEntry(diskLatest)) liveLeafId = undefined;
    }
    const promoted = promoteSubagentSession(sourcePath, liveLeafId);
    cacheSessionPath(promoted.sessionId, promoted.path);
    invalidateSessionListCache();

    const info = await readSessionInfo(promoted.path);
    if (!info) throw new Error("The promoted session could not be read");
    return NextResponse.json({ sessionId: promoted.sessionId, session: info } satisfies SessionPromoteResponse, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof SessionForkError) {
      if (error.code === "not_found") {
        invalidateSessionPathCache(id);
        invalidateSessionListCache();
        return refusal(404, error.code, error.message);
      }
      return refusal(409, error.code, error.message);
    }
    return refusal(500, "failed", errorMessage(error));
  }
}
