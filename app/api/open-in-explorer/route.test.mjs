import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-open-in-explorer-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, POST } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/allowed-roots.ts");

test.after(() => rm(agentDir, { recursive: true, force: true }));

function post(body, headers = {}) {
  return POST(new Request("http://localhost:30141/api/open-in-explorer", {
    method: "POST",
    headers: { "Content-Type": "application/json", Host: "localhost:30141", ...headers },
    body: JSON.stringify(body),
  }));
}

function open(cwd, host = "localhost:30141") {
  return post({ cwd }, { Host: host });
}

const localHeaders = { "x-forwarded-for": "::ffff:127.0.0.1" };

function openFile(target, headers = localHeaders) {
  return post({ path: target, action: "open-file" }, headers);
}

test("rejects a path outside the allowed roots before looking at it", async (t) => {
  const outside = await mkdtemp(path.join(os.tmpdir(), "pi-web-open-in-explorer-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));

  // Existing and missing paths answer the same, so the route is no existence oracle.
  for (const cwd of [outside, path.join(outside, "missing")]) {
    const response = await open(cwd);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "access-denied" });
  }
});

test("refuses requests that are not addressed to this machine", async () => {
  const response = await open(os.tmpdir(), "192.168.1.20:30141");
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "remote" });
});

test("a reveal is checked against the allowed roots as an open is", async (t) => {
  const outside = await mkdtemp(path.join(os.tmpdir(), "pi-web-open-in-explorer-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const response = await post({ reveal: path.join(outside, "a.txt") });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "access-denied" });
});

test("the desktop file action rejects remote browser traffic even when proxied to a local Host", async () => {
  for (const headers of [
    { ...localHeaders, "x-forwarded-host": "pi-web.example.com" },
    { "x-forwarded-for": "192.168.1.20" },
    {},
  ]) {
    const availability = await GET(new Request("http://localhost:30141/api/open-in-explorer", {
      headers: { Host: "localhost:30141", ...headers },
    }));
    assert.equal((await availability.json()).canOpenFile, false);
    const response = await openFile(os.tmpdir(), headers);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "remote" });
  }
  const local = await GET(new Request("http://localhost:30141/api/open-in-explorer", {
    headers: { Host: "localhost:30141", ...localHeaders },
  }));
  assert.equal((await local.json()).canOpenFile, true);
});

test("open-file sends one allowed regular file to the system opener and rejects other targets", async (t) => {
  const root = path.join(agentDir, "workspace");
  const file = path.join(root, "settings & notes.json");
  const outside = path.join(agentDir, "outside.json");
  const link = path.join(root, "link.json");
  await mkdir(root);
  await writeFile(file, "{}");
  await writeFile(outside, "{}");
  allowFileRoot(root);

  const execute = t.mock.method(childProcess, "execFile", (_command, _args, _options, done) => done(null));
  const spawn = t.mock.method(childProcess, "spawn", () => {
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    execute.mock.restore();
    spawn.mock.restore();
    syncBuiltinESMExports();
  });

  const targets = [
    [root, 400, "not-a-file"],
    [outside, 403, "access-denied"],
    [`${root}${path.sep}workspace${path.sep}..${path.sep}workspace${path.sep}settings & notes.json`, 403, "access-denied"],
  ];
  if (process.platform !== "win32") {
    await symlink(outside, link);
    targets.push([link, 403, "access-denied"]);
  }
  for (const [target, status, error] of targets) {
    const response = await openFile(target);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
  }
  const launch = process.platform === "linux" ? spawn : execute;
  assert.equal(execute.mock.callCount() + spawn.mock.callCount(), 0);

  const response = await openFile(file);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { opened: true });
  assert.equal(launch.mock.callCount(), 1);
  const [command, args, options] = launch.mock.calls[0].arguments;
  const resolved = await realpath(file);
  if (process.platform === "win32") {
    assert.equal(command, "powershell.exe");
    assert.equal(options.env.PI_WEB_OPEN_FILE_PATH, resolved);
  } else {
    assert.equal(command, process.platform === "darwin" ? "open" : "xdg-open");
    assert.deepEqual(args, [resolved]);
  }
});
