import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// Isolate the agent dir and HOME before the route module reads them: the
// route's first GET creates the default workspace under HOME.
const sandbox = mkdtempSync(join(tmpdir(), "pi-web-workspaces-route-"));
const previousHome = process.env.HOME;
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.HOME = join(sandbox, "home");
process.env.PI_CODING_AGENT_DIR = join(sandbox, "agent");
mkdirSync(process.env.HOME, { recursive: true });
mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

test.after(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(sandbox, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, POST } = await jiti.import("./route.ts");

const JSON_HEADERS = { host: "localhost", "Content-Type": "application/json" };

function post(body) {
  return POST(new Request("http://localhost/api/workspaces", {
    method: "POST",
    headers: JSON_HEADERS,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

test("GET answers with the default workspace, created under ~/workspace/default", async () => {
  const response = await GET();
  assert.equal(response.status, 200);
  const { state } = await response.json();
  assert.equal(state.workspaces.length, 1);
  assert.equal(state.defaultKey, state.workspaces[0].projectKey);
  assert.equal(state.workspaces[0].root, realpathSync(join(process.env.HOME, "workspace", "default")));
  assert.equal(statSync(state.workspaces[0].root).isDirectory(), true);
});

test("POST adds a picked directory and removes a workspace without touching the directory", async () => {
  const projectDir = join(sandbox, "picked");
  mkdirSync(projectDir);
  const added = await post({ action: "add", path: projectDir });
  assert.equal(added.status, 200);
  const addedState = (await added.json()).state;
  const workspace = addedState.workspaces.find((entry) => entry.root === realpathSync(projectDir));
  assert.ok(workspace);

  const removed = await post({ action: "remove", projectKey: workspace.projectKey });
  assert.equal(removed.status, 200);
  const removedState = (await removed.json()).state;
  assert.equal(removedState.workspaces.some((entry) => entry.projectKey === workspace.projectKey), false);
  // The folder itself is untouched.
  assert.equal(statSync(projectDir).isDirectory(), true);
});

test("POST refuses the default workspace's removal and malformed requests", async () => {
  const { state } = await (await GET()).json();
  const refused = await post({ action: "remove", projectKey: state.defaultKey });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).reason, "default-workspace");

  const missing = await post({ action: "add", path: join(sandbox, "nope") });
  assert.equal(missing.status, 400);

  const bad = await post({ action: "rename" });
  assert.equal(bad.status, 400);
});
