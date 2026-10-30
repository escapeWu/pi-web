/**
 * Pure helpers of Settings › General › Two-factor login (`TwoFactorSettings.tsx`):
 * the requests to `/api/web-auth/two-factor`, what a code field accepts, how a
 * refusal is worded. The route (`app/api/web-auth/two-factor/route.ts`) decides
 * what is allowed; nothing here is a check.
 */

export const TWO_FACTOR_ENDPOINT = "/api/web-auth/two-factor";
export const TWO_FACTOR_CODE_LENGTH = 6;

/** What `begin` answers: the secret the QR code holds, for the user to scan and then confirm. */
export interface TwoFactorEnrollment {
  secret: string;
  uri: string;
  qr: string;
  expiresInMs: number;
}

export type TwoFactorResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string | null; retryAfterMs: number | null };

/** Digits only, at most six: what an authenticator shows, however it was typed or pasted ("123 456"). */
export function normalizeCodeInput(value: string): string {
  return value.replace(/\D/g, "").slice(0, TWO_FACTOR_CODE_LENGTH);
}

export function isCodeComplete(value: string): boolean {
  return normalizeCodeInput(value).length === TWO_FACTOR_CODE_LENGTH;
}

/** `ABCD EFGH …`: four letters at a time, as an authenticator app shows a key to type in. */
export function groupSecret(secret: string): string {
  return secret.match(/.{1,4}/g)?.join(" ") ?? secret;
}

export async function loadTwoFactorStatus(fetchImpl: typeof fetch = fetch): Promise<{ available: boolean; enabled: boolean } | null> {
  try {
    const response = await fetchImpl(TWO_FACTOR_ENDPOINT);
    if (!response.ok) return null;
    const data = await response.json() as { available?: unknown; enabled?: unknown } | null;
    return { available: data?.available === true, enabled: data?.enabled === true };
  } catch {
    return null;
  }
}

export async function postTwoFactor<T>(
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<TwoFactorResult<T>> {
  let response: Response;
  try {
    response = await fetchImpl(TWO_FACTOR_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, code: null, retryAfterMs: null };
  }
  const data = await response.json().catch(() => null) as
    (T & { code?: unknown; retryAfterMs?: unknown }) | null;
  if (response.ok && data) return { ok: true, data };
  return {
    ok: false,
    status: response.status,
    code: typeof data?.code === "string" ? data.code : null,
    retryAfterMs: typeof data?.retryAfterMs === "number" ? data.retryAfterMs : null,
  };
}

export type TwoFactorFailureText =
  | { key: "settings.twoFactorInvalidPassword" | "settings.twoFactorInvalidCode" | "settings.twoFactorExpired" | "auth.twoFactorUnavailable" | "settings.twoFactorFailed" }
  | { key: "auth.tooManyAttempts"; seconds: number };

/** The message for a refused request. A wrong credential also tells the wait before the next try is accepted. */
export function twoFactorFailureText(result: Extract<TwoFactorResult<unknown>, { ok: false }>): TwoFactorFailureText {
  if (result.status === 429 || result.code === "throttled") {
    return { key: "auth.tooManyAttempts", seconds: Math.max(1, Math.ceil((result.retryAfterMs ?? 1000) / 1000)) };
  }
  if (result.status === 503) return { key: "auth.twoFactorUnavailable" };
  if (result.code === "invalid-password") return { key: "settings.twoFactorInvalidPassword" };
  if (result.code === "invalid-code") return { key: "settings.twoFactorInvalidCode" };
  if (result.code === "no-enrollment") return { key: "settings.twoFactorExpired" };
  return { key: "settings.twoFactorFailed" };
}
