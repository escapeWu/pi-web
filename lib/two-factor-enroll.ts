import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { Secret } from "otpauth";
import { renderSVG } from "uqr";
import { writePrivateFileAtomicSync } from "./atomic-file";
import {
  consumeTwoFactorStep,
  createTotp,
  forgetTwoFactorCache,
  getTwoFactorPath,
  matchTwoFactorCode,
} from "./two-factor";

/**
 * Enrolling, replacing and removing the second factor from Settings
 * (`/api/web-auth/two-factor`). The route decides who may: a session, the
 * password again, and the current authenticator's code when one is set. This file
 * only does it, apart from `lib/two-factor.ts` so that the login gate (`proxy.ts`
 * reads that one on every request) does not carry the QR renderer.
 *
 * A new secret is made on the server and waits here, in memory, until a code from
 * it is entered: the browser never chooses a secret, and the file is written only
 * once the authenticator app has proved it holds the same one. Nothing is stored
 * for a secret that was shown but never confirmed.
 */
export const ENROLLMENT_TTL_MS = 10 * 60_000;

interface Pending {
  secret: string;
  expiresAt: number;
}

const PENDING_KEY = Symbol.for("pi-web:two-factor-pending");
type GlobalStore = Record<PropertyKey, unknown>;

export interface Enrollment {
  /** Base32, for entering by hand. */
  secret: string;
  /** The `otpauth://` address the QR code holds. */
  uri: string;
  /** The QR code as an `image/svg+xml` data URL on its own white ground (readable on a dark theme). */
  qr: string;
  expiresInMs: number;
}

/**
 * A fresh secret, remembered as the one awaiting confirmation (replacing any
 * earlier one). `label` is what the authenticator shows for the entry.
 */
export function beginTwoFactorEnrollment(label = "pi", now = Date.now()): Enrollment {
  const secret = new Secret({ size: 20 }).base32;
  (globalThis as GlobalStore)[PENDING_KEY] = { secret, expiresAt: now + ENROLLMENT_TTL_MS } satisfies Pending;
  const uri = createTotp(secret, label).toString();
  const svg = renderSVG(uri, { ecc: "M", border: 3, pixelSize: 8 });
  return {
    secret,
    uri,
    qr: `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`,
    expiresInMs: ENROLLMENT_TTL_MS,
  };
}

/** `none`: nothing is waiting (never begun, expired, or already confirmed). */
export type EnrollmentResult = "confirmed" | "none" | "mismatch";

/**
 * Writes the waiting secret when `code` is one it produces now. A wrong code leaves
 * it waiting for another try. The code is used up, so the login that follows
 * cannot reuse it.
 */
export function confirmTwoFactorEnrollment(
  code: unknown,
  path = getTwoFactorPath(),
  now = Date.now(),
): EnrollmentResult {
  const store = globalThis as GlobalStore;
  const pending = store[PENDING_KEY] as Pending | undefined;
  if (!pending) return "none";
  if (pending.expiresAt <= now) {
    store[PENDING_KEY] = undefined;
    return "none";
  }
  const step = matchTwoFactorCode(pending.secret, code, now);
  if (step === null) return "mismatch";

  mkdirSync(dirname(path), { recursive: true });
  writePrivateFileAtomicSync(
    path,
    `${JSON.stringify({ version: 1, secret: pending.secret, createdAt: new Date(now).toISOString() }, null, 2)}\n`,
  );
  consumeTwoFactorStep(pending.secret, step);
  store[PENDING_KEY] = undefined;
  forgetTwoFactorCache();
  return "confirmed";
}

/** Turns the factor off. Whatever was waiting for confirmation is dropped with it. */
export function removeTwoFactorSecret(path = getTwoFactorPath()): void {
  (globalThis as GlobalStore)[PENDING_KEY] = undefined;
  rmSync(path, { force: true });
  forgetTwoFactorCache();
}
