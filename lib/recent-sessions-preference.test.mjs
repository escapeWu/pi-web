import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });

test("the recent-sessions limit round-trips and a broken file reads as the default", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-recent-sessions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { readRecentSessionsPreference, writeRecentSessionsPreference } = await jiti.import("./recent-sessions-preference.ts");
  const path = join(dir, "pi-web-recent-sessions.json");

  assert.equal(readRecentSessionsPreference(path), 5);
  writeRecentSessionsPreference(2, path);
  assert.equal(readRecentSessionsPreference(path), 2);
  writeRecentSessionsPreference(10, path);
  assert.equal(readRecentSessionsPreference(path), 10);

  await writeFile(path, JSON.stringify({ recentSessions: 42 }));
  assert.equal(readRecentSessionsPreference(path), 5);
  await writeFile(path, "{not json");
  assert.equal(readRecentSessionsPreference(path), 5);
});
