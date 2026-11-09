import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-entry-route-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRoots = globalThis.__piAllowedRootsCache;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piAllowedRootsCache = previousRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { POST } = await jiti.import("./[...path]/route.ts");
const { encodeFilePathForApi } = await jiti.import("../../../lib/file-paths.ts");
const { NextRequest } = await jiti.import("next/server");

const root = path.join(base, "project");
fs.mkdirSync(root);
globalThis.__piAllowedRootsCache = { roots: new Set([root]), expiresAt: Date.now() + 600_000 };

function call(target, type, body) {
  const encoded = encodeFilePathForApi(target);
  return POST(new NextRequest(`http://localhost/api/files/${encoded}?type=${type}`, {
    method: "POST",
    headers: { host: "localhost", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) });
}

test("create, rename and delete work inside an allowed root", async () => {
  assert.equal((await call(root, "create", { name: "a.txt", kind: "file" })).status, 200);
  assert.equal((await call(root, "create", { name: "d", kind: "directory" })).status, 200);
  assert.equal((await call(root, "create", { name: "a.txt", kind: "file" })).status, 409);
  assert.equal((await call(path.join(root, "a.txt"), "rename", { name: "b.txt" })).status, 200);
  assert.ok(fs.existsSync(path.join(root, "b.txt")));
  assert.equal((await call(path.join(root, "b.txt"), "delete")).status, 200);
  assert.equal((await call(path.join(root, "d"), "delete")).status, 200);
  assert.deepEqual(fs.readdirSync(root), []);
});

test("nothing is written outside the allowed roots, and a root itself stays", async () => {
  const outside = path.join(base, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "x"), "x");
  assert.equal((await call(outside, "create", { name: "n", kind: "file" })).status, 403);
  assert.equal((await call(path.join(outside, "x"), "delete")).status, 403);
  assert.equal((await call(path.join(outside, "x"), "rename", { name: "y" })).status, 403);
  assert.ok(fs.existsSync(path.join(outside, "x")));
  assert.equal((await call(root, "delete")).status, 403);
  assert.equal((await call(root, "rename", { name: "renamed" })).status, 403);
  assert.ok(fs.existsSync(root));
});

test("a link inside a root is deleted itself, never followed out", async () => {
  const outside = path.join(base, "outside2");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep"), "x");
  fs.symlinkSync(outside, path.join(root, "link"));
  assert.equal((await call(path.join(root, "link"), "delete")).status, 200);
  assert.ok(fs.existsSync(path.join(outside, "keep")));
  assert.equal(fs.existsSync(path.join(root, "link")), false);
});

test("a name with a slash is refused", async () => {
  assert.equal((await call(root, "create", { name: "../evil", kind: "file" })).status, 400);
  assert.equal((await call(root, "create", { name: "x", kind: "socket" })).status, 400);
});
