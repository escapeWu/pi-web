import { NextRequest, NextResponse } from "next/server";
import {
  getAuthRetryAfterMs,
  recordAuthFailure,
  retryAfterSeconds,
} from "@/lib/auth-throttle";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { consumeTwoFactorStep, matchTwoFactorCode, readTwoFactorState } from "@/lib/two-factor";
import {
  beginTwoFactorEnrollment,
  confirmTwoFactorEnrollment,
  removeTwoFactorSecret,
} from "@/lib/two-factor-enroll";
import {
  isValidWebPassword,
  isValidWebSessionToken,
  isWebPasswordEnabled,
  PI_WEB_SESSION_COOKIE,
  webSessionKey,
} from "@/lib/web-auth";
import { setSessionCookie } from "@/lib/web-session-cookie";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Settings › General › Two-factor login. Turning the factor on, replacing the
// authenticator and turning it off. `proxy.ts` already demands a session; what is
// asked on top is what a stolen session cookie cannot supply:
//   begin    the password, and while a factor is set a code from its authenticator
//   disable  the same
//   confirm  a code from the secret `begin` made (the QR code the user scanned)
// A secret reaches the file only through `confirm`, from the server's own memory.
// Every response is `no-store`: `begin` carries the secret.

const NO_STORE = { "Cache-Control": "no-store" };

function refuse(status: number, code: string, error: string, extra: Record<string, unknown> = {}): NextResponse {
  return NextResponse.json({ error, code, ...extra }, { status, headers: NO_STORE });
}

function tooManyAttempts(retryAfterMs: number): NextResponse {
  return NextResponse.json(
    { error: "Too many failed attempts", code: "throttled", retryAfterMs },
    { status: 429, headers: { ...NO_STORE, "Retry-After": String(retryAfterSeconds(retryAfterMs)) } },
  );
}

function wrongCredential(code: "invalid-password" | "invalid-code", error: string): NextResponse {
  const delayMs = recordAuthFailure();
  console.warn(`[web-auth] Two-factor settings: ${error.toLowerCase()}; next attempt blocked for ${delayMs}ms`);
  return refuse(401, code, error, { retryAfterMs: delayMs });
}

/** What the authenticator app calls the entry, so two Pi Web instances can be told apart. */
function authenticatorLabel(request: Request): string {
  try {
    const hostname = new URL(`http://${request.headers.get("host") ?? ""}`).hostname;
    return /^[A-Za-z0-9.-]+$/.test(hostname) ? `pi@${hostname}` : "pi";
  } catch {
    return "pi";
  }
}

export async function GET(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!isWebPasswordEnabled(process.env.PI_WEB_PASSWORD)) {
    return NextResponse.json({ available: false, enabled: false }, { headers: NO_STORE });
  }
  return NextResponse.json(
    { available: true, enabled: readTwoFactorState().enabled },
    { headers: NO_STORE },
  );
}

export async function POST(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  const password = process.env.PI_WEB_PASSWORD;
  if (!isWebPasswordEnabled(password)) {
    return refuse(404, "disabled", "Password authentication is disabled");
  }

  const factor = readTwoFactorState();
  const sessionKey = webSessionKey(password, factor);
  if (sessionKey === null) {
    return refuse(503, "unreadable", "Two-factor configuration is unreadable");
  }
  // The proxy checked already. Only a session counts here, not Basic: this changes
  // how everyone logs in, so it is a browser's job.
  if (!isValidWebSessionToken(request.cookies.get(PI_WEB_SESSION_COOKIE)?.value, sessionKey)) {
    return refuse(401, "unauthenticated", "Authentication required");
  }

  const body = await request.json().catch(() => null) as
    { action?: unknown; password?: unknown; currentCode?: unknown; code?: unknown } | null;

  if (body?.action === "confirm") {
    const result = confirmTwoFactorEnrollment(body.code);
    if (result === "none") return refuse(409, "no-enrollment", "No setup in progress");
    if (result === "mismatch") return refuse(401, "invalid-code", "Invalid code");

    // The secret changed, so the key every cookie is signed with did too: this
    // browser gets a cookie made with the new one, every other session ends.
    const nextKey = webSessionKey(password, readTwoFactorState());
    if (nextKey === null) return refuse(500, "unreadable", "Two-factor configuration is unreadable");
    const response = NextResponse.json({ ok: true, enabled: true }, { headers: NO_STORE });
    setSessionCookie(response, request, nextKey);
    return response;
  }

  if (body?.action !== "begin" && body?.action !== "disable") {
    return refuse(400, "bad-request", "Unknown action");
  }

  const retryAfterMs = getAuthRetryAfterMs();
  if (retryAfterMs > 0) return tooManyAttempts(retryAfterMs);

  if (typeof body.password !== "string" || !isValidWebPassword(body.password, password)) {
    return wrongCredential("invalid-password", "Invalid password");
  }
  if (factor.enabled) {
    // `secret` is set: a null one made `sessionKey` null above.
    const step = factor.secret ? matchTwoFactorCode(factor.secret, body.currentCode) : null;
    if (step === null) return wrongCredential("invalid-code", "Invalid code");
    if (factor.secret) consumeTwoFactorStep(factor.secret, step);
  }

  if (body.action === "begin") {
    return NextResponse.json(
      beginTwoFactorEnrollment(authenticatorLabel(request)),
      { headers: NO_STORE },
    );
  }

  if (!factor.enabled) return refuse(409, "not-enabled", "Two-factor login is not on");
  removeTwoFactorSecret();
  const response = NextResponse.json({ ok: true, enabled: false }, { headers: NO_STORE });
  setSessionCookie(response, request, webSessionKey(password, { enabled: false }) as string);
  return response;
}
