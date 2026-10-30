import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import type { LiveServersResponse } from "@/lib/api-types";
import {
  findLiveServer,
  listLiveServers,
  liveFileUrl,
  liveShareFileUrl,
  startLiveServer,
  stopAllLiveServers,
  stopLiveServer,
  type LiveServer,
} from "@/lib/live-server";
import { isLoopbackHost } from "@/lib/open-in-file-manager";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// "Go Live" opens a port on this machine and serves a folder from it. A browser
// on this machine gets that port (`http://localhost:<port>/…`: a page with an
// origin of its own, so root-relative URLs and storage work). Any other browser
// cannot reach it and gets the same server through `/api/live/p/<token>/…`
// (`remote: true`, see that route for what protects it).

type Resolved =
  | { ok: true; file: string; dir: string }
  | { ok: false; response: NextResponse };

function refuse(error: string, status: number): Resolved {
  return { ok: false, response: NextResponse.json({ error }, { status }) };
}

/** The HTML file a request names, authorized like /api/files, and its real folder. */
async function resolveHtmlFile(filePath: unknown): Promise<Resolved> {
  if (typeof filePath !== "string" || !filePath.trim()) return refuse("path-required", 400);
  const target = path.resolve(filePath);
  // Authorize before touching the path, so a file outside the allowed roots
  // answers 403 whether or not it exists.
  const roots = await getAllowedFileRoots();
  if (!isExistingFilePathAllowed(target, roots)) return refuse("access-denied", 403);
  if (!/\.html?$/i.test(target)) return refuse("not-html", 400);
  try {
    const file = await realpath(target);
    if (!(await stat(file)).isFile()) return refuse("not-a-file", 400);
    return { ok: true, file, dir: path.dirname(file) };
  } catch {
    return refuse("not-found", 404);
  }
}

function isRemote(request: Request): boolean {
  return !isLoopbackHost(request.headers.get("host"));
}

function describe(request: Request, server: LiveServer | null, file: string) {
  const remote = isRemote(request);
  return {
    supported: true,
    remote,
    url: server ? (remote ? liveShareFileUrl(server, file) : liveFileUrl(server, file)) : null,
  };
}

function failure(error: unknown): NextResponse {
  return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
}

/** Every running server, for the top bar's manager: what is reachable right now, and by what address. */
function listing(request: Request): LiveServersResponse {
  const remote = isRemote(request);
  return {
    remote,
    servers: listLiveServers().map((server) => {
      const target = path.join(server.root, ...(server.entry?.split("/") ?? []));
      return {
        root: server.root,
        entry: server.entry,
        url: remote ? liveShareFileUrl(server, target) : liveFileUrl(server, target),
        startedAt: server.startedAt,
        lastActivity: server.lastActivity,
        clients: server.clients,
        expiresAt: server.expiresAt,
      };
    }),
  };
}

/** No path: every running server. ?path=<html file>: its address if its folder is already live. */
export async function GET(request: Request) {
  try {
    const filePath = new URL(request.url).searchParams.get("path");
    if (filePath === null) return NextResponse.json(listing(request), { headers: { "Cache-Control": "no-store" } });
    const resolved = await resolveHtmlFile(filePath);
    if (!resolved.ok) return resolved.response;
    return NextResponse.json(describe(request, await findLiveServer(resolved.dir), resolved.file));
  } catch (error) {
    return failure(error);
  }
}

/** { path }: serve the file's folder and answer the file's address. */
export async function POST(request: Request) {
  try {
    const body = await request.json() as { path?: unknown };
    const resolved = await resolveHtmlFile(body.path);
    if (!resolved.ok) return resolved.response;
    return NextResponse.json(describe(request, await startLiveServer(resolved.dir, resolved.file), resolved.file));
  } catch (error) {
    return failure(error);
  }
}

/**
 * { path }: stop the server serving the file's folder; { root }: stop the one
 * the manager listed under that folder; { all: true }: stop every one. A
 * stopped server's share link stops working at once.
 */
export async function DELETE(request: Request) {
  try {
    const body = await request.json() as { path?: unknown; root?: unknown; all?: unknown };
    // Only a server that is running can be named, so no file authorization is
    // needed: the folder may even be gone by now.
    if (body.all === true) return NextResponse.json({ stopped: stopAllLiveServers() > 0 });
    if (typeof body.root === "string" && body.root) return NextResponse.json({ stopped: await stopLiveServer(body.root) });
    const resolved = await resolveHtmlFile(body.path);
    if (!resolved.ok) return resolved.response;
    return NextResponse.json({ stopped: await stopLiveServer(resolved.dir) });
  } catch (error) {
    return failure(error);
  }
}
