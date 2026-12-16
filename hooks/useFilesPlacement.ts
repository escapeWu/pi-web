import { createStoredChoice } from "./useStoredChoice";

/**
 * Where the desktop shows the file browser: under the sessions in the sidebar, behind its own
 * sidebar tab, or as the first tab of the right panel (`panel`). Phones always use tabs.
 */
export type FilesPlacement = "below" | "tab" | "panel";

export const FILES_PLACEMENT_STORAGE_KEY = "pi-web:sidebar-files-placement";
export const FILES_PLACEMENT_DEFAULT: FilesPlacement = "below";

export function parseFilesPlacement(raw: string | null): FilesPlacement {
  return raw === "tab" || raw === "panel" ? raw : FILES_PLACEMENT_DEFAULT;
}

const placement = createStoredChoice(FILES_PLACEMENT_STORAGE_KEY, parseFilesPlacement, FILES_PLACEMENT_DEFAULT);

export function setFilesPlacement(next: FilesPlacement): void {
  placement.set(next);
}

export function useFilesPlacement(): FilesPlacement {
  return placement.use();
}
