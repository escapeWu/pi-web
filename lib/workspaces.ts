import { mkdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { errorCode, errorMessage } from "./errors";
import { serializeByKey } from "./key-serializer";
import { projectIdentityKey } from "./project-identity";
import { readRegularFileText } from "./regular-file";
import { runtimeHome } from "./runtime-home";
import { resolveProject } from "./worktree";
import {
  emptyWorkspacesState,
  MAX_WORKSPACES,
  normalizeWorkspacesState,
  WORKSPACES_STATE_VERSION,
  type Workspace,
  type WorkspacesRequest,
  type WorkspacesState,
} from "./workspaces-shared";

// The sidebar's workspaces (`lib/workspaces-shared.ts` has the rules) in
// `pi-web-workspaces.json` beside pi's own files. It holds what the user
// chose, so it is never rebuilt: writes are serialized in-process, locked
// against other processes, replaced atomically, and a file that cannot be
// parsed is set aside, never overwritten. The default workspace
// (`~/workspace/default`) is created on the first read when missing; deleting
// a workspace removes its entry only — the directory and its sessions stay.

const MAX_BYTES = 1024 * 1024;
const KNOWN_KEYS = new Set(["version", "revision", "defaultKey", "workspaces", "__proto__"]);

// Route handlers are bundled separately and hot reload re-evaluates modules; globalThis keeps one queue per process.
const QUEUE_KEY: symbol = Symbol.for("pi-web:workspaces-write-queue");

const LOCK_OPTIONS = {
  realpath: false,
  stale: 10_000,
  retries: { retries: 10, factor: 2, minTimeout: 25, maxTimeout: 500 },
  onCompromised: (error: Error) => {
    console.warn(`[pi-web] the workspaces lock was compromised: ${error.message}`);
  },
};

/** Another process held the file's lock for longer than the retries wait. */
export class WorkspacesLockedError extends Error {
  constructor(message = "Another process holds the workspaces lock") {
    super(message);
    this.name = "WorkspacesLockedError";
  }
}

/** A refused request the route answers with its own status. */
export class WorkspacesRefusalError extends Error {
  constructor(
    readonly reason: "invalid-request" | "default-workspace" | "full",
    message: string,
  ) {
    super(message);
    this.name = "WorkspacesRefusalError";
  }
}

interface RevisionCache {
  /** The highest revision seen per path, so a reset after a corrupt or removed file still moves forward. */
  revisions: Map<string, number>;
}

declare global {
  var __piWebWorkspacesCache: RevisionCache | undefined;
}

function revisions(): Map<string, number> {
  return (globalThis.__piWebWorkspacesCache ??= { revisions: new Map() }).revisions;
}

function noteRevision(path: string, revision: number): void {
  const map = revisions();
  if (revision > (map.get(path) ?? -1)) map.set(path, revision);
}

export function getWorkspacesStatePath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-workspaces.json");
}

/** `~/workspace/default`: the folder the default workspace binds. */
export function defaultWorkspaceDir(home = runtimeHome()): string {
  return join(home, "workspace", "default");
}

/** Never throws; missing/corrupt → empty (does not rewrite on read). */
function loadState(path: string): WorkspacesState {
  try {
    statSync(path);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return emptyWorkspacesState();
    throw error;
  }
  const text = readRegularFileText(path, MAX_BYTES);
  if (text === undefined) return emptyWorkspacesState();
  try {
    const state = normalizeWorkspacesState(JSON.parse(text));
    if (state) {
      noteRevision(path, state.revision);
      return state;
    }
  } catch {
    // Not JSON either: handled below.
  }
  console.warn(`[pi-web] ${path} is not valid workspace state; reading it as empty until the next change sets it aside`);
  return emptyWorkspacesState();
}

function backUpCorruptFile(path: string): void {
  const backup = `${path}.corrupt-${Date.now()}`;
  try {
    renameSync(path, backup);
    console.warn(`[pi-web] ${path} could not be parsed; moved it to ${backup} and started from an empty workspace list`);
  } catch (error) {
    console.warn(`[pi-web] ${path} could not be parsed and could not be moved aside (${errorMessage(error)}); starting from an empty workspace list`);
  }
}

function normalizeUserPath(candidate: string): string {
  const trimmed = candidate.trim();
  const home = runtimeHome();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return resolve(home, trimmed.slice(2));
  return isAbsolute(trimmed) ? trimmed : resolve(trimmed);
}

/** The canonical root and identity a picked directory binds. */
async function resolveWorkspace(candidate: string): Promise<{ root: string; projectKey: string }> {
  const normalized = normalizeUserPath(candidate);
  let stats;
  try {
    stats = statSync(normalized);
  } catch {
    throw new WorkspacesRefusalError("invalid-request", `Directory does not exist: ${candidate}`);
  }
  if (!stats.isDirectory()) throw new WorkspacesRefusalError("invalid-request", `Path is not a directory: ${candidate}`);
  const real = realpathSync(normalized);
  const project = await resolveProject(real);
  const root = project.projectRoot;
  return { root, projectKey: projectIdentityKey(root) };
}

/** The default workspace's entry, created (with its directory) when the state lacks it. */
async function withDefaultWorkspace(state: WorkspacesState, home?: string): Promise<{ state: WorkspacesState; changed: boolean }> {
  if (state.defaultKey !== "" && state.workspaces.some((workspace) => workspace.projectKey === state.defaultKey)) {
    return { state, changed: false };
  }
  const dir = defaultWorkspaceDir(home);
  mkdirSync(dir, { recursive: true });
  const resolved = await resolveWorkspace(dir);
  const existing = state.workspaces.find((workspace) => workspace.projectKey === resolved.projectKey);
  const workspaces = existing
    ? state.workspaces
    : [{ projectKey: resolved.projectKey, root: resolved.root, addedAt: Date.now() }, ...state.workspaces];
  return { state: { ...state, defaultKey: resolved.projectKey, workspaces }, changed: true };
}

/**
 * Reads the file under the lock, applies `edit` (which may resolve a path
 * against the filesystem), and replaces the file when it changed something,
 * with the revision bumped. Unknown top-level fields of a valid file are kept
 * for a newer build.
 */
function editState(
  path: string,
  edit: (state: WorkspacesState) => Promise<{ state: WorkspacesState; changed: boolean }>,
): Promise<WorkspacesState> {
  return serializeByKey(QUEUE_KEY, path, async () => {
    mkdirSync(dirname(path), { recursive: true });
    let release: () => Promise<void>;
    try {
      release = await lockfile.lock(path, LOCK_OPTIONS);
    } catch (error) {
      if (errorCode(error) === "ELOCKED") throw new WorkspacesLockedError();
      throw error;
    }
    try {
      const lastRevision = revisions().get(path) ?? 0;
      const text = readRegularFileText(path, MAX_BYTES);
      let state: WorkspacesState;
      const extras: Record<string, unknown> = {};
      let reset = false;
      if (text === undefined) {
        state = { ...emptyWorkspacesState(), revision: lastRevision };
      } else {
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          raw = null;
        }
        const parsed = normalizeWorkspacesState(raw);
        if (parsed) {
          state = parsed;
          for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
            if (!KNOWN_KEYS.has(key)) extras[key] = value;
          }
        } else {
          backUpCorruptFile(path);
          state = { ...emptyWorkspacesState(), revision: lastRevision + 1 };
          reset = true;
        }
      }
      const result = await edit(state);
      if (!result.changed && !reset) return structuredClone(state);
      const next: WorkspacesState = {
        ...result.state,
        version: WORKSPACES_STATE_VERSION,
        revision: state.revision + (result.changed ? 1 : 0),
      };
      const document = {
        version: next.version,
        revision: next.revision,
        defaultKey: next.defaultKey,
        workspaces: next.workspaces,
        ...extras,
      };
      writePrivateFileAtomicSync(path, JSON.stringify(document, null, 2) + "\n");
      noteRevision(path, next.revision);
      return structuredClone(next);
    } finally {
      try {
        await release();
      } catch {
        // A compromised lock was already reported through onCompromised.
      }
    }
  });
}

/**
 * The workspace list, creating `~/workspace/default` and its entry on first
 * read. Never throws: an unreadable store reads as empty.
 */
export async function readWorkspacesState(path?: string, home?: string): Promise<WorkspacesState> {
  let target: string;
  try {
    target = path ?? getWorkspacesStatePath();
  } catch (error) {
    console.warn(`[pi-web] could not locate the workspace state: ${errorMessage(error)}`);
    return emptyWorkspacesState();
  }
  try {
    const state = loadState(target);
    if (state.defaultKey !== "" && state.workspaces.some((workspace) => workspace.projectKey === state.defaultKey)) {
      return state;
    }
    return await editState(target, (current) => withDefaultWorkspace(current, home));
  } catch (error) {
    console.warn(`[pi-web] could not read the workspace state: ${errorMessage(error)}`);
    return emptyWorkspacesState();
  }
}

/** Adds or removes a workspace; answers with the state after the change. */
export async function updateWorkspacesState(
  request: WorkspacesRequest,
  path?: string,
  home?: string,
): Promise<WorkspacesState> {
  const target = path ?? getWorkspacesStatePath();
  if (request.action === "add") {
    // Resolved before the lock: stat, realpath and the git lookup may take a moment.
    const resolved = await resolveWorkspace(request.path);
    return editState(target, async (state) => {
      const ensured = await withDefaultWorkspace(state, home);
      const base = ensured.state;
      if (base.workspaces.some((workspace) => workspace.projectKey === resolved.projectKey)) {
        return { state: base, changed: ensured.changed };
      }
      if (base.workspaces.length >= MAX_WORKSPACES) {
        throw new WorkspacesRefusalError("full", `No room for another workspace (at most ${MAX_WORKSPACES})`);
      }
      const entry: Workspace = { ...resolved, addedAt: Date.now() };
      return { state: { ...base, workspaces: [...base.workspaces, entry] }, changed: true };
    });
  }
  return editState(target, async (state) => {
    const ensured = await withDefaultWorkspace(state, home);
    const base = ensured.state;
    if (request.projectKey === base.defaultKey) {
      throw new WorkspacesRefusalError("default-workspace", "The default workspace cannot be removed");
    }
    if (!base.workspaces.some((workspace) => workspace.projectKey === request.projectKey)) {
      return { state: base, changed: ensured.changed };
    }
    return {
      state: { ...base, workspaces: base.workspaces.filter((workspace) => workspace.projectKey !== request.projectKey) },
      changed: true,
    };
  });
}

/** Cheap enough for the running poll: one stat/read; null on an unexpected error. */
export function getWorkspacesRevision(path?: string): number | null {
  try {
    return loadState(path ?? getWorkspacesStatePath()).revision;
  } catch {
    return null;
  }
}

export function resetWorkspacesCacheForTests(): void {
  globalThis.__piWebWorkspacesCache = undefined;
}
