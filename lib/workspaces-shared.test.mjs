import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  MAX_WORKSPACES,
  emptyWorkspacesState,
  normalizeWorkspacesState,
  parseWorkspacesRequest,
} = await jiti.import("./workspaces-shared.ts");

test("an empty state normalizes and drops malformed entries and duplicates", () => {
  assert.deepEqual(emptyWorkspacesState(), { version: 1, revision: 0, defaultKey: "", workspaces: [] });
  const state = normalizeWorkspacesState({
    version: 1,
    revision: 3,
    defaultKey: "/home/u/workspace/default",
    workspaces: [
      { projectKey: "/home/u/workspace/default", root: "/home/u/workspace/default", addedAt: 10 },
      { projectKey: "/home/u/workspace/default", root: "/home/u/workspace/default", addedAt: 11 },
      { projectKey: "/work/a", root: "/work/a", addedAt: 12 },
      { projectKey: "", root: "/work/b", addedAt: 13 },
      { projectKey: "__proto__", root: "/work/c", addedAt: 14 },
      { projectKey: "/work/d", root: "/work/d", addedAt: -1 },
      "junk",
    ],
  });
  assert.deepEqual(state?.workspaces.map((workspace) => workspace.projectKey), [
    "/home/u/workspace/default",
    "/work/a",
  ]);
  assert.equal(state?.defaultKey, "/home/u/workspace/default");
  assert.equal(state?.revision, 3);
  assert.equal(normalizeWorkspacesState({ version: 2, revision: 0, workspaces: [] }), null);
  assert.equal(normalizeWorkspacesState({ version: 1, revision: -1, workspaces: [] }), null);
  assert.equal(normalizeWorkspacesState(null), null);
});

test("requests accept add and remove only, with a usable path or key", () => {
  assert.deepEqual(parseWorkspacesRequest({ action: "add", path: "/work/a" }), {
    ok: true,
    request: { action: "add", path: "/work/a" },
  });
  assert.deepEqual(parseWorkspacesRequest({ action: "remove", projectKey: "/work/a" }), {
    ok: true,
    request: { action: "remove", projectKey: "/work/a" },
  });
  for (const body of [
    null,
    [],
    { action: "add" },
    { action: "add", path: "   " },
    { action: "remove" },
    { action: "remove", projectKey: "__proto__" },
    { action: "rename" },
  ]) {
    assert.equal(parseWorkspacesRequest(body).ok, false, JSON.stringify(body));
  }
  assert.ok(MAX_WORKSPACES >= 1);
});
