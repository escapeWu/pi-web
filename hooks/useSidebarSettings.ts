import { useSyncExternalStore } from "react";
import { recentSessionsLimit } from "@/lib/recent-sessions-limit";

/**
 * This instance's "recent sessions per project" limit (Settings › Sidebar),
 * read from `/api/sidebar-settings`. Like the app icon and the upload limit it
 * belongs to the instance, so the value lives on the server; this module keeps
 * the last answer for the page and lets Settings publish a save to the sidebar
 * at once, without a reload.
 *
 * The server snapshot is the default, as for the other per-instance settings:
 * the tree renders the default until the first answer arrives.
 */
let limit: number | null = null;
let request: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

/** One shared in-flight GET; a changed value notifies the tree. */
export function loadSidebarSettings(): Promise<void> {
  if (request) return request;
  request = fetch("/api/sidebar-settings", { cache: "no-store" })
    .then((response) => (response.ok ? response.json() as Promise<{ recentSessions?: unknown }> : null))
    .then((data) => {
      const next = recentSessionsLimit(typeof data?.recentSessions === "number" ? data.recentSessions : null);
      if (next === limit) return;
      limit = next;
      notify();
    })
    .catch(() => {
      // Keep the last known value; the next mount asks again.
    })
    .finally(() => {
      request = null;
    });
  return request;
}

/** Settings saved a limit: the tree follows at once (the PUT already stored it). */
export function setSidebarRecentSessions(value: number): void {
  const next = recentSessionsLimit(value);
  if (next === limit) return;
  limit = next;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (limit === null) void loadSidebarSettings();
  return () => {
    listeners.delete(listener);
  };
}

export function useSidebarRecentSessions(): number {
  return useSyncExternalStore(subscribe, () => recentSessionsLimit(limit), () => recentSessionsLimit(null));
}
