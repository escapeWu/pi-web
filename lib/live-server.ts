import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { createReadStream, watch, type FSWatcher } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isLiveSharePrefix, liveSharePrefix } from "./live-share-path";
import { isLoopbackHost } from "./open-in-file-manager";

/**
 * "Go Live" for an HTML file: a static server on 127.0.0.1 rooted at the file's
 * folder, so the page's relative CSS / JS / images load from a real address
 * (`http://localhost:<port>/…`) instead of a `srcDoc` that has none. HTML
 * responses get a small script that reloads the page when a file under the
 * root changes.
 */

export interface LiveServer {
  /** The served folder, symlinks resolved. */
  root: string;
  port: number;
  /** `http://localhost:<port>` */
  origin: string;
  /** Names this server in `/api/live/p/<token>/…` for a browser on another machine. */
  token: string;
}

interface LiveRecord extends LiveServer {
  server: http.Server;
  watcher: FSWatcher | null;
  clients: Set<http.ServerResponse>;
  heartbeat: ReturnType<typeof setInterval>;
  startedAt: number;
  lastActivity: number;
  /** The HTML file the preview was last started from, relative to `root` with `/`; what the manager opens. */
  entry: string | null;
}

/** What the manager (components/LiveServersButton.tsx) knows about one running server. */
export interface LiveServerSummary extends LiveServer {
  entry: string | null;
  startedAt: number;
  lastActivity: number;
  /** Pages listening for reloads right now. */
  clients: number;
  /** The latest time it stops, whatever happens: `LIVE_MAX_AGE_MS` after it started. */
  expiresAt: number;
}

declare global {
  var __piWebLiveServers: Map<string, LiveRecord> | undefined;
}

/** Oldest server is stopped when a new one would exceed this. */
export const LIVE_SERVER_LIMIT = 8;
export const LIVE_EVENTS_PATH = "/__live";
/** A server nobody has asked anything, with no page listening, is stopped after this. */
export const LIVE_IDLE_MS = 30 * 60_000;
/**
 * A server is stopped this long after it started, page open or not: a tab left
 * on a shared link keeps its reload stream connected, so idling alone never
 * ends it.
 */
export const LIVE_MAX_AGE_MS = 8 * 3_600_000;
/** Pi Web's reverse proxy tells the server where it is mounted with this header. */
export const LIVE_PREFIX_HEADER = "x-live-prefix";

const RELOAD_DEBOUNCE_MS = 80;
const HEARTBEAT_MS = 25_000;
function reloadScript(eventsPath: string): string {
  return `<script>(function(){try{var s=new EventSource(${JSON.stringify(eventsPath)});s.onmessage=function(){location.reload()}}catch(e){}})()</script>`;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
};

export function liveContentType(file: string): string {
  return MIME_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** Puts the reload script before `</body>`, or at the end without one. */
export function injectReloadScript(html: string, eventsPath = LIVE_EVENTS_PATH): string {
  const script = reloadScript(eventsPath);
  const closing = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
  return closing === -1
    ? html + script
    : html.slice(0, closing) + script + html.slice(closing);
}

/** The folder a request path names, or null for anything that could leave the root. */
export function resolveLiveTarget(root: string, requestPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const segments = decoded.split("/").filter(Boolean);
  // Dot segments climb out; dot files (.git, .env) are not part of a site.
  if (segments.some((segment) => segment.startsWith("."))) return null;
  return path.join(root, ...segments);
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function reply(res: http.ServerResponse, status: number, message: string): void {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(message);
}

function parseRange(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start: number;
  let end: number;
  if (!match[1]) {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  return start <= end && start < size ? { start, end } : null;
}

async function serveFile(
  record: LiveRecord,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  requestPath: string,
  eventsPath: string,
): Promise<void> {
  const joined = resolveLiveTarget(record.root, requestPath);
  if (!joined) return reply(res, 404, "Not found");

  let target: string;
  let info;
  try {
    target = await realpath(joined);
    info = await stat(target);
    if (info.isDirectory()) {
      target = await realpath(path.join(target, "index.html"));
      info = await stat(target);
    }
  } catch {
    return reply(res, 404, "Not found");
  }
  // A link inside the folder that leads out of it is not served.
  if (!info.isFile() || !isInside(record.root, target)) return reply(res, 404, "Not found");

  const type = liveContentType(target);
  const headers: http.OutgoingHttpHeaders = { "Content-Type": type, "Cache-Control": "no-store" };

  if (type.startsWith("text/html")) {
    const body = Buffer.from(injectReloadScript(await readFile(target, "utf8"), eventsPath), "utf8");
    res.writeHead(200, { ...headers, "Content-Length": body.length });
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }

  headers["Accept-Ranges"] = "bytes";
  const rangeHeader = req.headers.range;
  const range = rangeHeader ? parseRange(rangeHeader, info.size) : null;
  if (rangeHeader && !range) {
    res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
    res.end();
    return;
  }
  if (range) {
    res.writeHead(206, {
      ...headers,
      "Content-Range": `bytes ${range.start}-${range.end}/${info.size}`,
      "Content-Length": range.end - range.start + 1,
    });
  } else {
    res.writeHead(200, { ...headers, "Content-Length": info.size });
  }
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(target, range ?? undefined);
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

function handleRequest(record: LiveRecord, req: http.IncomingMessage, res: http.ServerResponse): void {
  // A page on another site can aim a rebound hostname at this port; only the
  // loopback names the browser was given are answered.
  if (!isLoopbackHost(req.headers.host)) return reply(res, 403, "Forbidden");
  record.lastActivity = Date.now();
  if (req.method !== "GET" && req.method !== "HEAD") return reply(res, 405, "Method not allowed");

  let pathname: string;
  try {
    pathname = new URL(req.url ?? "/", record.origin).pathname;
  } catch {
    return reply(res, 400, "Bad request");
  }

  if (pathname === LIVE_EVENTS_PATH) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    record.clients.add(res);
    res.on("close", () => record.clients.delete(res));
    return;
  }

  // Behind Pi Web's reverse proxy the page lives under /api/live/p/<token>, so
  // the reload script must name the events stream there, not at the root.
  const mounted = req.headers[LIVE_PREFIX_HEADER];
  const eventsPath = typeof mounted === "string" && isLiveSharePrefix(mounted)
    ? `${mounted}${LIVE_EVENTS_PATH}`
    : LIVE_EVENTS_PATH;

  serveFile(record, req, res, pathname, eventsPath).catch(() => {
    if (!res.headersSent) reply(res, 500, "Server error");
    else res.destroy();
  });
}

function startWatcher(record: LiveRecord): FSWatcher | null {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onChange = (_event: string, name: string | Buffer | null) => {
    const changed = name?.toString() ?? "";
    if (changed.split(/[\\/]/).some((segment) => segment === "node_modules" || segment === ".git")) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      for (const client of record.clients) client.write("data: reload\n\n");
    }, RELOAD_DEBOUNCE_MS);
  };
  try {
    return watch(record.root, { recursive: true }, onChange).on("error", () => {});
  } catch {
    // Recursive watching is missing on some Linux Node builds: the top folder only.
    try {
      return watch(record.root, onChange).on("error", () => {});
    } catch {
      return null;
    }
  }
}

function registry(): Map<string, LiveRecord> {
  if (!globalThis.__piWebLiveServers) globalThis.__piWebLiveServers = new Map();
  return globalThis.__piWebLiveServers;
}

function publicView(record: LiveRecord): LiveServer {
  return { root: record.root, port: record.port, origin: record.origin, token: record.token };
}

function close(record: LiveRecord): void {
  clearInterval(record.heartbeat);
  record.watcher?.close();
  for (const client of record.clients) client.end();
  record.clients.clear();
  record.server.close();
  record.server.closeAllConnections();
}

/**
 * Stops every server that is past LIVE_MAX_AGE_MS, or that nobody has used for
 * LIVE_IDLE_MS and has no page open on. Returns how many it stopped.
 */
export function reapExpiredLiveServers(now = Date.now()): number {
  let stopped = 0;
  for (const [root, record] of registry()) {
    const idle = record.clients.size === 0 && now - record.lastActivity > LIVE_IDLE_MS;
    if (idle || now - record.startedAt > LIVE_MAX_AGE_MS) {
      close(record);
      registry().delete(root);
      stopped += 1;
    }
  }
  return stopped;
}

/** The running server a share token names, or null. Constant-time per candidate. */
export function findLiveServerByToken(token: string): LiveServer | null {
  const wanted = Buffer.from(token);
  for (const record of registry().values()) {
    const candidate = Buffer.from(record.token);
    if (candidate.length === wanted.length && timingSafeEqual(candidate, wanted)) return publicView(record);
  }
  return null;
}

/** Every running server, oldest first, once the expired ones are gone. */
export function listLiveServers(now = Date.now()): LiveServerSummary[] {
  reapExpiredLiveServers(now);
  return [...registry().values()].map((record) => ({
    ...publicView(record),
    entry: record.entry,
    startedAt: record.startedAt,
    lastActivity: record.lastActivity,
    clients: record.clients.size,
    expiresAt: record.startedAt + LIVE_MAX_AGE_MS,
  }));
}

/** The server for a folder, if one is running. */
export async function findLiveServer(dir: string): Promise<LiveServer | null> {
  const record = registry().get(await realpath(dir));
  return record ? publicView(record) : null;
}

/** `file` as the manager opens it: relative to the folder, `/`-separated; null when it is not inside. */
function entryWithin(root: string, file: string | undefined): string | null {
  if (!file) return null;
  const relative = path.relative(root, file);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative.split(path.sep).join("/") : null;
}

/**
 * Starts a server for the folder, or returns the one already running. `entry`
 * is the HTML file asked for: the manager opens the latest one.
 */
export async function startLiveServer(dir: string, entry?: string): Promise<LiveServer> {
  const root = await realpath(dir);
  const running = registry().get(root);
  if (running) {
    running.entry = entryWithin(root, entry) ?? running.entry;
    return publicView(running);
  }

  while (registry().size >= LIVE_SERVER_LIMIT) {
    const [oldestRoot, oldest] = registry().entries().next().value!;
    close(oldest);
    registry().delete(oldestRoot);
  }

  const server = http.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as { port: number };
  const record: LiveRecord = {
    root,
    port,
    origin: `http://localhost:${port}`,
    token: randomBytes(16).toString("base64url"),
    startedAt: Date.now(),
    lastActivity: Date.now(),
    entry: entryWithin(root, entry),
    server,
    watcher: null,
    clients: new Set(),
    heartbeat: setInterval(() => {
      for (const client of record.clients) client.write(": ping\n\n");
      reapExpiredLiveServers();
    }, HEARTBEAT_MS),
  };
  // A live preview never keeps the process alive.
  server.unref();
  record.heartbeat.unref();
  server.on("request", (req, res) => handleRequest(record, req, res));
  server.on("error", () => {});
  record.watcher = startWatcher(record);
  registry().set(root, record);
  return publicView(record);
}

/**
 * Stops the folder's server; false when none was running. A folder that has
 * been deleted since still names its server by the path it was started under.
 */
export async function stopLiveServer(dir: string): Promise<boolean> {
  const root = await realpath(dir).catch(() => dir);
  const record = registry().get(root);
  if (!record) return false;
  close(record);
  registry().delete(root);
  return true;
}

/** Stops every server; returns how many ran. */
export function stopAllLiveServers(): number {
  const records = [...registry().values()];
  for (const record of records) close(record);
  registry().clear();
  return records.length;
}

/** The address of `file` (inside the server's folder) on its server. */
export function liveFileUrl(server: LiveServer, file: string): string {
  const relative = path.relative(server.root, file).split(path.sep).map(encodeURIComponent).join("/");
  return `${server.origin}/${relative}`;
}

/** The address of `file` through Pi Web (`/api/live/p/<token>/…`), for a browser that is not on this machine. */
export function liveShareFileUrl(server: LiveServer, file: string): string {
  const relative = path.relative(server.root, file).split(path.sep).map(encodeURIComponent).join("/");
  return `${liveSharePrefix(server.token)}/${relative}`;
}
