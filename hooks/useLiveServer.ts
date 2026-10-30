"use client";

import { useCallback, useEffect, useState } from "react";
import { LIVE_CHANGED_EVENT, notifyLiveChanged } from "./useLiveServers";

interface LiveState {
  /** The probe answered: Go Live is offered. */
  supported: boolean;
  /** The file's address on its live server, while one runs. */
  url: string | null;
  /** The browser is not on Pi Web's machine: `url` is a link-protected path on Pi Web itself. */
  remote: boolean;
  busy: boolean;
  error: string | null;
}

const IDLE: LiveState = { supported: false, url: null, remote: false, busy: false, error: null };

async function request(method: "GET" | "POST" | "DELETE", filePath: string): Promise<Record<string, unknown>> {
  const response = method === "GET"
    ? await fetch(`/api/live?path=${encodeURIComponent(filePath)}`)
    : await fetch("/api/live", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: filePath }),
      });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `HTTP ${response.status}`);
  return body;
}

/** Go Live for an HTML file (`/api/live`): resumes a server that is already running. */
export function useLiveServer(filePath: string, enabled: boolean) {
  const [state, setState] = useState<LiveState>(IDLE);

  useEffect(() => {
    setState(IDLE);
    if (!enabled) return;
    let cancelled = false;
    const probe = () => {
      request("GET", filePath)
        .then((body) => {
          if (cancelled) return;
          setState({ ...IDLE, supported: body.supported === true, remote: body.remote === true, url: typeof body.url === "string" ? body.url : null });
        })
        .catch(() => {});
    };
    probe();
    // The top bar's manager can stop this file's server from anywhere.
    window.addEventListener(LIVE_CHANGED_EVENT, probe);
    return () => {
      cancelled = true;
      window.removeEventListener(LIVE_CHANGED_EVENT, probe);
    };
  }, [filePath, enabled]);

  const start = useCallback(async (): Promise<string | null> => {
    setState((current) => ({ ...current, busy: true, error: null }));
    try {
      const body = await request("POST", filePath);
      const url = typeof body.url === "string" ? body.url : null;
      setState({ ...IDLE, supported: true, remote: body.remote === true, url });
      notifyLiveChanged();
      return url;
    } catch (error) {
      setState((current) => ({ ...current, busy: false, error: error instanceof Error ? error.message : String(error) }));
      return null;
    }
  }, [filePath]);

  const stop = useCallback(async () => {
    setState((current) => ({ ...current, busy: true, error: null }));
    try {
      await request("DELETE", filePath);
      setState((current) => ({ ...IDLE, supported: true, remote: current.remote }));
      notifyLiveChanged();
    } catch (error) {
      setState((current) => ({ ...current, busy: false, error: error instanceof Error ? error.message : String(error) }));
    }
  }, [filePath]);

  return { ...state, start, stop };
}
