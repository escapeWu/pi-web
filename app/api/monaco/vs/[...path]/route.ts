import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { monacoAssetRoot, resolveMonacoAsset } from "@/lib/monaco-assets";

// Monaco's AMD build for the file editor (lib/monaco-assets.ts). Behind the
// login like every /api route; the browser revalidates by ETag, so an upgrade
// of monaco-editor is picked up without a stale editor.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const root = monacoAssetRoot();
  if (!root) return NextResponse.json({ error: "monaco-editor is not installed" }, { status: 404 });
  const { path: segments } = await params;
  const asset = resolveMonacoAsset(root, segments);
  if (!asset) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const stat = fs.statSync(asset.filePath);
  const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const headers = {
    "Content-Type": asset.contentType,
    "Cache-Control": "private, no-cache",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
  };
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(new Uint8Array(await fs.promises.readFile(asset.filePath)), {
    headers: { ...headers, "Content-Length": String(stat.size) },
  });
}
