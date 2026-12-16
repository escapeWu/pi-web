import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const jiti = createJiti(import.meta.url);
const {
  defaultWorkspaceDir,
  getWorkspacesRevision,
  readWorkspacesState,
  updateWorkspacesState,
} = await jiti.import("./workspaces.ts");

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "pi-web-workspaces-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const agentDir = join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  const statePath = join(agentDir, "pi-web-workspaces.json");
  return { root, home, statePath };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

test("first read creates ~/workspace/default and records it as the default workspace", async (t) => {
  const { home, statePath } = sandbox(t);
  const state = await readWorkspacesState(statePath, home);
  const expectedDir = defaultWorkspaceDir(home);
  assert.equal(expectedDir, join(home, "workspace", "default"));
  assert.equal(statSync(expectedDir).isDirectory(), true);
  assert.equal(state.workspaces.length, 1);
  assert.equal(state.defaultKey, state.workspaces[0].projectKey);
  assert.equal(state.workspaces[0].root, realpathSync(expectedDir));
  assert.equal(state.revision, 1);

  // A second read leaves the file alone.
  const again = await readWorkspacesState(statePath, home);
  assert.deepEqual(again, state);
  assert.equal(getWorkspacesRevision(statePath), state.revision);
});

test("adding binds an existing directory once and removing keeps the directory", async (t) => {
  const { root, home, statePath } = sandbox(t);
  const first = await readWorkspacesState(statePath, home);
  const projectDir = join(root, "project-a");
  mkdirSync(projectDir);

  const added = await updateWorkspacesState({ action: "add", path: projectDir }, statePath, home);
  assert.equal(added.workspaces.length, 2);
  const workspace = added.workspaces[1];
  assert.equal(workspace.root, realpathSync(projectDir));
  assert.equal(workspace.projectKey, realpathSync(projectDir));
  assert.equal(added.revision, first.revision + 1);

  // Adding the same directory again changes nothing.
  const duplicate = await updateWorkspacesState({ action: "add", path: `${projectDir}/` }, statePath, home);
  assert.deepEqual(duplicate, added);

  // Removing takes the entry only: the directory stays.
  const removed = await updateWorkspacesState({ action: "remove", projectKey: workspace.projectKey }, statePath, home);
  assert.deepEqual(removed.workspaces.map((entry) => entry.root), [first.workspaces[0].root]);
  assert.equal(statSync(projectDir).isDirectory(), true);
  assert.equal(removed.revision, added.revision + 1);

  const document = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(document.defaultKey, first.defaultKey);
  assert.equal(document.workspaces.length, 1);
});

test("the default workspace cannot be removed, and a missing directory or regular file is refused", async (t) => {
  const { root, home, statePath } = sandbox(t);
  const state = await readWorkspacesState(statePath, home);
  await assert.rejects(
    updateWorkspacesState({ action: "remove", projectKey: state.defaultKey }, statePath, home),
    (error) => error.reason === "default-workspace",
  );
  await assert.rejects(
    updateWorkspacesState({ action: "add", path: join(root, "missing") }, statePath, home),
    (error) => error.reason === "invalid-request",
  );
  const file = join(root, "not-a-dir");
  writeFileSync(file, "not a directory");
  await assert.rejects(
    updateWorkspacesState({ action: "add", path: file }, statePath, home),
    (error) => error.reason === "invalid-request",
  );
  mkdirSync(join(root, "plain"));
  await assert.rejects(
    updateWorkspacesState({ action: "add", path: join(root, "plain", "child") }, statePath, home),
    (error) => error.reason === "invalid-request",
  );
  assert.equal(await readWorkspacesState(statePath, home).then((next) => next.revision), state.revision);
});

test("a corrupt file is set aside and rebuilt with the default workspace", async (t) => {
  const { home, statePath } = sandbox(t);
  writeFileSync(statePath, "{ not json");
  const state = await readWorkspacesState(statePath, home);
  assert.equal(state.workspaces.length, 1);
  assert.equal(state.defaultKey, state.workspaces[0].projectKey);
  await settle();
});
