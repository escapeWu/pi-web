/**
 * Client-safe: what the file editor holds per file for the page's life. Only
 * the active file tab's viewer is mounted, so switching tabs unmounts the
 * editor; its text comes back from here, saved or not. A reload of the page
 * asks before leaving while any file has unsaved changes.
 */
export interface FileEditDraft {
  /** The editor's text. */
  content: string;
  /** The text last read from or saved to disk; content differs from it when unsaved. */
  baseContent: string;
  /** The disk version baseContent belongs to (lib/file-version.ts); a save must still find it. */
  version: string | null;
}

const drafts = new Map<string, FileEditDraft>();
let unloadGuardInstalled = false;

export function hasUnsavedFileEdits(): boolean {
  for (const draft of drafts.values()) {
    if (draft.content !== draft.baseContent) return true;
  }
  return false;
}

function installUnloadGuard(): void {
  if (unloadGuardInstalled || typeof window === "undefined") return;
  unloadGuardInstalled = true;
  window.addEventListener("beforeunload", (event) => {
    if (!hasUnsavedFileEdits()) return;
    event.preventDefault();
    // Older browsers ask only when returnValue is set.
    event.returnValue = "";
  });
}

export function getFileEditDraft(filePath: string): FileEditDraft | undefined {
  return drafts.get(filePath);
}

export function setFileEditDraft(filePath: string, draft: FileEditDraft): void {
  drafts.set(filePath, draft);
  installUnloadGuard();
}

export function deleteFileEditDraft(filePath: string): void {
  drafts.delete(filePath);
}
