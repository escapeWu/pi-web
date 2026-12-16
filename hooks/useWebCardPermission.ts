import type { WebCardPermission } from "@/lib/web-card-shell";
import { createStoredChoice } from "./useStoredChoice";

export type { WebCardPermission };

export const WEB_CARD_PERMISSION_STORAGE_KEY = "pi-web:web-card-permission";
export const WEB_CARD_PERMISSION_DEFAULT: WebCardPermission = "standard";

export function parseWebCardPermission(raw: string | null): WebCardPermission {
  return raw === "strict" || raw === "standard" || raw === "permissive"
    ? raw
    : WEB_CARD_PERMISSION_DEFAULT;
}

const permissionChoice = createStoredChoice(
  WEB_CARD_PERMISSION_STORAGE_KEY,
  parseWebCardPermission,
  WEB_CARD_PERMISSION_DEFAULT,
);

export function setWebCardPermission(next: WebCardPermission): void {
  permissionChoice.set(next);
}

export function useWebCardPermission(): WebCardPermission {
  return permissionChoice.use();
}
