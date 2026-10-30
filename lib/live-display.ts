import { shortenPath } from "./display-path";

/**
 * Display helpers of the Go Live manager (components/LiveServersButton.tsx).
 * Client-safe: nothing here reads the file system.
 */

/** The page a server was started from as the manager names it: `~/site/index.html`, or the folder alone. */
export function liveServerLabel(root: string, entry: string | null): string {
  const folder = shortenPath(root).replace(/[/\\]+$/, "");
  return entry ? `${folder}/${entry}` : folder;
}

/**
 * A server's address as something to open or send: `/api/live/p/<token>/…` is
 * a path on Pi Web itself, so it needs the origin the browser reached it by.
 */
export function absoluteLiveUrl(url: string, origin: string): string {
  try {
    return new URL(url, origin).href;
  } catch {
    return url;
  }
}
