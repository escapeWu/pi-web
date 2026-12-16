// Workspaces: the ordered list of directories the sidebar shows, kept in
// pi-web's own state (`lib/workspaces.ts`, `pi-web-workspaces.json` in the
// agent dir). A workspace binds one canonical directory (`root`, its identity
// `projectKey`); deleting it removes the entry only, never the directory or
// its sessions, whose sessions then fall into the sidebar's ungrouped bucket.
// Client-safe: no Node imports, so the sidebar can normalize responses.

export const WORKSPACES_STATE_VERSION = 1;
/** Most workspaces the list holds. */
export const MAX_WORKSPACES = 200;
/** Longest path or key a request or the file may carry. */
const MAX_PATH_LENGTH = 4096;

export interface Workspace {
  /** Stable identity of its directory (projectIdentityKey of root). */
  projectKey: string;
  /** Canonical directory path (realpath); never rewritten afterwards. */
  root: string;
  /** Epoch ms the workspace was added. */
  addedAt: number;
}

export interface WorkspacesState {
  version: 1;
  /** Monotonic, bumped by the server on every changing write. */
  revision: number;
  /** projectKey of the default workspace; never removable. Empty while none. */
  defaultKey: string;
  /** Ordered, top first. */
  workspaces: Workspace[];
}

export type WorkspacesRequest =
  /** Bind an existing directory; the server canonicalizes and resolves it. */
  | { action: "add"; path: string }
  /** Unbind only: the directory and its sessions stay. */
  | { action: "remove"; projectKey: string };

export interface WorkspacesResponse { state: WorkspacesState }

/** Why `POST /api/workspaces` refused; `error` is English diagnostic text. */
export type WorkspacesRefusalReason =
  | "request-denied"
  | "content-type"
  | "invalid-request"
  | "default-workspace"
  | "full"
  | "locked"
  | "internal";
export interface WorkspacesErrorResponse { error: string; reason: WorkspacesRefusalReason }

export function emptyWorkspacesState(): WorkspacesState {
  return { version: WORKSPACES_STATE_VERSION, revision: 0, defaultKey: "", workspaces: [] };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStateString(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= MAX_PATH_LENGTH
    && value !== "__proto__";
}

function parseWorkspace(value: unknown): Workspace | null {
  if (!isPlainObject(value)) return null;
  const { projectKey, root, addedAt } = value;
  if (!isStateString(projectKey) || !isStateString(root)) return null;
  if (typeof addedAt !== "number" || !Number.isFinite(addedAt) || addedAt < 0) return null;
  return { projectKey, root, addedAt };
}

/** The state a stored file or a response carries, or null when it is not one. */
export function normalizeWorkspacesState(value: unknown): WorkspacesState | null {
  if (!isPlainObject(value)) return null;
  if (value.version !== WORKSPACES_STATE_VERSION) return null;
  const revision = typeof value.revision === "number" && Number.isFinite(value.revision) && value.revision >= 0
    ? Math.floor(value.revision)
    : null;
  if (revision === null) return null;
  if (value.defaultKey !== undefined && value.defaultKey !== "" && !isStateString(value.defaultKey)) return null;
  if (!Array.isArray(value.workspaces)) return null;
  const workspaces: Workspace[] = [];
  const seen = new Set<string>();
  for (const raw of value.workspaces) {
    const entry = parseWorkspace(raw);
    if (!entry) continue;
    if (seen.has(entry.projectKey)) continue;
    seen.add(entry.projectKey);
    workspaces.push(entry);
  }
  return {
    version: WORKSPACES_STATE_VERSION,
    revision,
    defaultKey: typeof value.defaultKey === "string" ? value.defaultKey : "",
    workspaces,
  };
}

export function parseWorkspacesRequest(body: unknown): { ok: true; request: WorkspacesRequest } | { ok: false; error: string } {
  if (!isPlainObject(body)) return { ok: false, error: "Expected a JSON object" };
  if (body.action === "add") {
    if (typeof body.path !== "string" || body.path.trim() === "" || body.path.length > MAX_PATH_LENGTH) {
      return { ok: false, error: "action \"add\" needs a directory path" };
    }
    return { ok: true, request: { action: "add", path: body.path } };
  }
  if (body.action === "remove") {
    if (!isStateString(body.projectKey)) return { ok: false, error: "action \"remove\" needs a projectKey" };
    return { ok: true, request: { action: "remove", projectKey: body.projectKey } };
  }
  return { ok: false, error: "action must be \"add\" or \"remove\"" };
}
