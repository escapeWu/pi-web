import fs from "fs";
import { fileVersion } from "./file-version";
import { replaceUploadFile } from "./file-upload";
import { serializeByKey } from "./key-serializer";

const TEXT_SAVE_CHAINS = Symbol.for("pi-web:text-save-chains");

/**
 * The file viewer's editor (Monaco) reads a whole text file and writes it back
 * whole. Only UTF-8 text without a NUL in its first bytes is offered: anything
 * else would not survive the round trip through a JavaScript string (a Latin-1
 * file would come back as U+FFFD), so it stays read-only.
 */
export const TEXT_EDIT_MAX_BYTES = 5 * 1024 * 1024;
/** JSON quoting can double a string's bytes; the request may be that big, the content may not. */
export const TEXT_SAVE_MAX_REQUEST_BYTES = TEXT_EDIT_MAX_BYTES * 2 + 64 * 1024;
const BINARY_SNIFF_BYTES = 8000;

export type TextEditRefusal = {
  ok: false;
  status: number;
  reason: "not-file" | "too-large" | "binary" | "not-utf8" | "conflict";
  error: string;
  /** The version on disk, sent with a conflict. */
  version?: string | null;
};

export type EditableText = { ok: true; content: string; size: number; mtime: string; version: string };

function refusal(status: number, reason: TextEditRefusal["reason"], error: string): TextEditRefusal {
  return { ok: false, status, reason, error };
}

/** The whole file for the editor, with the version a save must still find on disk. */
export function readEditableText(filePath: string): EditableText | TextEditRefusal {
  const fd = fs.openSync(filePath, "r");
  try {
    // One descriptor: the version names exactly the bytes read.
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return refusal(400, "not-file", "Not a file");
    if (stat.size > TEXT_EDIT_MAX_BYTES) {
      return refusal(413, "too-large", `Files over ${TEXT_EDIT_MAX_BYTES / (1024 * 1024)}MB cannot be edited here`);
    }
    const bytes = fs.readFileSync(fd);
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return refusal(422, "binary", "Binary files cannot be edited");
    }
    let content: string;
    try {
      // ignoreBOM keeps a byte order mark in the text, so saving writes it back.
      content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return refusal(422, "not-utf8", "Only UTF-8 text files can be edited");
    }
    const mtime = stat.mtime.toISOString();
    return { ok: true, content, size: stat.size, mtime, version: fileVersion({ size: stat.size, mtime })! };
  } finally {
    fs.closeSync(fd);
  }
}

export type SavedText = { ok: true; size: number; mtime: string; version: string };

/**
 * Replace an existing regular file with `content`. `baseVersion` is the version
 * the editor started from; a file changed since (the agent, a terminal, another
 * tab) answers 409 instead of being overwritten. `null` overwrites on purpose.
 * The caller has authorized `filePath` and resolved its links.
 */
export function saveEditedText(filePath: string, content: string, baseVersion: string | null): Promise<SavedText | TextEditRefusal> {
  return serializeByKey(TEXT_SAVE_CHAINS, filePath, async () => {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile()) return refusal(400, "not-file", "Not a file");
  const current = fileVersion({ size: stat.size, mtime: stat.mtime.toISOString() });
  if (baseVersion !== null && current !== baseVersion) {
    return { ...refusal(409, "conflict", "The file changed on disk since it was opened"), version: current };
  }
  const bytes = Buffer.from(content, "utf8");
  if (bytes.byteLength > TEXT_EDIT_MAX_BYTES) {
    return refusal(413, "too-large", `Files over ${TEXT_EDIT_MAX_BYTES / (1024 * 1024)}MB cannot be saved here`);
  }
  // Written beside the file and renamed over it: a failed write never leaves half a file.
  await replaceUploadFile(filePath, bytes);
  const saved = fs.statSync(filePath);
  const mtime = saved.mtime.toISOString();
  return { ok: true, size: saved.size, mtime, version: fileVersion({ size: saved.size, mtime })! };
  });
}

/** The save request's body: `{ content, baseVersion }`, `baseVersion` a version string or null. */
export function parseTextSaveBody(body: unknown): { content: string; baseVersion: string | null } | null {
  if (!body || typeof body !== "object") return null;
  const { content, baseVersion } = body as { content?: unknown; baseVersion?: unknown };
  if (typeof content !== "string") return null;
  if (baseVersion !== null && typeof baseVersion !== "string") return null;
  return { content, baseVersion };
}
