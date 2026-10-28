import { NextResponse } from "next/server";
import { getUploadLimit } from "@/lib/file-upload";
import { UPLOAD_MAX_FILE_MB_MAX, UPLOAD_MAX_FILE_MB_MIN, parseUploadMaxFileMb, type UploadLimit } from "@/lib/upload-limit";
import { writeUploadMaxFileMb } from "@/lib/upload-preference";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

// Settings › General's upload limit. It belongs to the instance, not to a
// browser: the upload route enforces one limit for every client, and a save
// applies to the next upload without a restart.

function limitResponse(limit: UploadLimit) {
  return NextResponse.json({
    maxFileMb: limit.maxFileMb,
    source: limit.source,
    min: UPLOAD_MAX_FILE_MB_MIN,
    max: UPLOAD_MAX_FILE_MB_MAX,
  });
}

function errorResponse(error: unknown) {
  return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
}

export async function GET() {
  try {
    return limitResponse(getUploadLimit());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  // The key is required: `null` hands the limit back to the environment and the
  // default, so an absent one must not read as a reset.
  if (typeof body !== "object" || body === null || !("maxFileMb" in body)) {
    return NextResponse.json({ error: "maxFileMb is required" }, { status: 400 });
  }
  const requested = (body as { maxFileMb: unknown }).maxFileMb;
  // A number, or null to clear; a string is the environment variable's form, not this route's.
  if (requested !== null && (typeof requested !== "number" || parseUploadMaxFileMb(requested) === null)) {
    return NextResponse.json({
      error: `maxFileMb must be a whole number from ${UPLOAD_MAX_FILE_MB_MIN} to ${UPLOAD_MAX_FILE_MB_MAX}, or null`,
    }, { status: 400 });
  }
  try {
    writeUploadMaxFileMb(requested === null ? null : (requested as number));
    return limitResponse(getUploadLimit());
  } catch (error) {
    return errorResponse(error);
  }
}
