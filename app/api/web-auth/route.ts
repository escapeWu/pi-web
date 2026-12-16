import { NextRequest, NextResponse } from "next/server";
import {
  getAuthRetryAfterMs,
  recordAuthFailure,
  recordAuthSuccess,
  retryAfterSeconds,
} from "@/lib/auth-throttle";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { consumeTwoFactorStep, matchTwoFactorCode, readTwoFactorState } from "@/lib/two-factor";
import {
  isValidBasicAuthorization,
  isValidWebPassword,
  isValidWebSessionToken,
  isWebPasswordEnabled,
  PI_WEB_SESSION_COOKIE,
  webSessionKey,
} from "@/lib/web-auth";
import { clearSessionCookie, setSessionCookie } from "@/lib/web-session-cookie";

export const dynamic = "force-dynamic";

function tooManyAttempts(retryAfterMs: number): NextResponse {
  return NextResponse.json(
    { error: "Too many failed attempts", retryAfterMs },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(retryAfterSeconds(retryAfterMs)),
      },
    },
  );
}

export async function GET(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const password = process.env.PI_WEB_PASSWORD;
  if (!isWebPasswordEnabled(password)) {
    return NextResponse.json(
      { enabled: false, authenticated: true, twoFactor: false },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  const secondFactor = readTwoFactorState();
  const authenticated = (!secondFactor.enabled
      && isValidBasicAuthorization(request.headers.get("authorization"), password))
    || isValidWebSessionToken(
      request.cookies.get(PI_WEB_SESSION_COOKIE)?.value,
      webSessionKey(password, secondFactor),
    );
  return NextResponse.json(
    { enabled: true, authenticated, twoFactor: secondFactor.enabled },
    { headers: { "Cache-Control": "no-store" } },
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
    return NextResponse.json({ error: "Password authentication is disabled" }, { status: 404 });
  }

  const secondFactor = readTwoFactorState();
  const sessionKey = webSessionKey(password, secondFactor);
  if (sessionKey === null) {
    // The factor is configured but its file is unreadable (lib/two-factor.ts):
    // no login can succeed, and saying so beats a password that seems wrong.
    return NextResponse.json(
      { error: "Two-factor configuration is unreadable", twoFactor: true },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const body = await request.json().catch(() => null) as { password?: unknown; code?: unknown } | null;
  // Checked after the body is read: from here to recordAuthFailure() nothing
  // awaits, so attempts sent together cannot all pass the check before the
  // first failure is recorded.
  const retryAfterMs = getAuthRetryAfterMs();
  if (retryAfterMs > 0) {
    return tooManyAttempts(retryAfterMs);
  }

  // Both factors are always checked, so the answer and its timing do not say
  // which one was wrong. The code is spent only once the password passed too.
  const passwordOk = typeof body?.password === "string" && isValidWebPassword(body.password, password);
  const step = secondFactor.enabled && secondFactor.secret
    ? matchTwoFactorCode(secondFactor.secret, body?.code)
    : null;
  if (!passwordOk || (secondFactor.enabled && step === null)) {
    const delayMs = recordAuthFailure();
    console.warn(`[web-auth] ${secondFactor.enabled ? "Password or code" : "Password"} authentication failed; next attempt blocked for ${delayMs}ms`);
    return NextResponse.json(
      {
        error: secondFactor.enabled ? "Invalid password or code" : "Invalid password",
        retryAfterMs: delayMs,
        ...(secondFactor.enabled ? { twoFactor: true } : {}),
      },
      { status: 401, headers: { "Retry-After": String(retryAfterSeconds(delayMs)) } },
    );
  }

  if (secondFactor.enabled && secondFactor.secret && step !== null) {
    consumeTwoFactorStep(secondFactor.secret, step);
  }
  recordAuthSuccess();
  const response = NextResponse.json({ ok: true });
  setSessionCookie(response, request, sessionKey);
  return response;
}

export async function DELETE(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response, request);
  return response;
}
