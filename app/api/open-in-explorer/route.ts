import { stat } from "fs/promises";
import { isIP } from "net";
import { isAbsolute, resolve } from "path";
import { NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { fileManagerPlatform, isFileManagerSupported, isLoopbackHost, launchDefaultApplication, launchFileManager } from "@/lib/open-in-file-manager";
import { resolveExistingPathWithinRoots } from "@/lib/path-security";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Whether this request may raise a file-manager window on the server. */
function availabilityFor(request: Request): { supported: boolean; reason: string | null } {
  if (!isLoopbackHost(request.headers.get("host"))) return { supported: false, reason: "remote" };
  if (!isFileManagerSupported(process.platform)) return { supported: false, reason: "unsupported-platform" };
  return { supported: true, reason: null };
}

/** Next fills these headers for direct requests; a proxy may retain the public host and client IP. */
function isLocalDesktopRequest(request: Request): boolean {
  const forwardedHost = request.headers.get("x-forwarded-host");
  if (forwardedHost !== null && !isLoopbackHost(forwardedHost)) return false;
  const client = request.headers.get("x-forwarded-for");
  if (client === null) return false;
  if (client === "::1") return true;
  const ipv4 = client.replace(/^::ffff:/i, "");
  return isIP(ipv4) === 4 && isLoopbackHost(ipv4);
}

/** Lets the sidebar pick the button label and disable it when unavailable. */
export async function GET(request: Request) {
  const { supported, reason } = availabilityFor(request);
  // Under WSL this is "win32": Explorer answers, so the button names it.
  return NextResponse.json({
    supported,
    reason,
    platform: fileManagerPlatform(),
    // Opening a file with the desktop's default application is offered only to
    // a browser on this machine, never through a proxy from another computer.
    canOpenFile: supported && isLocalDesktopRequest(request),
  });
}

/**
 * `{ cwd }` opens the session workspace in the OS file manager; `{ reveal }`
 * shows a file or folder selected in its folder (a file row's menu);
 * `{ path, action: "open-file" }` opens a local file with its default app.
 */
export async function POST(request: Request) {
  try {
    const { supported, reason } = availabilityFor(request);
    if (!supported) {
      return NextResponse.json({ error: reason }, { status: 403 });
    }

    const body = await request.json() as { cwd?: unknown; reveal?: unknown; path?: unknown; action?: unknown };
    const openFile = body.action === "open-file";
    if (openFile) {
      if (!isLocalDesktopRequest(request)) {
        return NextResponse.json({ error: "remote" }, { status: 403 });
      }
      const requested = typeof body.path === "string" ? body.path.trim() : "";
      if (!requested || !isAbsolute(requested)) {
        return NextResponse.json({ error: "path-required" }, { status: 400 });
      }
      // Check the original path before normalization so `..` cannot hide a link traversal.
      const roots = await getAllowedFileRoots();
      const realTarget = resolveExistingPathWithinRoots(requested, roots);
      if (realTarget === null) {
        return NextResponse.json({ error: "access-denied" }, { status: 403 });
      }
      if (!(await stat(realTarget)).isFile()) {
        return NextResponse.json({ error: "not-a-file" }, { status: 400 });
      }
      await launchDefaultApplication(realTarget);
      return NextResponse.json({ opened: true });
    }

    const reveal = typeof body.reveal === "string" && body.reveal.trim() !== "";
    const requested = reveal ? body.reveal : body.cwd;
    if (typeof requested !== "string" || !requested.trim()) {
      return NextResponse.json({ error: "cwd-required" }, { status: 400 });
    }
    const target = resolve(requested);
    // Authorize before touching the path, so a location outside the allowed
    // roots answers 403 whether or not it exists.
    const roots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(target, roots)) {
      return NextResponse.json({ error: "access-denied" }, { status: 403 });
    }
    const isDirectory = (await stat(target)).isDirectory();
    if (!reveal && !isDirectory) {
      return NextResponse.json({ error: "not-a-directory" }, { status: 400 });
    }

    await launchFileManager(target, process.platform, process.env, reveal);
    return NextResponse.json({ opened: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
