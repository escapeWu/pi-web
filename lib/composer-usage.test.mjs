import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { composerUsage } = await jiti.import("./composer-usage.ts");

const tokens = (input, cacheRead, cacheWrite) => ({ tokens: { input, output: 5, cacheRead, cacheWrite, total: input + cacheRead + cacheWrite + 5 } });

test("the cache serves the read share of everything the session sent as input", () => {
  const usage = composerUsage(tokens(100, 9_800, 100), { percent: 25, tokens: 50_000, contextWindow: 200_000 });
  assert.equal(usage.cacheHitPercent, 98);
  assert.deepEqual([usage.cacheRead, usage.cacheWrite, usage.uncachedInput], [9_800, 100, 100]);
  assert.deepEqual(usage.context, { percent: 25, tokens: 50_000, contextWindow: 200_000 });
});

test("a session without input has no hit rate, and without a window no ring", () => {
  assert.equal(composerUsage(null, null), null);
  assert.equal(composerUsage(tokens(0, 0, 0), { percent: null, tokens: null, contextWindow: 0 }), null);
  const onlyWindow = composerUsage(tokens(0, 0, 0), { percent: null, tokens: null, contextWindow: 200_000 });
  assert.equal(onlyWindow.cacheHitPercent, null);
  assert.equal(onlyWindow.context.contextWindow, 200_000);
  const onlyInput = composerUsage(tokens(10, 0, 0), null);
  assert.equal(onlyInput.cacheHitPercent, 0);
  assert.equal(onlyInput.context, null);
});
