import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-edit-route-")));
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
const { GET, POST } = await jiti.import("./[...path]/route.ts");
const { encodeFilePathForApi } = await jiti.import("../../../lib/file-paths.ts");
const { NextRequest } = await jiti.import("next/server");

function fixture(contents = "line one\nline two\n") {
  const directory = fs.mkdtempSync(path.join(base, "files-"));
  globalThis.__piAllowedRootsCache = { roots: new Set([directory]), expiresAt: Date.now() + 60_000 };
  const file = path.join(directory, "notes.md");
  fs.writeFileSync(file, contents);
  return { directory, file };
}

function params(filePath) {
  const encoded = encodeFilePathForApi(filePath);
  return { encoded, context: { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) } };
}

async function readForEdit(filePath) {
  const { encoded, context } = params(filePath);
  return GET(new NextRequest(`http://localhost/api/files/${encoded}?type=edit`, { headers: { host: "localhost" } }), context);
}

async function save(filePath, body, contentType = "application/json") {
  const { encoded, context } = params(filePath);
  return POST(new NextRequest(`http://localhost/api/files/${encoded}?type=save`, {
    method: "POST",
    headers: { host: "localhost", "content-type": contentType },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }), context);
}

test("reads a file for editing and saves it back when it is unchanged on disk", async () => {
  const { file } = fixture();
  const opened = await readForEdit(file);
  assert.equal(opened.status, 200);
  const { content, version } = await opened.json();
  assert.equal(content, "line one\nline two\n");
  assert.match(version, /^\d+:/);

  const saved = await save(file, { content: "line one\nedited\n", baseVersion: version });
  assert.equal(saved.status, 200);
  const result = await saved.json();
  assert.equal(fs.readFileSync(file, "utf8"), "line one\nedited\n");
  assert.equal(result.size, Buffer.byteLength("line one\nedited\n"));
  assert.notEqual(result.version, version);
});

test("refuses to overwrite a file that changed since it was opened, unless told to", async () => {
  const { file } = fixture();
  const { version } = await (await readForEdit(file)).json();
  fs.writeFileSync(file, "changed by the agent, and longer\n");

  const refused = await save(file, { content: "mine\n", baseVersion: version });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).reason, "conflict");
  assert.equal(fs.readFileSync(file, "utf8"), "changed by the agent, and longer\n");

  const forced = await save(file, { content: "mine\n", baseVersion: null });
  assert.equal(forced.status, 200);
  assert.equal(fs.readFileSync(file, "utf8"), "mine\n");
});

test("concurrent saves from the same version allow only one write", async () => {
  const { file } = fixture();
  const { version } = await (await readForEdit(file)).json();
  const responses = await Promise.all([
    save(file, { content: "first replacement\n", baseVersion: version }),
    save(file, { content: "second replacement, longer\n", baseVersion: version }),
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  assert.equal(fs.readFileSync(file, "utf8"), "first replacement\n");
});

test("keeps the file's mode and a UTF-8 byte order mark", async () => {
  const { file } = fixture("\uFEFFwith bom\r\n");
  fs.chmodSync(file, 0o640);
  const { content, version } = await (await readForEdit(file)).json();
  assert.equal(content, "\uFEFFwith bom\r\n");
  assert.equal((await save(file, { content: content.replace("bom", "BOM"), baseVersion: version })).status, 200);
  assert.deepEqual(fs.readFileSync(file).subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  assert.equal(fs.readFileSync(file, "utf8"), "\uFEFFwith BOM\r\n");
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
});

test("binary and non-UTF-8 files are not offered for editing", async () => {
  const { directory } = fixture();
  const binary = path.join(directory, "data.txt");
  fs.writeFileSync(binary, Buffer.from([0x61, 0x00, 0x62]));
  const latin1 = path.join(directory, "latin1.txt");
  fs.writeFileSync(latin1, Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  const binaryResponse = await readForEdit(binary);
  assert.equal(binaryResponse.status, 422);
  assert.equal((await binaryResponse.json()).reason, "binary");
  const latin1Response = await readForEdit(latin1);
  assert.equal(latin1Response.status, 422);
  assert.equal((await latin1Response.json()).reason, "not-utf8");
});

test("files outside the roots, and links leading out of them, are neither read for editing nor written", async () => {
  const { directory } = fixture();
  const outsideDirectory = fs.mkdtempSync(path.join(base, "outside-"));
  const outside = path.join(outsideDirectory, "secret.txt");
  fs.writeFileSync(outside, "secret\n");
  const link = path.join(directory, "link.txt");
  fs.symlinkSync(outside, link);

  for (const target of [outside, link]) {
    assert.equal((await readForEdit(target)).status, 403);
    assert.equal((await save(target, { content: "pwned\n", baseVersion: null })).status, 403);
  }
  assert.equal(fs.readFileSync(outside, "utf8"), "secret\n");
});

test("a save needs a JSON body naming content and baseVersion, and an existing file", async () => {
  const { directory, file } = fixture();
  assert.equal((await save(file, "content=x", "application/x-www-form-urlencoded")).status, 415);
  assert.equal((await save(file, { content: 1, baseVersion: null })).status, 400);
  assert.equal((await save(file, { content: "x" })).status, 400);
  assert.equal((await save(path.join(directory, "new.txt"), { content: "x", baseVersion: null })).status, 403);
  assert.equal(fs.existsSync(path.join(directory, "new.txt")), false);
  assert.equal(fs.readFileSync(file, "utf8"), "line one\nline two\n");
});
