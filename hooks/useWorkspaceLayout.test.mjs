import assert from "node:assert/strict";
import test from "node:test";

const { parseChatCollapsed, parseFilePanelSide } = await import("./useWorkspaceLayout.ts");

test("the file panel stays on the right unless the browser chose left", () => {
  assert.equal(parseFilePanelSide("left"), "left");
  for (const raw of [null, "", "right", "LEFT", "top"]) assert.equal(parseFilePanelSide(raw), "right");
});

test("the chat is collapsed only when the browser saved exactly that", () => {
  assert.equal(parseChatCollapsed("1"), true);
  for (const raw of [null, "", "0", "true"]) assert.equal(parseChatCollapsed(raw), false);
});
