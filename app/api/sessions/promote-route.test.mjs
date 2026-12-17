import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { POST: promoteSession } = await jiti.import("./[id]/promote/route.ts");
const { GET: getSessionList } = await jiti.import("./route.ts");
const {
  invalidateSessionListCache,
  invalidateSessionPathCache,
  listAllSessions,
} = await jiti.import("../../../lib/session-reader.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

/** A scratch agent dir with a parent session and one settled subagent of it. */
async function scratchSubagent(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-promote-route-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousRegistry = globalThis.__piSessions;
  process.env.PI_CODING_AGENT_DIR = dir;
  process.env.HOME = join(dir, "home");
  process.env.USERPROFILE = join(dir, "home");
  invalidateSessionListCache();
  const parent = SessionManager.create(join(dir, "project"), join(dir, "sessions", "project"));
  parent.appendMessage({ role: "user", content: "Parent task", timestamp: Date.now() });
  const child = SessionManager.create(join(dir, "project"), join(dir, "sessions", "project"), { parentSession: parent.getSessionFile() });
  child.appendCustomEntry("pi-web:subagent", {
    version: 1,
    parentSessionId: parent.getSessionId(),
    parentSessionPath: parent.getSessionFile(),
    profile: "explore",
    description: "Review the diff",
    task: "Review the diff",
    runInBackground: false,
    createdAt: new Date().toISOString(),
    resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: ["read"], loadSkills: false, loadExtensions: false },
  });
  child.appendMessage({ role: "user", content: "Review the diff", timestamp: Date.now() });
  child.appendMessage({ role: "assistant", content: [{ type: "text", text: "looks fine" }], timestamp: Date.now() });
  child.appendCustomEntry("pi-web:subagent-result", { version: 1, status: "completed", result: "looks fine", completedAt: new Date().toISOString() });
  const id = child.getSessionId();
  const promoted = [];
  t.after(async () => {
    globalThis.__piSessions = previousRegistry;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    for (const sessionId of [id, parent.getSessionId(), ...promoted]) invalidateSessionPathCache(sessionId);
    invalidateSessionListCache();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, parentId: parent.getSessionId(), id, path: child.getSessionFile(), promoted };
}

const JSON_HEADERS = { host: "localhost", "Content-Type": "application/json" };

function post(id, headers = JSON_HEADERS) {
  return promoteSession(
    new Request(`http://localhost/api/sessions/${id}/promote`, { method: "POST", headers, body: "{}" }),
    { params: Promise.resolve({ id }) },
  );
}

test("promotes a subagent into a listed top-level session of the same project", async (t) => {
  const source = await scratchSubagent(t);
  const response = await post(source.id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  source.promoted.push(body.sessionId);
  assert.notEqual(body.sessionId, source.id);
  assert.equal(body.session.id, body.sessionId);
  assert.equal(body.session.relation, undefined, "a root, not a subagent or a fork");
  assert.equal(body.session.parentSessionId, undefined);
  assert.equal(body.session.cwd, join(source.dir, "project"));
  assert.equal(body.session.firstMessage, "Review the diff");

  const list = await (await getSessionList(new Request("http://localhost/api/sessions"))).json();
  const listed = list.sessions.find((session) => session.id === body.sessionId);
  assert.ok(listed, "the list has the promoted session");
  assert.equal(listed.relation, undefined);
  // Its own family, not folded into the parent's.
  assert.equal(list.sessions.find((session) => session.id === source.id).relation?.kind, "subagent");
  assert.ok((await listAllSessions()).some((session) => session.id === body.sessionId));
});

test("refusals: a session that is not a subagent, unknown session, no JSON content type", async (t) => {
  const source = await scratchSubagent(t);
  const notSubagent = await post(source.parentId);
  assert.equal(notSubagent.status, 409);
  assert.equal((await notSubagent.json()).code, "not_subagent");

  const missing = await post("no-such-session");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, "not_found");

  const plain = await post(source.id, { host: "localhost", "Content-Type": "text/plain" });
  assert.equal(plain.status, 415);
  assert.equal((await plain.json()).code, "request-denied");
});
