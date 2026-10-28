import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { readRegularFileText } from "./regular-file";
import { parseUploadMaxFileMb } from "./upload-limit";

/**
 * The upload limit chosen in Settings › General, in `pi-web-uploads.json`
 * beside pi's own files. It belongs to this instance rather than to a browser,
 * because the upload route enforces it for every client. No file means no
 * choice of its own, and the environment's `PI_WEB_UPLOAD_MAX_FILE_MB` (or the
 * default) decides.
 *
 * The file holds this one value and writes replace it whole, so a reader sees
 * either the old or the new limit, never half of one, and no read-modify-write
 * lock is needed.
 */
const MAX_BYTES = 4 * 1024;

export function getUploadPreferencePath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-uploads.json");
}

/** Never throws: a missing, unreadable or invalid file reads as no choice of this instance's own. */
export function readUploadMaxFileMb(path?: string): number | null {
  try {
    const text = readRegularFileText(path ?? getUploadPreferencePath(), MAX_BYTES);
    if (text === undefined) return null;
    return parseUploadMaxFileMb((JSON.parse(text) as { maxFileMb?: unknown } | null)?.maxFileMb);
  } catch {
    return null;
  }
}

/** `null` clears this instance's choice; the environment (or the default) applies again. */
export function writeUploadMaxFileMb(maxFileMb: number | null, path?: string): void {
  const target = path ?? getUploadPreferencePath();
  const value = parseUploadMaxFileMb(maxFileMb);
  if (value === null) {
    rmSync(target, { force: true });
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  writePrivateFileAtomicSync(target, JSON.stringify({ maxFileMb: value }, null, 2) + "\n");
}
