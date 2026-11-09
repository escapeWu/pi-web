import { NextResponse } from "next/server";
import {
  RECENT_SESSIONS_DEFAULT,
  RECENT_SESSIONS_MAX,
  RECENT_SESSIONS_MIN,
  parseRecentSessions,
} from "@/lib/recent-sessions-limit";
import { readRecentSessionsPreference, writeRecentSessionsPreference } from "@/lib/recent-sessions-preference";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

// Settings › Sidebar's "recent sessions per project". It belongs to the
// instance, not to a browser: every client draws the same tree, and a save
// applies to the next render without a restart.

function limitResponse(recentSessions: number) {
  return NextResponse.json({
    recentSessions,
    default: RECENT_SESSIONS_DEFAULT,
    min: RECENT_SESSIONS_MIN,
    max: RECENT_SESSIONS_MAX,
  });
}

function errorResponse(error: unknown) {
  return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
}

export async function GET() {
  try {
    return limitResponse(readRecentSessionsPreference());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  // The key is required: `null` hands the limit back to the default, so an
  // absent one must not read as a reset.
  if (typeof body !== "object" || body === null || !("recentSessions" in body)) {
    return NextResponse.json({ error: "recentSessions is required" }, { status: 400 });
  }
  const requested = (body as { recentSessions: unknown }).recentSessions;
  if (requested !== null && parseRecentSessions(requested) === null) {
    return NextResponse.json({
      error: `recentSessions must be a whole number from ${RECENT_SESSIONS_MIN} to ${RECENT_SESSIONS_MAX}, or null`,
    }, { status: 400 });
  }
  try {
    writeRecentSessionsPreference(requested === null ? RECENT_SESSIONS_DEFAULT : (requested as number));
    return limitResponse(readRecentSessionsPreference());
  } catch (error) {
    return errorResponse(error);
  }
}
