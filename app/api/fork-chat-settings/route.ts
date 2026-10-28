import { NextResponse } from "next/server";
import { readForkChatCapabilities, writeForkChatCapabilities } from "@/lib/fork-chat-preference";
import { serializeByKey } from "@/lib/key-serializer";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

// Settings › General's fork chat switches: whether a fork may load extensions
// and MCP. They belong to the instance; the fork-chat route reads them at every
// start, so a change applies to the next fork without a restart.

const QUEUE_KEY = Symbol.for("pi-web.fork-chat-settings");
const NO_STORE = { "Cache-Control": "no-store" };

function errorResponse(error: unknown) {
  return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500, headers: NO_STORE });
}

export async function GET() {
  try {
    return NextResponse.json(readForkChatCapabilities(), { headers: NO_STORE });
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
  const raw = (typeof body === "object" && body !== null ? body : {}) as { extensions?: unknown; mcp?: unknown };
  const requested = raw as { extensions?: boolean; mcp?: boolean };
  if (raw.extensions === undefined && raw.mcp === undefined) {
    return NextResponse.json({ error: "extensions or mcp is required" }, { status: 400 });
  }
  if ((raw.extensions !== undefined && typeof raw.extensions !== "boolean") || (raw.mcp !== undefined && typeof raw.mcp !== "boolean")) {
    return NextResponse.json({ error: "extensions and mcp must be booleans" }, { status: 400 });
  }
  try {
    // A switch alone changes one flag: read-modify-write, one at a time.
    const next = await serializeByKey(QUEUE_KEY, "settings", async () => {
      const current = readForkChatCapabilities();
      const merged = {
        extensions: requested.extensions ?? current.extensions,
        mcp: requested.mcp ?? current.mcp,
      };
      writeForkChatCapabilities(merged);
      return merged;
    });
    return NextResponse.json(next, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
