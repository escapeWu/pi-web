"use client";

import { useCallback, useEffect, useState } from "react";

interface LiveState {
  /** Go Live can run here: Pi Web and the browser share a machine. */
  supported: boolean;
  /** The file's address on its live server, while one runs. */
  url: string | null;
  busy: boolean;
  error: string | null;
}

const IDLE: LiveState = { supported: false, url: null, busy: false, error: null };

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
    request("GET", filePath)
      .then((body) => {
        if (cancelled) return;
        setState({ ...IDLE, supported: body.supported === true, url: typeof body.url === "string" ? body.url : null });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [filePath, enabled]);

  const start = useCallback(async (): Promise<string | null> => {
    setState((current) => ({ ...current, busy: true, error: null }));
    try {
      const body = await request("POST", filePath);
      const url = typeof body.url === "string" ? body.url : null;
      setState({ ...IDLE, supported: true, url });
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
      setState({ ...IDLE, supported: true });
    } catch (error) {
      setState((current) => ({ ...current, busy: false, error: error instanceof Error ? error.message : String(error) }));
    }
  }, [filePath]);

  return { ...state, start, stop };
}
