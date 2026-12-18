import { statSync } from "node:fs";
import { NextResponse } from "next/server";
import { errorMessage, httpErrorStatus, refusal } from "./errors";
import { hasJsonContentType, isApiRequestAllowed } from "./request-security";
import type { ScheduleFields } from "./scheduler-shared";

// What the /api/schedules routes share: the request checks of a write and the error answer.

export const NO_STORE = { "Cache-Control": "no-store" };

const UNTRUSTED = Symbol.for("pi-web:schedules-untrusted-request");

export function scheduleError(error: unknown) {
  const status = (error as Record<symbol, unknown> | null)?.[UNTRUSTED] ? 403 : httpErrorStatus(error);
  return NextResponse.json({ error: errorMessage(error) }, { status, headers: NO_STORE });
}

/** The JSON body of a write, after the same-origin and content-type checks. */
export async function readWriteBody(req: Request): Promise<Record<string, unknown>> {
  if (!isApiRequestAllowed(req)) throw Object.assign(new Error("Untrusted API request"), { [UNTRUSTED]: true });
  if (!hasJsonContentType(req)) throw refusal("Content-Type must be application/json", 400);
  const body = await req.json().catch(() => {
    throw refusal("Request body must be JSON", 400);
  });
  if (!body || typeof body !== "object" || Array.isArray(body)) throw refusal("Request body must be an object", 400);
  return body as Record<string, unknown>;
}

/** A run starts a session there: the folder must exist now. */
export function requireWorkspaceDir(fields: ScheduleFields): void {
  let isDirectory = false;
  try {
    isDirectory = statSync(fields.cwd).isDirectory();
  } catch {
    // Reported below.
  }
  if (!isDirectory) throw refusal(`Folder does not exist: ${fields.cwd}`, 400);
}
