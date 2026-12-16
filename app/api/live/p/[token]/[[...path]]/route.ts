import { NextResponse } from "next/server";
import { LIVE_PREFIX_HEADER, findLiveServerByToken } from "@/lib/live-server";
import { liveSharePrefix, splitLiveSharePath } from "@/lib/live-share-path";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// A live preview for a browser that is not on the machine running Pi Web: the
// request is relayed to the folder's loopback server. `proxy.ts` lets this path
// past the login (an iframe's asset requests carry no cookie), so the random
// token in the path is the only credential: whoever holds the link sees the
// folder until Go Live is stopped or idles out.
//
// Whatever the page is, it must never run as Pi Web: with the session cookie it
// could call every /api route, the terminal included. The CSP `sandbox` header
// gives each response an opaque origin whether it is framed or opened in a tab,
// and `Access-Control-Allow-Origin: *` lets that opaque origin read its own
// folder's files (module scripts, fonts, fetch, the reload stream). Nothing
// here is cookie-based, so the wildcard exposes no more than the link does.

const FORWARDED_RESPONSE_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"];
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

async function relay(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const parts = splitLiveSharePath(url.pathname);
  if (!parts) return notFound();
  const server = findLiveServerByToken(parts.token);
  if (!server) return notFound();

  // Without the trailing slash the page's relative URLs would resolve beside the token.
  if (parts.rest === "") {
    return new Response(null, {
      status: 308,
      headers: { Location: `${url.pathname}/${url.search}`, "Cache-Control": "no-store" },
    });
  }

  const forwarded: Record<string, string> = {
    [LIVE_PREFIX_HEADER]: liveSharePrefix(parts.token),
  };
  const range = request.headers.get("range");
  if (range) forwarded.range = range;

  let upstream: Response;
  try {
    upstream = await fetch(`http://127.0.0.1:${server.port}${parts.rest}${url.search}`, {
      method: request.method,
      headers: forwarded,
      redirect: "manual",
      signal: request.signal,
    });
  } catch {
    return new Response("Live server unavailable", { status: 502, headers: { "Cache-Control": "no-store" } });
  }

  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy": SANDBOX,
    "Access-Control-Allow-Origin": "*",
    // The token is in the URL: a page must not hand it to the hosts it loads from.
    "Referrer-Policy": "no-referrer",
    // The reload stream must reach the browser as it is written.
    "X-Accel-Buffering": "no",
  });
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new NextResponse(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers,
  });
}

export const GET = relay;
export const HEAD = relay;
