"use client";

import { useEffect, useState } from "react";
import type { PanelEntry } from "@/lib/web-plugins";

const NO_ENTRIES: readonly PanelEntry[] = [];

function readEntries(body: { entries?: unknown }): PanelEntry[] {
  if (!Array.isArray(body.entries)) return [];
  return body.entries.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { id, title, description, command } = item as Record<string, unknown>;
    if (typeof id !== "string" || typeof title !== "string" || typeof command !== "string") return [];
    return [{ id, title, command, ...(typeof description === "string" && description ? { description } : {}) }];
  });
}

/**
 * What the session's extensions list on the right panel's start page (`GET /api/web-plugins`,
 * ADR 0008). Read each time the page shows (`active`), since a reload or a new extension can
 * change it; falls back to recalled or global extension entries on fresh/idle sessions.
 */
export function usePanelEntries(sessionId: string | undefined, cwd: string | undefined, active: boolean): readonly PanelEntry[] {
  const [loaded, setLoaded] = useState<{ key: string; entries: readonly PanelEntry[] } | null>(null);
  const key = `${sessionId ?? ""}\u0000${cwd ?? ""}`;
  useEffect(() => {
    if (!active) return;
    const requestKey = `${sessionId ?? ""}\u0000${cwd ?? ""}`;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (sessionId) params.set("session", sessionId);
    if (cwd) params.set("cwd", cwd);
    const query = params.toString();
    fetch(query ? `/api/web-plugins?${query}` : "/api/web-plugins", { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<{ entries?: unknown }> : { entries: [] })
      .then((body) => setLoaded({ key: requestKey, entries: readEntries(body) }))
      .catch(() => {});
    return () => controller.abort();
  }, [active, cwd, sessionId]);
  return loaded && loaded.key === key ? loaded.entries : NO_ENTRIES;
}
