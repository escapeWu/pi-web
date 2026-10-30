import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  injectReloadScript,
  liveFileUrl,
  resolveLiveTarget,
  startLiveServer,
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
