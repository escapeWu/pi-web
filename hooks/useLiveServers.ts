"use client";

import { useCallback, useEffect, useState } from "react";
import type { LiveServerInfo, LiveServersResponse } from "@/lib/api-types";

/** Fired on `window` after a Go Live server starts or stops: everything showing one asks again. */
export const LIVE_CHANGED_EVENT = "pi-web:live-changed";

export function notifyLiveChanged(): void {
  window.dispatchEvent(new Event(LIVE_CHANGED_EVENT));
}

/** A server started or stopped elsewhere (another tab, a restart) shows up within this. */
const POLL_MS = 15_000;

/**
 * Every running Go Live server (`GET /api/live`), kept current while the page
 * is visible. The top bar's manager reads it so a preview that is still
 * reachable is never out of sight.
 */
export function useLiveServers() {
  const [servers, setServers] = useState<LiveServerInfo[]>([]);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/live", { cache: "no-store", signal });
      if (!response.ok) return;
      const body = await response.json() as LiveServersResponse;
      if (signal?.aborted) return;
      setServers(body.servers);
      setNow(Date.now());
    } catch {
      /* the next poll */
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") void refresh(controller.signal);
    };
    refreshIfVisible();
    const timer = setInterval(refreshIfVisible, POLL_MS);
    document.addEventListener("visibilitychange", refreshIfVisible);
    window.addEventListener(LIVE_CHANGED_EVENT, refreshIfVisible);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
      window.removeEventListener(LIVE_CHANGED_EVENT, refreshIfVisible);
    };
  }, [refresh]);

  const stop = useCallback(async (body: { root: string } | { all: true }) => {
    try {
      await fetch("/api/live", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } finally {
      notifyLiveChanged();
    }
  }, []);

  return {
    servers,
    now,
    stopServer: useCallback((root: string) => stop({ root }), [stop]),
    stopAll: useCallback(() => stop({ all: true }), [stop]),
  };
}
