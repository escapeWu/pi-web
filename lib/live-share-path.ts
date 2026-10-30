/**
 * Where a live preview is reachable through Pi Web itself, for a browser that
 * is not on the machine running it (`/api/live/p/<token>/<file>`). Client-safe:
 * `proxy.ts`, the route and the live server all read the same shape.
 */

export const LIVE_SHARE_PREFIX = "/api/live/p/";

/** 16 random bytes, base64url. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export function isLiveToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

/** `/api/live/p/<token>`: the folder's root as the browser addresses it. */
export function liveSharePrefix(token: string): string {
  return `${LIVE_SHARE_PREFIX}${token}`;
}

/** Whether a request path belongs to a shared live preview. */
export function isLiveSharePath(pathname: string): boolean {
  return pathname.startsWith(LIVE_SHARE_PREFIX);
}

/** A prefix as `liveSharePrefix()` writes it; anything else is refused. */
export function isLiveSharePrefix(value: string): boolean {
  return value.startsWith(LIVE_SHARE_PREFIX) && isLiveToken(value.slice(LIVE_SHARE_PREFIX.length));
}

/** The token and the rest of the path (`/index.html`, `` for none) of a shared preview request. */
export function splitLiveSharePath(pathname: string): { token: string; rest: string } | null {
  if (!isLiveSharePath(pathname)) return null;
  const afterPrefix = pathname.slice(LIVE_SHARE_PREFIX.length);
  const slash = afterPrefix.indexOf("/");
  const token = slash === -1 ? afterPrefix : afterPrefix.slice(0, slash);
  if (!isLiveToken(token)) return null;
  return { token, rest: slash === -1 ? "" : afterPrefix.slice(slash) };
}
