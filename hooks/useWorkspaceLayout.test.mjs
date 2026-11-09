import assert from "node:assert/strict";
import test from "node:test";

const { parseFilePanelSide } = await import("./useWorkspaceLayout.ts");

test("the file panel stays on the right unless the browser chose left", () => {
  assert.equal(parseFilePanelSide("left"), "left");
  for (const raw of [null, "", "right", "LEFT", "top"]) assert.equal(parseFilePanelSide(raw), "right");
});
