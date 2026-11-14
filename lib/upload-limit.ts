/**
 * The per-file upload limit this instance allows, in MiB. Client-safe: Settings
 * › General's upload slider and the server's upload policy read the same
 * numbers. The upload route also caps one batch at 100 MiB, regardless of how
 * large a single file may be.
 */
export const UPLOAD_MAX_FILE_MB_MIN = 1;
export const UPLOAD_MAX_FILE_MB_MAX = 100;
export const UPLOAD_MAX_FILE_MB_DEFAULT = 100;

/** Where the effective limit comes from: this instance's setting, the environment, or the default. */
export type UploadLimitSource = "setting" | "environment" | "default";

export interface UploadLimit {
  maxFileMb: number;
  source: UploadLimitSource;
}

/**
 * A whole number of MiB within `MIN`–`MAX`, from a Settings value or from the
 * `PI_WEB_UPLOAD_MAX_FILE_MB` string; anything else is `null` (unset).
 */
export function parseUploadMaxFileMb(value: unknown): number | null {
  const candidate
    = typeof value === "number" ? value
    : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim())
    : Number.NaN;
  return Number.isSafeInteger(candidate)
    && candidate >= UPLOAD_MAX_FILE_MB_MIN
    && candidate <= UPLOAD_MAX_FILE_MB_MAX
    ? candidate
    : null;
}
