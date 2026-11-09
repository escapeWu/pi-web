import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  RECENT_SESSIONS_DEFAULT,
  RECENT_SESSIONS_MAX,
  RECENT_SESSIONS_MIN,
  parseRecentSessions,
  recentSessionsLimit,
} = await jiti.import("./recent-sessions-limit.ts");

test("one to ten recent sessions, five by default", () => {
  assert.deepEqual([RECENT_SESSIONS_MIN, RECENT_SESSIONS_DEFAULT, RECENT_SESSIONS_MAX], [1, 5, 10]);
  for (const value of [1, 3, 5, 10]) assert.equal(parseRecentSessions(value), value);
  for (const value of [0, 11, -1, 2.5, 1e100, Number.NaN, null, undefined, true, "4", {}, []]) {
    assert.equal(parseRecentSessions(value), null, String(value));
  }
});

test("a missing or out-of-range limit reads as the default", () => {
  assert.equal(recentSessionsLimit(null), RECENT_SESSIONS_DEFAULT);
  assert.equal(recentSessionsLimit(undefined), RECENT_SESSIONS_DEFAULT);
  assert.equal(recentSessionsLimit(7), 7);
  assert.equal(recentSessionsLimit(99), RECENT_SESSIONS_DEFAULT);
});
