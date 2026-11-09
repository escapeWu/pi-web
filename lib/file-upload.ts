import fs from "fs";
import path from "path";
import { readUploadMaxFileMb } from "./upload-preference";
import {
  parseUploadMaxFileMb,
  UPLOAD_MAX_FILE_MB_DEFAULT,
  type UploadLimit,
} from "./upload-limit";

export const UPLOAD_CONFLICT_STRATEGIES = ["error", "overwrite", "skip"] as const;
export type UploadConflictStrategy = typeof UPLOAD_CONFLICT_STRATEGIES[number];

const UPLOAD_CONFLICT_STRATEGY_SET = new Set<string>(UPLOAD_CONFLICT_STRATEGIES);

/**
 * The per-file limit this instance enforces, and where it came from: Settings ›
 * General's saved limit first, then `PI_WEB_UPLOAD_MAX_FILE_MB`, then 50 MiB.
 * The upload route also caps each batch at 100 MiB.
 */
export function getUploadLimit(preferencePath?: string): UploadLimit {
  const configured = readUploadMaxFileMb(preferencePath);
  if (configured !== null) return { maxFileMb: configured, source: "setting" };

  const fromEnvironment = parseUploadMaxFileMb(process.env.PI_WEB_UPLOAD_MAX_FILE_MB);
  if (fromEnvironment !== null) return { maxFileMb: fromEnvironment, source: "environment" };

  return { maxFileMb: UPLOAD_MAX_FILE_MB_DEFAULT, source: "default" };
}

/** Single-file limit in bytes; the upload route also caps each batch at 100 MiB. */
export function getMaxUploadFileBytes(preferencePath?: string): number {
  return getUploadLimit(preferencePath).maxFileMb * 1024 * 1024;
}

export interface UploadTargetInspection {
  conflicts: string[];
  nonReplaceable: string[];
}

export function parseUploadConflictStrategy(value: string | null): UploadConflictStrategy | null {
  const candidate = value ?? "error";
  return UPLOAD_CONFLICT_STRATEGY_SET.has(candidate)
    ? candidate as UploadConflictStrategy
    : null;
}

export function validateUploadFileNames(fileNames: string[]): string | null {
  if (fileNames.length === 0) return "No files selected";

  const seen = new Set<string>();
  for (const fileName of fileNames) {
    if (!fileName || fileName === "." || fileName === ".." || fileName.includes("\0")) {
      return `Invalid file name: ${fileName || "(empty)"}`;
    }
    if (fileName.includes("/") || fileName.includes("\\") || path.basename(fileName) !== fileName) {
      return `File names must not contain a path: ${fileName}`;
    }
    if (seen.has(fileName)) return `Duplicate file name in upload: ${fileName}`;
    seen.add(fileName);
  }

  return null;
}

export function inspectUploadTargets(directory: string, fileNames: string[]): UploadTargetInspection {
  const conflicts: string[] = [];
  const nonReplaceable: string[] = [];

  for (const fileName of fileNames) {
    const destination = path.join(directory, fileName);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") continue;
      throw error;
    }

    conflicts.push(fileName);
    if (!stat.isFile() || stat.isSymbolicLink()) nonReplaceable.push(fileName);
  }

  return { conflicts, nonReplaceable };
}

/** Keep the old entry intact until its complete replacement can be renamed over it. */
export function replaceUploadFile(destination: string, bytes: Buffer): void {
  const stat = fs.lstatSync(destination);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("Cannot replace a directory or symbolic link");
  }

  // A private directory beside the destination keeps the rename on the same
  // filesystem and gives us ownership of the staging file, even on write failure.
  const stagingDirectory = fs.mkdtempSync(path.join(path.dirname(destination), ".pi-upload-"));
  const stagingFile = path.join(stagingDirectory, "upload");
  try {
    fs.writeFileSync(stagingFile, bytes, { flag: "wx", mode: stat.mode & 0o777 });
    // The mode above passes through the umask; the replacement keeps the original's.
    fs.chmodSync(stagingFile, stat.mode & 0o777);
    // The destination may have changed since the multipart upload was inspected.
    const current = fs.lstatSync(destination);
    if (!current.isFile() || current.isSymbolicLink()) {
      throw new Error("Cannot replace a directory or symbolic link");
    }
    fs.renameSync(stagingFile, destination);
  } finally {
    fs.rmSync(stagingDirectory, { recursive: true, force: true });
  }
}
