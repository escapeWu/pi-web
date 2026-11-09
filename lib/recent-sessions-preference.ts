import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { parseRecentSessions, recentSessionsLimit } from "./recent-sessions-limit";
import { readRegularFileText } from "./regular-file";

/**
 * The "recent sessions per project" limit chosen in Settings › Sidebar, in
 * `pi-web-recent-sessions.json` beside pi's own files. It belongs to this
 * instance rather than to a browser: every client shows the same tree.
 *
 * The file holds this one value and writes replace it whole, so a reader sees
 * either the old or the new limit, never half of one, and no read-modify-write
 * lock is needed.
 */
const MAX_BYTES = 4 * 1024;

export function getRecentSessionsPreferencePath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-recent-sessions.json");
}

/** Never throws: a missing, unreadable or invalid file reads as the default. */
export function readRecentSessionsPreference(path?: string): number {
  try {
    const text = readRegularFileText(path ?? getRecentSessionsPreferencePath(), MAX_BYTES);
    if (text === undefined) return recentSessionsLimit(null);
    const value = (JSON.parse(text) as { recentSessions?: unknown } | null)?.recentSessions;
    return recentSessionsLimit(parseRecentSessions(value));
  } catch {
    return recentSessionsLimit(null);
  }
}

export function writeRecentSessionsPreference(value: number, path?: string): void {
  const target = path ?? getRecentSessionsPreferencePath();
  const limit = recentSessionsLimit(value);
  mkdirSync(dirname(target), { recursive: true });
  writePrivateFileAtomicSync(target, JSON.stringify({ recentSessions: limit }, null, 2) + "\n");
}
