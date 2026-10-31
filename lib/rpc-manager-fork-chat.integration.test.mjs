import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const READ_ONLY = ["find", "grep", "ls", "read"];

test("a fork session loads no extensions, takes its tools over the file's pin and records its parent", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-fork-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousDir; });
  await mkdir(join(dir, "extensions"), { recursive: true });
  await writeFile(join(dir, "extensions", "exttool.ts"), `export default function (pi) {
  pi.registerTool({ name: "ext_tool", label: "ext", description: "ext", parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "EXT" }] }) });
}
`);
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { fake: {
    baseUrl: "http://127.0.0.1:9", apiKey: "dummy", api: "openai-completions",
    models: [{ id: "m1", name: "M1", reasoning: false, input: ["text"], contextWindow: 1000, maxTokens: 100 }],
  } } }));
  await writeFile(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "fake", defaultModel: "m1" }));

  const { startRpcSession } = await jiti.import("./rpc-manager.ts");
  const { appendSessionToolSelection, readSessionToolSelection } = await jiti.import("./session-tool-selection.ts");

  const normal = await startRpcSession("__new__normal", "", dir, {});
  t.after(() => normal.session.shutdown());
  await normal.session.waitUntilReady();
  assert.ok(normal.session.inner.getActiveToolNames().includes("ext_tool"), "the extension loads in a normal session");

  const parent = join(dir, "parent.jsonl");
  const fresh = await startRpcSession("__new__fork", "", dir, { toolNames: READ_ONLY, forkChat: {}, parentSession: parent });
  t.after(() => fresh.session.shutdown());
  await fresh.session.waitUntilReady();
  assert.deepEqual([...fresh.session.inner.getActiveToolNames()].sort(), READ_ONLY);
  assert.equal(fresh.session.inner.sessionManager.getHeader()?.parentSession, parent);

  // A copy of a session that pinned every tool still gets the read-only tools.
  const source = SessionManager.create(dir, join(dir, "sessions"));
  appendSessionToolSelection(source, ["read", "bash", "edit", "write"]);
  source.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
  source.appendMessage({
    role: "assistant", content: [{ type: "text", text: "hi" }], api: "openai-completions", provider: "fake", model: "m1",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop", timestamp: Date.now(),
  });
  const copy = await startRpcSession(source.getSessionId(), source.getSessionFile(), undefined, { toolNames: READ_ONLY, forkChat: {} });
  t.after(() => copy.session.shutdown());
  await copy.session.waitUntilReady();
  assert.deepEqual([...copy.session.inner.getActiveToolNames()].sort(), READ_ONLY);
  assert.deepEqual(readSessionToolSelection(copy.session.inner.sessionManager.getEntries()), READ_ONLY);
});

test("a fork loads installed extensions and the MCP built-ins only when allowed", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-fork-caps-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousDir; });
  await mkdir(join(dir, "extensions"), { recursive: true });
  await writeFile(join(dir, "extensions", "exttool.ts"), `export default function (pi) {
  pi.registerTool({ name: "ext_tool", label: "ext", description: "ext", parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "EXT" }] }) });
}
`);
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { fake: {
    baseUrl: "http://127.0.0.1:9", apiKey: "dummy", api: "openai-completions",
    models: [{ id: "m1", name: "M1", reasoning: false, input: ["text"], contextWindow: 1000, maxTokens: 100 }],
  } } }));
  await writeFile(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "fake", defaultModel: "m1" }));
  const { startRpcSession } = await jiti.import("./rpc-manager.ts");

  const start = async (id, forkChat) => {
    const started = await startRpcSession(id, "", dir, { toolNames: READ_ONLY, forkChat });
    t.after(() => started.session.shutdown());
    await started.session.waitUntilReady();
    return {
      registered: started.session.inner.getAllTools().map((tool) => tool.name),
      active: started.session.inner.getActiveToolNames(),
    };
  };

  const none = await start("__new__fork-none", {});
  assert.ok(!none.registered.includes("ext_tool"), "no extension by default");
  assert.ok(!none.registered.includes("codemode") && !none.registered.includes("tool_search"), "no built-ins by default");
  assert.deepEqual([...none.active].sort(), READ_ONLY, "a fork starts with the read-only tools");

  const extensions = await start("__new__fork-ext", { extensions: true });
  assert.ok(extensions.registered.includes("ext_tool"), "the installed extension loads when allowed");
  assert.ok(!extensions.registered.includes("tool_search"), "extensions alone bring no MCP built-ins");
  assert.deepEqual([...extensions.active].sort(), READ_ONLY, "an extension's tools are registered but not active");

  const mcp = await start("__new__fork-mcp", { mcp: true });
  assert.ok(!mcp.registered.includes("ext_tool"), "MCP alone loads no installed extension");
  assert.ok(mcp.registered.includes("tool_search") || mcp.registered.includes("codemode"), "the MCP built-ins load when allowed");
  // `codemode` registers inactive and the MCP extension activates it once a server connects; none does here.
  assert.deepEqual(
    mcp.active.filter((name) => !READ_ONLY.includes(name) && !["codemode", "tool_search"].includes(name)),
    [],
    "a fork with MCP gets at most the Code mode and tool search dispatchers beside the read-only tools",
  );
  assert.ok(!mcp.active.some((name) => ["bash", "edit", "write", "powershell"].includes(name)), "no write tool is active");

  const both = await start("__new__fork-both", { extensions: true, mcp: true });
  assert.ok(both.registered.includes("ext_tool") && both.registered.includes("tool_search"), "both switches load both");
  assert.ok(!both.active.includes("ext_tool"), "an installed extension's tool stays inactive");
  assert.ok(!both.active.some((name) => ["bash", "edit", "write", "powershell"].includes(name)), "both switches leave no write tool active");
});
