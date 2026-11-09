import fs from "fs";
import path from "path";

/**
 * The file tree's context-menu writes: create a file or folder, rename and
 * delete one entry. Each works on one name inside a directory the caller has
 * already authorized (`getWritableDirectory()` in app/api/files), never on a
 * path, so a name cannot lead anywhere else. Links are acted on, not followed:
 * deleting a link removes the link, renaming one renames the link.
 */

export type FileOpResult =
  | { ok: true; path: string }
  | { ok: false; status: number; error: string };

const MAX_NAME_LENGTH = 255;

/** Why `name` cannot be one entry's name, or null when it can. */
export function validateEntryName(name: unknown): string | null {
  if (typeof name !== "string") return "Name must be a string";
  if (name.trim().length === 0) return "Name must not be empty";
  if (name !== name.trim()) return "Name must not start or end with a space";
  if (name.length > MAX_NAME_LENGTH) return `Name must be ${MAX_NAME_LENGTH} characters or fewer`;
  if (name === "." || name === "..") return "Name must not be . or ..";
  if (/[/\\\u0000-\u001f]/.test(name)) return "Name must not contain slashes or control characters";
  return null;
}

function failure(status: number, error: string): FileOpResult {
  return { ok: false, status, error };
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

/** Creates an empty file or a folder; an existing name is a 409, never overwritten. */
export function createEntry(directory: string, name: string, kind: "file" | "directory"): FileOpResult {
  const invalid = validateEntryName(name);
  if (invalid) return failure(400, invalid);
  const target = path.join(directory, name);
  try {
    if (kind === "directory") fs.mkdirSync(target);
    else fs.writeFileSync(target, "", { flag: "wx" });
  } catch (error) {
    if (errorCode(error) === "EEXIST") return failure(409, `"${name}" already exists`);
    return failure(500, error instanceof Error ? error.message : String(error));
  }
  return { ok: true, path: target };
}

/** Renames `from` to `to` inside `directory`; an existing `to` is a 409. */
export function renameEntry(directory: string, from: string, to: string): FileOpResult {
  const invalid = validateEntryName(to);
  if (invalid) return failure(400, invalid);
  const source = path.join(directory, from);
  const target = path.join(directory, to);
  const sourceStat = lstatOrNull(source);
  if (!sourceStat) return failure(404, "Not found");
  if (from === to) return { ok: true, path: target };
  const targetStat = lstatOrNull(target);
  if (targetStat) {
    // A case-only rename on a case-insensitive disk finds the entry itself.
    const sameEntry = targetStat.ino === sourceStat.ino && targetStat.dev === sourceStat.dev
      && from.toLowerCase() === to.toLowerCase();
    if (!sameEntry) return failure(409, `"${to}" already exists`);
  }
  try {
    fs.renameSync(source, target);
  } catch (error) {
    return failure(500, error instanceof Error ? error.message : String(error));
  }
  return { ok: true, path: target };
}

/** Deletes one file, link or folder (with everything in it); there is no trash to recover from. */
export function deleteEntry(directory: string, name: string): FileOpResult {
  const invalid = validateEntryName(name);
  if (invalid) return failure(400, invalid);
  const target = path.join(directory, name);
  if (!lstatOrNull(target)) return failure(404, "Not found");
  try {
    fs.rmSync(target, { recursive: true });
  } catch (error) {
    return failure(500, error instanceof Error ? error.message : String(error));
  }
  return { ok: true, path: target };
}
