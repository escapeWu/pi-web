import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-live-route-")));
process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const { GET, POST, DELETE } = await jiti.import("./route.ts");
const { GET: relay } = await jiti.import("./p/[token]/[[...path]]/route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/allowed-roots.ts");
const { stopAllLiveServers } = await jiti.import("../../../lib/live-server.ts");
allowFileRoot(root);

const site = path.join(root, "site");
fs.mkdirSync(path.join(site, "assets"), { recursive: true });
const page = path.join(site, "index.html");
fs.writeFileSync(page, "<html><body><link rel=stylesheet href=assets/app.css></body></html>");
fs.writeFileSync(path.join(site, "assets", "app.css"), "body{color:red}");

const local = (url, init) => new Request(url, { ...init, headers: { host: "localhost:8888", ...init?.headers } });
const remote = (url, init) => new Request(url, { ...init, headers: { host: "pi.example.test", ...init?.headers } });
const post = (request) => POST(new Request(request, {
  method: "POST",
  headers: { "Content-Type": "application/json", host: new URL(request).host },
  body: JSON.stringify({ path: page }),
}));
const remove = (request, body) => DELETE(new Request(request, {
  method: "DELETE",
  headers: { "Content-Type": "application/json", host: new URL(request).host },
  body: JSON.stringify(body),
}));

test.after(() => {
  stopAllLiveServers();
  fs.rmSync(root, { recursive: true, force: true });
});

test("local and remote browsers get the right Go Live address, and the remote path is sandboxed", async () => {
  const localStart = await post("http://localhost:8888/api/live");
  const localBody = await localStart.json();
  assert.equal(localBody.remote, false);
  assert.match(localBody.url, /^http:\/\/localhost:\d+\/index\.html$/);
  const direct = await fetch(localBody.url);
  assert.equal(direct.status, 200);
  assert.match(await direct.text(), /<link rel=stylesheet href=assets\/app.css>/);

  const remoteStart = await post("http://pi.example.test/api/live");
  const remoteBody = await remoteStart.json();
  assert.equal(remoteBody.remote, true);
  assert.match(remoteBody.url, /^\/api\/live\/p\/[A-Za-z0-9_-]{22}\/index\.html$/);

  const shared = await relay(remote(`http://pi.example.test${remoteBody.url}`));
  assert.equal(shared.status, 200);
  assert.match(shared.headers.get("content-security-policy"), /^sandbox /);
  assert.doesNotMatch(shared.headers.get("content-security-policy"), /allow-same-origin/);
  assert.equal(shared.headers.get("access-control-allow-origin"), "*");
  assert.equal(shared.headers.get("referrer-policy"), "no-referrer");
  assert.match(await shared.text(), /<link rel=stylesheet href=assets\/app.css>/);

  const asset = await relay(remote(`http://pi.example.test${remoteBody.url.replace("index.html", "assets/app.css")}`));
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type"), /^text\/css/);
  assert.equal(await asset.text(), "body{color:red}");

  const listLocal = await (await GET(local("http://localhost:8888/api/live"))).json();
  const listRemote = await (await GET(remote("http://pi.example.test/api/live"))).json();
  assert.equal(listLocal.remote, false);
  assert.equal(listRemote.remote, true);
  assert.equal(listLocal.servers[0].root, site);
  assert.equal(listLocal.servers[0].entry, "index.html");
  assert.equal(listLocal.servers[0].url, localBody.url);
  assert.equal(listRemote.servers[0].url, remoteBody.url);

  const stopped = await (await remove("http://localhost:8888/api/live", { root: listLocal.servers[0].root })).json();
  assert.equal(stopped.stopped, true);
  assert.equal((await relay(remote(`http://pi.example.test${remoteBody.url}`))).status, 404);
});

test("non-HTML files and files outside the allowed roots are refused", async () => {
  const css = await POST(new Request("http://localhost:8888/api/live", {
    method: "POST",
    headers: { "Content-Type": "application/json", host: "localhost:8888" },
    body: JSON.stringify({ path: path.join(site, "assets", "app.css") }),
  }));
  assert.equal(css.status, 400);
  const outside = await POST(new Request("http://localhost:8888/api/live", {
    method: "POST",
    headers: { "Content-Type": "application/json", host: "localhost:8888" },
    body: JSON.stringify({ path: path.join(os.tmpdir(), "not-allowed-live.html") }),
  }));
  assert.equal(outside.status, 403);
});
