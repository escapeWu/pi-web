import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });

test("fork chat capabilities default to nothing allowed and round-trip", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-fork-pref-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { readForkChatCapabilities, writeForkChatCapabilities } = await jiti.import("./fork-chat-preference.ts");
  const path = join(dir, "pi-web-fork-chat.json");

  assert.deepEqual(readForkChatCapabilities(path), { extensions: false, mcp: false });
  writeForkChatCapabilities({ extensions: true, mcp: false }, path);
  assert.deepEqual(readForkChatCapabilities(path), { extensions: true, mcp: false });
  writeForkChatCapabilities({ extensions: true, mcp: true }, path);
  assert.deepEqual(readForkChatCapabilities(path), { extensions: true, mcp: true });

  // Anything but a literal true is off, and a broken file never throws.
  await writeFile(path, JSON.stringify({ extensions: "yes", mcp: 1 }));
  assert.deepEqual(readForkChatCapabilities(path), { extensions: false, mcp: false });
  await writeFile(path, "{not json");
  assert.deepEqual(readForkChatCapabilities(path), { extensions: false, mcp: false });
});
