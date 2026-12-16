"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  emptyWorkspacesState,
  normalizeWorkspacesState,
  type WorkspacesRequest,
  type WorkspacesState,
} from "@/lib/workspaces-shared";
import { errorMessage } from "@/lib/errors";

const WORKSPACES_URL = "/api/workspaces";
export const WORKSPACES_REVISION_STORAGE_KEY = "pi-web:workspaces-revision";

function broadcastWorkspacesRevision(revision: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(WORKSPACES_REVISION_STORAGE_KEY, String(revision));
  } catch {
    // Persistence / cross-tab broadcast is best-effort.
  }
}

export interface WorkspacesApi {
  state: WorkspacesState;
  /** True after the first GET settled (success or failure). */
  loaded: boolean;
  /** Last request error (cleared on the next success). */
  error: string | null;
  /** GET /api/workspaces; a response older than a later read or write is ignored. */
  refresh(): Promise<void>;
  /** Revision from /api/agent/running or storage: refreshes when it differs and no write is in flight. */
  noteRevision(revision: number | null | undefined): void;
  /** POSTs one change; the server's state replaces the local one. Resolves to whether it was accepted. */
  apply(request: WorkspacesRequest): Promise<boolean>;
}

async function responseError(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string") {
      return (data as { error: string }).error;
    }
  } catch {
    // Not JSON: fall back to the status.
  }
  return `HTTP ${response.status}`;
}

async function readState(response: Response): Promise<WorkspacesState> {
  if (!response.ok) throw new Error(await responseError(response));
  const data: unknown = await response.json();
  const state = data && typeof data === "object" ? normalizeWorkspacesState((data as { state?: unknown }).state) : null;
  if (!state) throw new Error("Invalid workspaces response");
  return state;
}

/**
 * The sidebar's workspace list (`/api/workspaces`). The server owns the list
 * (it resolves each directory and creates the default workspace on first
 * read), so writes run one at a time in call order and every answer replaces
 * the local state.
 */
export function useWorkspaces(): WorkspacesApi {
  const [state, setState] = useState<WorkspacesState>(emptyWorkspacesState);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stateRef = useRef<WorkspacesState>(state);
  const writeChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingRef = useRef(0);
  // Bumped by every GET and every adopted write response: older GETs are stale.
  const loadIdRef = useRef(0);
  const refreshInFlightRef = useRef<number | null>(null);

  const adopt = useCallback((next: WorkspacesState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const load = useCallback(async (keepError: boolean) => {
    const loadId = ++loadIdRef.current;
    refreshInFlightRef.current = loadId;
    try {
      const response = await fetch(WORKSPACES_URL, { cache: "no-store" });
      const next = await readState(response);
      if (loadId !== loadIdRef.current) return;
      adopt(next);
      if (!keepError) setError(null);
      setLoaded(true);
    } catch (err) {
      if (loadId !== loadIdRef.current) return;
      setError(errorMessage(err));
      setLoaded(true);
    } finally {
      if (refreshInFlightRef.current === loadId) refreshInFlightRef.current = null;
    }
  }, [adopt]);

  const refresh = useCallback(() => load(false), [load]);

  const noteRevision = useCallback((revision: number | null | undefined) => {
    if (typeof revision !== "number" || !Number.isFinite(revision)) return;
    if (pendingRef.current > 0) return;
    if (revision === stateRef.current.revision) return;
    if (refreshInFlightRef.current !== null && refreshInFlightRef.current === loadIdRef.current) return;
    void refresh();
  }, [refresh]);

  const apply = useCallback((request: WorkspacesRequest): Promise<boolean> => {
    pendingRef.current++;
    const run = async (): Promise<boolean> => {
      let ok = false;
      try {
        const response = await fetch(WORKSPACES_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          cache: "no-store",
        });
        const next = await readState(response);
        // Any GET started before this response may predate the write.
        loadIdRef.current++;
        adopt(next);
        broadcastWorkspacesRevision(next.revision);
        setError(null);
        setLoaded(true);
        ok = true;
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        pendingRef.current = Math.max(0, pendingRef.current - 1);
      }
      // Roll back to what the server really holds (the request may or may not have landed).
      if (!ok) await load(true);
      return ok;
    };

    const result = writeChainRef.current.then(run, run);
    writeChainRef.current = result;
    return result;
  }, [adopt, load]);

  useEffect(() => {
    void refresh();
    const onStorage = (event: StorageEvent) => {
      if (event.key === null) {
        if (pendingRef.current === 0) void refresh();
        return;
      }
      if (event.key !== WORKSPACES_REVISION_STORAGE_KEY || event.newValue === null) return;
      const parsed = Number(event.newValue);
      if (Number.isInteger(parsed) && parsed >= 0) noteRevision(parsed);
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible" && pendingRef.current === 0) {
        void refresh();
      }
    };
    const hasWindowListeners = typeof window !== "undefined" && typeof window.addEventListener === "function";
    const hasDocumentListeners = typeof document !== "undefined" && typeof document.addEventListener === "function";
    if (hasWindowListeners) window.addEventListener("storage", onStorage);
    if (hasDocumentListeners) document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      if (hasWindowListeners && typeof window.removeEventListener === "function") {
        window.removeEventListener("storage", onStorage);
      }
      if (hasDocumentListeners && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [noteRevision, refresh]);

  return useMemo(
    () => ({ state, loaded, error, refresh, noteRevision, apply }),
    [state, loaded, error, refresh, noteRevision, apply],
  );
}
