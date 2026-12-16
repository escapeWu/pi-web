import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useWorkspaces, WORKSPACES_REVISION_STORAGE_KEY } = await jiti.import("./useWorkspaces.ts");

const answers = [];
const requests = [];
globalThis.fetch = async (url, init = {}) => {
  const method = init.method ?? "GET";
  requests.push({ url, method, body: init.body === undefined ? undefined : JSON.parse(init.body) });
  const answer = answers.shift();
  if (!answer) throw new Error(`no answer scripted for ${method} ${url}`);
  return answer();
};

const json = (status, body) => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const served = (state) => json(200, { state });
const refused = (status, error) => json(status, { error });
const wsState = (revision, roots = ["/home/u/workspace/default"]) => ({
  version: 1,
  revision,
  defaultKey: roots[0] ?? "",
  workspaces: roots.map((root, index) => ({ projectKey: root, root, addedAt: 100 + index })),
});

const storage = new Map();
const windowListeners = new Map();
const documentListeners = new Map();
let visibilityState = "visible";

globalThis.window = {
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  },
  addEventListener: (type, fn) => {
    const set = windowListeners.get(type) ?? new Set();
    set.add(fn);
    windowListeners.set(type, set);
  },
  removeEventListener: (type, fn) => {
    windowListeners.get(type)?.delete(fn);
  },
};

globalThis.document = {
  get visibilityState() {
    return visibilityState;
  },
  addEventListener: (type, fn) => {
    const set = documentListeners.get(type) ?? new Set();
    set.add(fn);
    documentListeners.set(type, set);
  },
  removeEventListener: (type, fn) => {
    documentListeners.get(type)?.delete(fn);
  },
};

async function settle(hook) {
  for (let index = 0; index < 5; index++) await new Promise((resolve) => setImmediate(resolve));
  hook.flush();
}

const mounted = [];
test.afterEach(() => {
  for (const hook of mounted.splice(0)) hook.unmount();
  assert.equal(answers.length, 0, "every scripted answer was used");
  requests.length = 0;
  storage.clear();
  windowListeners.clear();
  documentListeners.clear();
  visibilityState = "visible";
});

function render() {
  const hook = renderHook(useWorkspaces);
  mounted.push(hook);
  return hook;
}

test("initial GET adopts workspace state and sets loaded", async () => {
  const initial = wsState(1);
  answers.push(served(initial));
  const hook = render();
  assert.equal(hook.result.loaded, false);
  await settle(hook);
  assert.equal(hook.result.loaded, true);
  assert.equal(hook.result.error, null);
  assert.deepEqual(hook.result.state, initial);
  assert.deepEqual(requests.map((r) => `${r.method} ${r.url}`), ["GET /api/workspaces"]);
});

test("apply add and remove update state and broadcast revision; refused apply rolls back", async () => {
  answers.push(served(wsState(1)));
  const hook = render();
  await settle(hook);

  const afterAdd = wsState(2, ["/home/u/workspace/default", "/work/app"]);
  answers.push(served(afterAdd));
  assert.equal(await hook.result.apply({ action: "add", path: "/work/app" }), true);
  hook.flush();
  assert.deepEqual(hook.result.state, afterAdd);
  assert.equal(storage.get(WORKSPACES_REVISION_STORAGE_KEY), "2");

  const afterRemove = wsState(3, ["/home/u/workspace/default"]);
  answers.push(served(afterRemove));
  assert.equal(await hook.result.apply({ action: "remove", projectKey: "/work/app" }), true);
  hook.flush();
  assert.deepEqual(hook.result.state, afterRemove);
  assert.equal(storage.get(WORKSPACES_REVISION_STORAGE_KEY), "3");

  // Refused write returns false, sets error, and reloads server state.
  answers.push(refused(409, "The default workspace cannot be removed"), served(afterRemove));
  assert.equal(await hook.result.apply({ action: "remove", projectKey: "/home/u/workspace/default" }), false);
  await settle(hook);
  assert.equal(hook.result.error, "The default workspace cannot be removed");
  assert.deepEqual(hook.result.state, afterRemove);
  assert.deepEqual(requests.map((r) => r.method), ["GET", "POST", "POST", "POST", "GET"]);
});

test("noteRevision, storage events, and visibilitychange synchronize workspaces across windows", async () => {
  answers.push(served(wsState(2)));
  const hook = render();
  await settle(hook);

  // Equal revision is a no-op.
  hook.result.noteRevision(2);
  assert.equal(requests.length, 1);

  // Different revision refreshes.
  const rev3 = wsState(3, ["/home/u/workspace/default", "/work/b"]);
  answers.push(served(rev3));
  hook.result.noteRevision(3);
  await settle(hook);
  assert.deepEqual(hook.result.state, rev3);

  // Another tab writing WORKSPACES_REVISION_STORAGE_KEY triggers refresh when revision differs.
  const rev4 = wsState(4, ["/home/u/workspace/default", "/work/b", "/work/c"]);
  answers.push(served(rev4));
  for (const listener of windowListeners.get("storage") ?? []) {
    listener({ key: WORKSPACES_REVISION_STORAGE_KEY, newValue: "3" });
    listener({ key: "unrelated-key", newValue: "99" });
    listener({ key: WORKSPACES_REVISION_STORAGE_KEY, newValue: "4" });
  }
  await settle(hook);
  assert.deepEqual(hook.result.state, rev4);

  // Returning to a visible tab refreshes.
  visibilityState = "hidden";
  for (const listener of documentListeners.get("visibilitychange") ?? []) listener();
  assert.equal(requests.length, 3);

  visibilityState = "visible";
  const rev5 = wsState(5, ["/home/u/workspace/default"]);
  answers.push(served(rev5));
  for (const listener of documentListeners.get("visibilitychange") ?? []) listener();
  await settle(hook);
  assert.deepEqual(hook.result.state, rev5);
});
