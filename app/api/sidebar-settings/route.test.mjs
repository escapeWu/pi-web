import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-sidebar-settings-route-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, PUT } = await jiti.import("./route.ts");

const preferencePath = path.join(agentDir, "pi-web-recent-sessions.json");

function put(body, headers = { host: "localhost", "Content-Type": "application/json" }) {
  return PUT(new Request("http://localhost/api/sidebar-settings", {
    method: "PUT",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

test("saves the recent-sessions limit for this instance", async () => {
  assert.deepEqual(await (await GET()).json(), { recentSessions: 5, default: 5, min: 1, max: 10 });

  const saved = await put({ recentSessions: 3 });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { recentSessions: 3, default: 5, min: 1, max: 10 });
  assert.deepEqual(JSON.parse(await readFile(preferencePath, "utf8")), { recentSessions: 3 });
  assert.deepEqual(await (await GET()).json(), { recentSessions: 3, default: 5, min: 1, max: 10 });

  // The bounds are the whole range, both ends included.
  assert.deepEqual(await (await put({ recentSessions: 1 })).json(), { recentSessions: 1, default: 5, min: 1, max: 10 });
  assert.deepEqual(await (await put({ recentSessions: 10 })).json(), { recentSessions: 10, default: 5, min: 1, max: 10 });

  // null hands the limit back to the default.
  assert.deepEqual(await (await put({ recentSessions: null })).json(), { recentSessions: 5, default: 5, min: 1, max: 10 });
  assert.deepEqual(JSON.parse(await readFile(preferencePath, "utf8")), { recentSessions: 5 });
});

test("refuses a limit outside 1-10, a foreign origin and a non-JSON body", async () => {
  for (const recentSessions of [0, -1, 11, 2.5, "3", true, {}, []]) {
    assert.equal((await put({ recentSessions })).status, 400, String(recentSessions));
  }
  assert.equal((await put({})).status, 400, "a missing recentSessions is not a reset");
  assert.equal((await put("{")).status, 400);
  assert.equal((await put({ recentSessions: 4 }, { host: "localhost", "Content-Type": "text/plain" })).status, 415);
  assert.equal((await put({ recentSessions: 4 }, { host: "localhost", origin: "https://evil.example", "Content-Type": "application/json" })).status, 403);
  // A refused request changes nothing.
  await writeFile(preferencePath, JSON.stringify({ recentSessions: 7 }));
  assert.equal((await put({ recentSessions: 0 })).status, 400);
  assert.deepEqual(JSON.parse(await readFile(preferencePath, "utf8")), { recentSessions: 7 });
});

test("a broken or out-of-range file reads as the default", async () => {
  await writeFile(preferencePath, "{not json");
  assert.equal((await (await GET()).json()).recentSessions, 5);
  await writeFile(preferencePath, JSON.stringify({ recentSessions: 99 }));
  assert.equal((await (await GET()).json()).recentSessions, 5);
  await writeFile(preferencePath, JSON.stringify({ recentSessions: "4" }));
  assert.equal((await (await GET()).json()).recentSessions, 5, "a string is not a limit");
});
