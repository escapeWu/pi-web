// hooks/useFilesPlacement with the files in the right panel, the desktop setting's third choice:
// the server snapshot is always "below", so a test renders the panel layout by aliasing the hook
// to this module.
export const FILES_PLACEMENT_STORAGE_KEY = "pi-web:sidebar-files-placement";
export const FILES_PLACEMENT_DEFAULT = "below";

export function parseFilesPlacement(raw) {
  return raw === "tab" || raw === "panel" ? raw : FILES_PLACEMENT_DEFAULT;
}

export function setFilesPlacement() {}

export function useFilesPlacement() {
  return "panel";
}
