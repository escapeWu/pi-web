/**
 * How many of a project group's newest sessions the sidebar shows before its
 * "show more" row, set in Settings › Sidebar. Client-safe: the setting's slider
 * and the tree read the same bounds.
 *
 * The pinned section keeps its own fixed limit (`PINNED_VISIBLE_LIMIT`).
 */
export const RECENT_SESSIONS_MIN = 1;
export const RECENT_SESSIONS_MAX = 10;
export const RECENT_SESSIONS_DEFAULT = 5;

/**
 * A whole number of sessions within `MIN`–`MAX`, from a saved value; anything
 * else — a string, a fraction, an out-of-range number — is `null` (unset).
 */
export function parseRecentSessions(value: unknown): number | null {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value >= RECENT_SESSIONS_MIN
    && value <= RECENT_SESSIONS_MAX
    ? value
    : null;
}

/** The limit the tree shows with: `value` when it is in bounds, else the default. */
export function recentSessionsLimit(value?: number | null): number {
  return parseRecentSessions(value) ?? RECENT_SESSIONS_DEFAULT;
}
