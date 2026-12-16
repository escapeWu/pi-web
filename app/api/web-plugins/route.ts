import { NextResponse } from "next/server";
import { getModelRuntimeWithExtensions } from "@/lib/model-runtime";
import { getLiveRpcSession } from "@/lib/rpc-manager";
import {
  isWebCardToolName,
  readWebCardModule,
  recalledGlobalPanelEntries,
  recalledPanelEntries,
  recalledWebCards,
  type PanelEntry,
  type WebCard,
  type WebCardModuleRef,
} from "@/lib/web-plugins";

export const dynamic = "force-dynamic";

// GET /api/web-plugins?session=<id>&cwd=<cwd>             the session's web cards, and the start page's entries (ADR 0008)
// GET /api/web-plugins?session=<id>&cwd=<cwd>&tool=<name> one card's module, as the browser runs it
// GET /api/web-plugins?session=<id>&request=<id>          the module a command's open custom request named
//
// A live session answers with its own cards: what its extensions registered for the tools pi
// registered. A session read without a runtime gets the cards its folder's last normal session
// loaded in this process, or none. A command's card exists only while its request is open in a
// live session. Nothing here starts a session, and only a file a loaded extension named, inside
// its tool's or command's own folder, is ever read.
function sessionCards(sessionId: string | null, cwd: string | null): Map<string, WebCard> {
  const live = sessionId ? getLiveRpcSession(sessionId) : undefined;
  if (live) return live.ui.getWebCards();
  return cwd ? recalledWebCards(cwd) : new Map();
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const requestId = url.searchParams.get("request");
  if (requestId !== null) {
    const sessionId = url.searchParams.get("session");
    const live = sessionId ? getLiveRpcSession(sessionId) : undefined;
    const card = live?.ui.getCustomUiCardModule(requestId);
    if (!card) return NextResponse.json({ error: "No card for this request" }, { status: 404 });
    return moduleResponse(card);
  }

  const sessionId = url.searchParams.get("session");
  const cwd = url.searchParams.get("cwd");
  const cards = sessionCards(sessionId, cwd);
  const tool = url.searchParams.get("tool");

  if (tool === null) {
    const live = sessionId ? getLiveRpcSession(sessionId) : undefined;
    let entries: PanelEntry[];
    if (live) {
      entries = live.ui.getPanelEntries();
    } else {
      const recalled = cwd ? recalledPanelEntries(cwd) : [];
      if (recalled.length > 0) {
        entries = recalled;
      } else {
        try {
          await getModelRuntimeWithExtensions();
        } catch {
          // Fall back to whatever global entries are already cached.
        }
        entries = recalledGlobalPanelEntries();
      }
    }
    return NextResponse.json(
      { cards: Array.from(cards.keys()).sort(), entries },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const card = isWebCardToolName(tool) ? cards.get(tool) : undefined;
  if (!card) return NextResponse.json({ error: "No card for this tool" }, { status: 404 });
  return moduleResponse(card);
}

function moduleResponse(card: WebCardModuleRef): Response {
  const loaded = readWebCardModule(card);
  if (!loaded.ok) return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  return new Response(loaded.code, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      // Opened directly, the module is text in a sandbox, never a script of this origin.
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Card-Version": loaded.version,
    },
  });
}
