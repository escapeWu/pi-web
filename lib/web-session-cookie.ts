import type { NextResponse } from "next/server";
import { PI_WEB_SESSION_COOKIE, PI_WEB_SESSION_MAX_AGE, createWebSessionToken } from "./web-auth";

/** Whether the browser reached Pi Web over HTTPS, directly or through a proxy that says so. */
export function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:"
    || request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim() === "https";
}

/** Signs the browser in: a session cookie made with `key` (`webSessionKey()`, never the raw password). */
export function setSessionCookie(response: NextResponse, request: Request, key: string): void {
  response.cookies.set({
    name: PI_WEB_SESSION_COOKIE,
    value: createWebSessionToken(key),
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge: PI_WEB_SESSION_MAX_AGE,
  });
}

export function clearSessionCookie(response: NextResponse, request: Request): void {
  response.cookies.set({
    name: PI_WEB_SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge: 0,
  });
}
