import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { findLiveServer, liveFileUrl, startLiveServer, stopLiveServer } from "@/lib/live-server";
import { isLoopbackHost } from "@/lib/open-in-file-manager";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// "Go Live" opens a port on this machine and serves a folder from it, and the
// browser can only reach that port when it runs here too: a remote Pi Web gets
// `supported: false` and the viewer shows no button.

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

function localOnly(request: Request): NextResponse | null {
  return isLoopbackHost(request.headers.get("host"))
    ? null
    : NextResponse.json({ error: "remote" }, { status: 403 });
}

/** ?path=<html file>: whether Go Live is available here, and its address if already live. */
export async function GET(request: Request) {
  if (localOnly(request)) return NextResponse.json({ supported: false, url: null });
  try {
    const resolved = await resolveHtmlFile(new URL(request.url).searchParams.get("path"));
    if (!resolved.ok) return resolved.response;
    const server = await findLiveServer(resolved.dir);
    return NextResponse.json({
      supported: true,
      url: server ? liveFileUrl(server, resolved.file) : null,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

/** { path }: serve the file's folder and answer the file's address. */
export async function POST(request: Request) {
  const remote = localOnly(request);
  if (remote) return remote;
  try {
    const body = await request.json() as { path?: unknown };
    const resolved = await resolveHtmlFile(body.path);
    if (!resolved.ok) return resolved.response;
    const server = await startLiveServer(resolved.dir);
    return NextResponse.json({ supported: true, url: liveFileUrl(server, resolved.file) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

/** { path }: stop the server serving the file's folder. */
export async function DELETE(request: Request) {
  const remote = localOnly(request);
  if (remote) return remote;
  try {
    const body = await request.json() as { path?: unknown };
    const resolved = await resolveHtmlFile(body.path);
    if (!resolved.ok) return resolved.response;
    return NextResponse.json({ stopped: await stopLiveServer(resolved.dir) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
