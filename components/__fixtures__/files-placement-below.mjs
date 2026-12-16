// hooks/useFilesPlacement with the files under the sessions, the setting's choice that used to be
// the default: the real hook now answers "panel" on a first run, so a test of the stacked layout
// aliases the hook to this module.
export const FILES_PLACEMENT_STORAGE_KEY = "pi-web:files-placement";
export const FILES_PLACEMENT_DEFAULT = "below";

export function parseFilesPlacement() {
  return "below";
}

export function setFilesPlacement() {}

export function useFilesPlacement() {
  return "below";
}
