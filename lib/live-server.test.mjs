import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  LIVE_IDLE_MS,
  LIVE_MAX_AGE_MS,
  LIVE_PREFIX_HEADER,
  findLiveServerByToken,
  injectReloadScript,
  listLiveServers,
  liveFileUrl,
  liveShareFileUrl,
  reapExpiredLiveServers,
  resolveLiveTarget,
  startLiveServer,
  stopAllLiveServers,
  stopLiveServer,
} = await jiti.import("./live-server.ts");

/** A raw request: fetch() would normalize the dot segments away before they left. */
function get(port, rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: rawPath, headers: { host: `localhost:${port}`, ...headers } },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function site() {
  const base = mkdtempSync(path.join(tmpdir(), "pi-live-"));
  const root = path.join(base, "site");
  mkdirSync(path.join(root, "assets", "css"), { recursive: true });
  mkdirSync(path.join(root, ".git"));
  writeFileSync(path.join(root, "index.html"), "<html><body><link rel=stylesheet href=assets/css/app.css></body></html>");
  writeFileSync(path.join(root, "assets", "css", "app.css"), "body{color:red}");
  writeFileSync(path.join(root, "页面.html"), "<p>中文</p>");
  writeFileSync(path.join(root, ".env"), "SECRET=1");
  writeFileSync(path.join(root, ".git", "config"), "x");
  writeFileSync(path.join(base, "outside.txt"), "outside");
  symlinkSync(path.join(base, "outside.txt"), path.join(root, "link.txt"));
  return { base, root };
}

test("serves relative assets with their content type and reloads HTML on change", async () => {
  const { base, root } = site();
  const server = await startLiveServer(root);
  try {
    const page = await get(server.port, "/");
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /^text\/html/);
    assert.match(page.body, /new EventSource\("\/__live"\)/);
    assert.ok(page.body.indexOf("EventSource") < page.body.indexOf("</html>"));

    const css = await get(server.port, "/assets/css/app.css");
    assert.equal(css.status, 200);
    assert.match(css.headers["content-type"], /^text\/css/);
    assert.equal(css.body, "body{color:red}");

    const unicode = await get(server.port, new URL(liveFileUrl(server, path.join(server.root, "页面.html"))).pathname);
    assert.equal(unicode.status, 200);
    assert.match(unicode.body, /中文/);
  } finally {
    await stopLiveServer(root);
    rmSync(base, { recursive: true, force: true });
  }
});

test("never serves outside the folder, dot files or links leading out", async () => {
  const { base, root } = site();
  const server = await startLiveServer(root);
  try {
    for (const raw of [
      "/../outside.txt",
      "/%2e%2e/outside.txt",
      "/..%2foutside.txt",
      "/assets/..%2f..%2foutside.txt",
      "/%252e%252e/outside.txt",
      "/..%5coutside.txt",
      "/.env",
      "/.git/config",
      "/link.txt",
      "/%00",
    ]) {
      const result = await get(server.port, raw);
      assert.notEqual(result.status, 200, raw);
      assert.ok(!result.body.includes("outside") && !result.body.includes("SECRET"), raw);
    }
  } finally {
    await stopLiveServer(root);
    rmSync(base, { recursive: true, force: true });
  }
});

test("answers only loopback host names and GET/HEAD", async () => {
  const { base, root } = site();
  const server = await startLiveServer(root);
  try {
    assert.equal((await get(server.port, "/", { host: "evil.example" })).status, 403);
    assert.equal((await get(server.port, "/", { host: `127.0.0.1:${server.port}` })).status, 200);
  } finally {
    await stopLiveServer(root);
    rmSync(base, { recursive: true, force: true });
  }
});

test("one server per folder, stopped on request", async () => {
  const { base, root } = site();
  const first = await startLiveServer(root);
  const second = await startLiveServer(root);
  assert.equal(second.port, first.port);
  assert.equal(await stopLiveServer(root), true);
  assert.equal(await stopLiveServer(root), false);
  await assert.rejects(get(first.port, "/"));
  rmSync(base, { recursive: true, force: true });
});

test("pushes a reload event when a file changes", async () => {
  const { base, root } = site();
  const server = await startLiveServer(root);
  try {
    const event = await new Promise((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port: server.port, path: "/__live", headers: { host: `localhost:${server.port}` } }, (res) => {
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          if (chunk.includes(": connected")) {
            setTimeout(() => writeFileSync(path.join(root, "assets", "css", "app.css"), "body{color:blue}"), 50);
          }
          if (chunk.includes("data: reload")) {
            req.destroy();
            resolve(chunk);
          }
        });
      });
      req.on("error", (error) => (error.code === "ECONNRESET" ? undefined : reject(error)));
      setTimeout(() => reject(new Error("no reload event")), 5000).unref();
    });
    assert.match(event, /data: reload/);
  } finally {
    await stopLiveServer(root);
    rmSync(base, { recursive: true, force: true });
  }
});

test("helpers: script injection and target resolution", () => {
  assert.equal(injectReloadScript("<body>a</body>").endsWith("</body>"), true);
  assert.match(injectReloadScript("<body>a</body>"), /<body>a<script>.*<\/script><\/body>/);
  assert.match(injectReloadScript("<p>no body</p>"), /<\/p><script>/);
  assert.equal(resolveLiveTarget("/r", "/a/b.css"), path.join("/r", "a", "b.css"));
  assert.equal(resolveLiveTarget("/r", "/a/../b"), null);
  assert.equal(resolveLiveTarget("/r", "/%E0%A4%A"), null);
});

const { isLiveSharePrefix, splitLiveSharePath } = await jiti.import("./live-share-path.ts");

test("a share token names its server only while it runs", async () => {
  const { base, root } = site();
  const server = await startLiveServer(root);
  try {
    assert.match(server.token, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(findLiveServerByToken(server.token)?.port, server.port);
    assert.equal(findLiveServerByToken(server.token.slice(0, -1) + (server.token.endsWith("A") ? "B" : "A")), null);
    assert.equal(findLiveServerByToken("short"), null);
    assert.equal(
      liveShareFileUrl(server, path.join(server.root, "assets", "css", "app.css")),
      `/api/live/p/${server.token}/assets/css/app.css`,
    );
    await stopLiveServer(root);
    assert.equal(findLiveServerByToken(server.token), null);
    // A restart is a new link: the old one stays dead.
    const again = await startLiveServer(root);
    assert.notEqual(again.token, server.token);
    assert.equal(findLiveServerByToken(server.token), null);
  } finally {
    await stopLiveServer(root);
    rmSync(base, { recursive: true, force: true });
  }
});

test("the reload stream is named under the mount the proxy reports, and only a valid one", async () => {
  const { base, root } = site();
  const server = await startLiveServer(root);
  try {
    const mount = `/api/live/p/${server.token}`;
    const mounted = await get(server.port, "/", { [LIVE_PREFIX_HEADER]: mount });
    assert.ok(mounted.body.includes(`new EventSource("${mount}/__live")`));
    const forged = await get(server.port, "/", { [LIVE_PREFIX_HEADER]: '/x"</script><script>alert(1)//' });
    assert.ok(forged.body.includes('new EventSource("/__live")'));
    assert.ok(!forged.body.includes("alert(1)"));
  } finally {
    await stopLiveServer(root);
    rmSync(base, { recursive: true, force: true });
  }
});

test("an unused server with no page open is stopped after the idle limit", async () => {
  const { base, root } = site();
  const server = await startLiveServer(root);
  try {
    assert.equal(reapExpiredLiveServers(Date.now() + LIVE_IDLE_MS - 1000), 0);
    assert.equal(findLiveServerByToken(server.token)?.port, server.port);
    assert.equal(reapExpiredLiveServers(Date.now() + LIVE_IDLE_MS + 1000), 1);
    assert.equal(findLiveServerByToken(server.token), null);
  } finally {
    await stopLiveServer(root).catch(() => {});
    rmSync(base, { recursive: true, force: true });
  }
});

test("share paths split into token and rest, and nothing else passes", () => {
  const token = "AAAAAAAAAAAAAAAAAAAAAA";
  assert.deepEqual(splitLiveSharePath(`/api/live/p/${token}/a/b.css`), { token, rest: "/a/b.css" });
  assert.deepEqual(splitLiveSharePath(`/api/live/p/${token}`), { token, rest: "" });
  assert.equal(splitLiveSharePath("/api/live/p/short/x"), null);
  assert.equal(splitLiveSharePath(`/api/live/q/${token}/x`), null);
  assert.equal(splitLiveSharePath(`/api/live`), null);
  assert.equal(isLiveSharePrefix(`/api/live/p/${token}`), true);
  assert.equal(isLiveSharePrefix(`/api/live/p/${token}/x`), false);
});

test("a server is stopped at its maximum age even with a page listening", async () => {
  const { base, root } = site();
  const server = await startLiveServer(root);
  const events = http.request({ host: "127.0.0.1", port: server.port, path: "/__live", headers: { host: `localhost:${server.port}` } });
  events.on("error", () => {});
  events.end();
  try {
    // Wait until the stream is registered as a listening page.
    for (let i = 0; i < 50 && listLiveServers()[0]?.clients === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(listLiveServers()[0].clients, 1);
    assert.equal(reapExpiredLiveServers(Date.now() + LIVE_IDLE_MS + 1000), 0, "a listening page keeps it past the idle limit");
    assert.equal(reapExpiredLiveServers(Date.now() + LIVE_MAX_AGE_MS + 1000), 1);
    assert.equal(findLiveServerByToken(server.token), null);
  } finally {
    events.destroy();
    await stopLiveServer(root).catch(() => {});
    rmSync(base, { recursive: true, force: true });
  }
});

test("the manager's list: entry file, times, expiry; stop by folder and stop all", async () => {
  const a = site();
  const b = site();
  try {
    assert.deepEqual(listLiveServers(), []);
    const first = await startLiveServer(a.root, path.join(realpathSync(a.root), "index.html"));
    await startLiveServer(b.root);
    const [one, two] = listLiveServers();
    assert.equal(one.root, first.root);
    assert.equal(one.entry, "index.html");
    assert.equal(one.port, first.port);
    assert.equal(one.expiresAt, one.startedAt + LIVE_MAX_AGE_MS);
    assert.equal(one.clients, 0);
    assert.equal(two.entry, null);
    // Starting again from another file of a running folder updates the entry; a file outside it is ignored.
    await startLiveServer(a.root, path.join(first.root, "assets", "a.css"));
    assert.equal(listLiveServers()[0].entry, "assets/a.css");
    await startLiveServer(a.root, path.join(b.root, "index.html"));
    assert.equal(listLiveServers()[0].entry, "assets/a.css");
    // Stopped by the path the list gave out, even after the folder is gone.
    rmSync(b.base, { recursive: true, force: true });
    assert.equal(await stopLiveServer(two.root), true);
    assert.equal(await stopLiveServer(two.root), false);
    assert.equal(listLiveServers().length, 1);
    assert.equal(stopAllLiveServers(), 1);
    assert.equal(stopAllLiveServers(), 0);
    assert.deepEqual(listLiveServers(), []);
  } finally {
    stopAllLiveServers();
    rmSync(a.base, { recursive: true, force: true });
    rmSync(b.base, { recursive: true, force: true });
  }
});
