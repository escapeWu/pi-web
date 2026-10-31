import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const {
  forkChatBlockReason,
  filterForkChatActiveTools,
  createForkChatReadOnlyPolicyExtension,
  FORK_CHAT_READ_ONLY_POLICY_EXTENSION_NAME,
} = await jiti.import("./fork-chat-read-only.ts");

const readTools = ["read", "grep", "find", "ls"];
const writeTools = ["bash", "powershell", "edit", "write"];

test("a fork's loadout keeps the read-only tools, memory, and tools that declare themselves read-only", () => {
  const tools = [
    ... [...readTools, ...writeTools].map((name) => ({ name, annotations: null })),
    { name: "ext_read", annotations: { readOnlyHint: true } },
    { name: "ext_write", annotations: null },
    { name: "memory", annotations: null },
  ];
  const active = filterForkChatActiveTools({ getAllTools: () => tools }, tools.map((tool) => tool.name));
  assert.deepEqual(active, [...readTools, "ext_read", "memory"]);
});

test("codemode and tool_search stay in a fork's loadout, and their nested calls are judged one by one", () => {
  const tools = [
    { name: "codemode", annotations: null },
    { name: "tool_search", annotations: null },
    { name: "bash", annotations: null },
    { name: "mcp__srv__read", annotations: { readOnlyHint: true } },
    { name: "mcp__srv__write", annotations: null },
  ];
  assert.deepEqual(
    filterForkChatActiveTools({ getAllTools: () => tools }, tools.map((tool) => tool.name)),
    ["codemode", "tool_search", "mcp__srv__read"],
  );
  let handler;
  createForkChatReadOnlyPolicyExtension().factory({ on: (_event, next) => { handler = next; }, getAllTools: () => tools });
  for (const name of ["codemode", "tool_search", "mcp__srv__read"]) assert.equal(handler({ toolName: name, input: {} }), undefined, name);
  // A script's nested calls arrive as their own tool_call events.
  for (const name of ["bash", "mcp__srv__write", "mcp__srv__unknown"]) assert.equal(handler({ toolName: name, input: {}, parentToolCallId: "c1" }).block, true, name);
});

test("a tool no extension registered is dropped unless it is one of the read-only names", () => {
  const active = filterForkChatActiveTools({ getAllTools: () => [] }, ["read", "mystery"]);
  assert.deepEqual(active, ["read"]);
});

test("memory's read actions run and its writes are refused", () => {
  const memory = { name: "memory", annotations: null };
  for (const action of ["status", "list", "read", "index", "search"]) {
    assert.equal(forkChatBlockReason(memory, "memory", { action }), undefined, action);
  }
  for (const action of ["write", "forget", "restore", "update", undefined]) {
    const reason = forkChatBlockReason(memory, "memory", action === undefined ? {} : { action });
    assert.match(String(reason), /read-only/);
  }
});

test("write tools and extension tools without a read-only hint are refused; read-only ones are not", () => {
  for (const name of writeTools) assert.match(String(forkChatBlockReason({ name, annotations: null }, name, {})), /read-only/);
  assert.equal(forkChatBlockReason({ name: "read", annotations: null }, "read", {}), undefined);
  assert.equal(forkChatBlockReason({ name: "ext_read", annotations: { readOnlyHint: true } }, "ext_read", {}), undefined);
  // An unregistered tool is not read-only by default.
  assert.match(String(forkChatBlockReason(undefined, "mystery", {})), /read-only/);
});

test("the policy extension blocks a call even after a tool is put back into the loadout", async () => {
  const extension = createForkChatReadOnlyPolicyExtension();
  assert.equal(extension.name, FORK_CHAT_READ_ONLY_POLICY_EXTENSION_NAME);
  let handler;
  const tools = [
    { name: "read", annotations: null },
    { name: "memory", annotations: null },
    { name: "ext_write", annotations: null },
  ];
  extension.factory({ on: (_event, next) => { handler = next; }, getAllTools: () => tools });
  assert.equal(handler({ toolName: "read", input: {} }), undefined);
  assert.equal(handler({ toolName: "memory", input: { action: "read" } }), undefined);
  assert.deepEqual(handler({ toolName: "memory", input: { action: "write" } }).block, true);
  assert.deepEqual(handler({ toolName: "ext_write", input: {} }).block, true);
  assert.deepEqual(handler({ toolName: "edit", input: {} }).block, true);
});
