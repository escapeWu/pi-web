import { useSyncExternalStore } from "react";

/**
 * Per-browser layout of the wide desktop split (960px and up): which side the
 * file panel (editor, viewers, terminals) takes beside the chat, and whether
 * the chat is collapsed so the panel fills the space next to the sidebar.
 * Kept like useFilesPlacement: localStorage, followed across tabs, the default
 * on the server and during hydration. Narrower screens overlay the panel and
 * ignore both.
 */
export type FilePanelSide = "right" | "left";
export const FILE_PANEL_SIDE_STORAGE_KEY = "pi-web:file-panel-side";
export const CHAT_COLLAPSED_STORAGE_KEY = "pi-web:chat-collapsed";
/** Where the split layout starts; below it the file panel overlays the chat (app/globals.css). */
export const WIDE_LAYOUT_QUERY = "(min-width: 960px)";

export function parseFilePanelSide(raw: string | null): FilePanelSide {
  return raw === "left" ? "left" : "right";
}

export function parseChatCollapsed(raw: string | null): boolean {
  return raw === "1";
}

function storedChoice<T>(key: string, parse: (raw: string | null) => T, serialize: (value: T) => string) {
  const fallback = parse(null);
  let value: T | null = null;
  const listeners = new Set<() => void>();
  const read = (): T => {
    try {
      return parse(window.localStorage.getItem(key));
    } catch {
      return fallback;
    }
  };
  const getSnapshot = (): T => {
    if (value === null) value = read();
    return value;
  };
  const notify = () => listeners.forEach((listener) => listener());
  // Another tab chose; `key` is null when that tab cleared its storage.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== key) return;
    const next = read();
    if (next === value) return;
    value = next;
    notify();
  };
  const subscribe = (listener: () => void) => {
    if (listeners.size === 0) {
      window.addEventListener("storage", onStorage);
      value = read();
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) window.removeEventListener("storage", onStorage);
    };
  };
  const set = (next: T) => {
    if (next === getSnapshot()) return;
    value = next;
    try {
      window.localStorage.setItem(key, serialize(next));
    } catch {
      // Applies for this page even if the browser cannot save it.
    }
    notify();
  };
  const useValue = () => useSyncExternalStore(subscribe, getSnapshot, () => fallback);
  return { useValue, set };
}

const filePanelSide = storedChoice(FILE_PANEL_SIDE_STORAGE_KEY, parseFilePanelSide, (side) => side);
const chatCollapsed = storedChoice(CHAT_COLLAPSED_STORAGE_KEY, parseChatCollapsed, (collapsed) => (collapsed ? "1" : "0"));

export const useFilePanelSide = filePanelSide.useValue;
export const setFilePanelSide = filePanelSide.set;
/** The stored wish; AppShell collapses the chat only while a file panel is open on a wide screen. */
export const useChatCollapsedPreference = chatCollapsed.useValue;
export const setChatCollapsedPreference = chatCollapsed.set;

function subscribeWide(listener: () => void): () => void {
  const query = window.matchMedia(WIDE_LAYOUT_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

/** True on the split layout's widths. False on the server. */
export function useIsWideLayout(): boolean {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE_LAYOUT_QUERY).matches, () => false);
}
