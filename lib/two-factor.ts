import { statSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { Secret, TOTP } from "otpauth";
import { readRegularFileText } from "./regular-file";
import type { SecondFactor } from "./web-auth";

/**
 * The second login factor: a TOTP secret (RFC 6238, what Google Authenticator,
 * 1Password, Aegis and the like scan), kept in `pi-web-2fa.json` beside pi's own
 * files. The code itself is the `otpauth` library's; this file only decides when
 * the factor applies and keeps a code from being used twice.
 *
 * Two things write the file: `pi-web 2fa setup` (`bin/pi-web-2fa.js`), on the
 * host, and Settings through `lib/two-factor-enroll.ts`, which asks for a session
 * and the password again, and for a code from the current authenticator when one
 * is set. A session alone, such as a stolen cookie, cannot enrol a device.
 *
 * The file's presence is what turns the factor on. A file that is there but
 * cannot be read or is malformed does not turn it off: that would let a broken
 * file lower the login to the password alone. The factor then stays on with no
 * usable secret (`secret: null`) and every login is refused until the file is
 * fixed or removed on the host.
 */
export const TWO_FACTOR_FILE = "pi-web-2fa.json";
export const TWO_FACTOR_ISSUER = "Pi Web";
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Steps either side of the current one a code is still accepted in: 30 s of clock drift. */
export const TOTP_WINDOW_STEPS = 1;
/** 160 bits, as base32 (RFC 4226's recommended length). */
export const TWO_FACTOR_SECRET_PATTERN = /^[A-Z2-7]{32}$/;

const MAX_BYTES = 4 * 1024;

export function getTwoFactorPath(agentDir = getAgentDir()): string {
  return join(agentDir, TWO_FACTOR_FILE);
}

/** After the file was written or removed in this process, so the next read does not wait for the recheck. */
export function forgetTwoFactorCache(): void {
  (globalThis as GlobalStore)[CACHE_KEY] = undefined;
}

interface Cached {
  path: string;
  signature: string;
  state: SecondFactor;
  readAt: number;
}

/** A file rewritten in place with the same size inside one timestamp tick looks unchanged; read it again after this long regardless. */
const RECHECK_MS = 5_000;

const CACHE_KEY = Symbol.for("pi-web:two-factor-state");
const REPLAY_KEY = Symbol.for("pi-web:two-factor-last-step");

type GlobalStore = Record<PropertyKey, unknown>;

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function parseSecret(text: string): string | null {
  try {
    const secret = (JSON.parse(text) as { secret?: unknown } | null)?.secret;
    return typeof secret === "string" && TWO_FACTOR_SECRET_PATTERN.test(secret) ? secret : null;
  } catch {
    return null;
  }
}

/**
 * Whether the second factor applies, read at every call: `proxy.ts` asks on each
 * request. A `stat` is all an unchanged file costs, and a changed one (setup,
 * disable, a hand edit) takes effect at the next request with no restart.
 * Never throws.
 */
export function readTwoFactorState(path = getTwoFactorPath()): SecondFactor {
  const store = globalThis as GlobalStore;
  let signature: string;
  try {
    const stats = statSync(path, { throwIfNoEntry: false });
    if (!stats) {
      store[CACHE_KEY] = undefined;
      return { enabled: false };
    }
    signature = `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
  } catch (error) {
    store[CACHE_KEY] = undefined;
    if (isMissing(error)) return { enabled: false };
    console.error("[web-auth] Cannot check the two-factor file; every login is refused until it can be read.");
    return { enabled: true, secret: null };
  }

  const cached = store[CACHE_KEY] as Cached | undefined;
  const now = Date.now();
  if (cached && cached.path === path && cached.signature === signature && now - cached.readAt < RECHECK_MS) {
    return cached.state;
  }

  let state: SecondFactor;
  try {
    const text = readRegularFileText(path, MAX_BYTES);
    if (text === undefined) {
      store[CACHE_KEY] = undefined;
      return { enabled: false };
    }
    const secret = parseSecret(text);
    if (secret === null) console.error("[web-auth] The two-factor file is malformed; every login is refused until it is fixed or removed (pi-web 2fa disable).");
    state = { enabled: true, secret };
  } catch {
    console.error("[web-auth] The two-factor file cannot be read; every login is refused until it is fixed or removed (pi-web 2fa disable).");
    state = { enabled: true, secret: null };
  }
  store[CACHE_KEY] = { path, signature, state, readAt: now } satisfies Cached;
  return state;
}

/** The TOTP generator for `secret`; `label` is how the authenticator names the entry. */
export function createTotp(secret: string, label = "pi"): TOTP {
  return new TOTP({
    issuer: TWO_FACTOR_ISSUER,
    label,
    algorithm: "SHA1",
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: Secret.fromBase32(secret),
  });
}

function lastAcceptedStep(secret: string): number {
  const last = (globalThis as GlobalStore)[REPLAY_KEY] as { secret: string; step: number } | undefined;
  return last && last.secret === secret ? last.step : 0;
}

/**
 * The time step `code` is valid for, or null when it is malformed, wrong, or a
 * step that has already been used to log in. Takes the spaces an authenticator
 * app shows ("123 456"). It does not use the step up: the caller does that with
 * `consumeTwoFactorStep()` once the password has passed too, so a wrong password
 * cannot spend the owner's code.
 */
export function matchTwoFactorCode(secret: string, code: unknown, now = Date.now()): number | null {
  if (typeof code !== "string") return null;
  const token = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(token)) return null;
  const delta = createTotp(secret).validate({ token, timestamp: now, window: TOTP_WINDOW_STEPS });
  if (delta === null) return null;
  const step = Math.floor(now / 1000 / TOTP_PERIOD_SECONDS) + delta;
  return step > lastAcceptedStep(secret) ? step : null;
}

/**
 * A code logs in once: a step at or before this one is refused from now on. Kept
 * in memory, so a restart forgets it; a code seen on the wire is then good for at
 * most the rest of its window.
 */
export function consumeTwoFactorStep(secret: string, step: number): void {
  (globalThis as GlobalStore)[REPLAY_KEY] = { secret, step };
}
