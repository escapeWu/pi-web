import { createStoredChoice } from "./useStoredChoice";

/**
 * Where the desktop shows the file browser: under the sessions in the sidebar, behind its own
 * sidebar tab, or as the first tab of the right panel (`panel`). Phones always use tabs.
 */
export type FilesPlacement = "below" | "tab" | "panel";

// The key is new on purpose: the file browser moved to the right panel for everyone, and a
// choice saved under the old key (made when the right panel was not an option) must not hold it
// back. A deliberate choice made in Settings is saved under this key and kept.
export const FILES_PLACEMENT_STORAGE_KEY = "pi-web:files-placement";
export const FILES_PLACEMENT_DEFAULT: FilesPlacement = "panel";

export function parseFilesPlacement(raw: string | null): FilesPlacement {
  return raw === "below" || raw === "tab" || raw === "panel" ? raw : FILES_PLACEMENT_DEFAULT;
}

const placement = createStoredChoice(FILES_PLACEMENT_STORAGE_KEY, parseFilesPlacement, FILES_PLACEMENT_DEFAULT);

export function setFilesPlacement(next: FilesPlacement): void {
  placement.set(next);
}

export function useFilesPlacement(): FilesPlacement {
  return placement.use();
}
