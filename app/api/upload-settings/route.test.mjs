import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-upload-settings-route-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousMaxFileMb = process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
process.env.PI_CODING_AGENT_DIR = agentDir;
delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
test.after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousMaxFileMb === undefined) delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
  else process.env.PI_WEB_UPLOAD_MAX_FILE_MB = previousMaxFileMb;
  await rm(agentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, PUT } = await jiti.import("./route.ts");

const preferencePath = path.join(agentDir, "pi-web-uploads.json");

function put(body, headers = { host: "localhost", "Content-Type": "application/json" }) {
  return PUT(new Request("http://localhost/api/upload-settings", {
    method: "PUT",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

test("saves the upload limit for this instance, and the default as no file", async () => {
  assert.deepEqual(await (await GET()).json(), { maxFileMb: 100, source: "default", min: 1, max: 100 });

  const saved = await put({ maxFileMb: 25 });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { maxFileMb: 25, source: "setting", min: 1, max: 100 });
  assert.deepEqual(JSON.parse(await readFile(preferencePath, "utf8")), { maxFileMb: 25 });
  assert.deepEqual(await (await GET()).json(), { maxFileMb: 25, source: "setting", min: 1, max: 100 });

  // null hands the limit back to the environment and the default.
  assert.deepEqual(await (await put({ maxFileMb: null })).json(), { maxFileMb: 100, source: "default", min: 1, max: 100 });
  await assert.rejects(readFile(preferencePath, "utf8"), { code: "ENOENT" });
});

test("reports the environment as the source until this instance saves its own limit", async (t) => {
  process.env.PI_WEB_UPLOAD_MAX_FILE_MB = "75";
  t.after(() => { delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB; });

  assert.deepEqual(await (await GET()).json(), { maxFileMb: 75, source: "environment", min: 1, max: 100 });
  assert.deepEqual(await (await put({ maxFileMb: 10 })).json(), { maxFileMb: 10, source: "setting", min: 1, max: 100 });
  assert.deepEqual(await (await put({ maxFileMb: null })).json(), { maxFileMb: 75, source: "environment", min: 1, max: 100 });
});

test("refuses a limit outside 1-100 MiB, a foreign origin and a non-JSON body", async () => {
  for (const maxFileMb of [0, -1, 101, 1.5, "25", true, {}]) {
    assert.equal((await put({ maxFileMb })).status, 400, String(maxFileMb));
  }
  assert.equal((await put({})).status, 400, "a missing maxFileMb is not a reset");
  assert.equal((await put("{")).status, 400);
  assert.equal((await put({ maxFileMb: 25 }, { host: "localhost", "Content-Type": "text/plain" })).status, 415);
  assert.equal((await put({ maxFileMb: 25 }, { host: "localhost", origin: "https://evil.example", "Content-Type": "application/json" })).status, 403);
  // A refused request changes nothing.
  await assert.rejects(readFile(preferencePath, "utf8"), { code: "ENOENT" });
  await writeFile(preferencePath, JSON.stringify({ maxFileMb: 40 }));
  assert.equal((await put({ maxFileMb: 0 })).status, 400);
  assert.deepEqual(JSON.parse(await readFile(preferencePath, "utf8")), { maxFileMb: 40 });
});
