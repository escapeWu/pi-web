import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const jiti = createJiti(import.meta.url);
const { createScheduleStore, ONCE_MISFIRE_GRACE_MS } = await jiti.import("./scheduler-store.ts");

const T0 = Date.parse("2026-12-18T00:00:00Z");
const OWNER = { pid: 1, boot: "a" };
const alive = () => true;

function store(t) {
  const root = mkdtempSync(join(tmpdir(), "pi-web-schedules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return createScheduleStore(join(root, "pi-web-schedules.json"));
}

function fields(schedule, extra = {}) {
  return { name: "n", prompt: "p", cwd: "/tmp", target: "new_session", timezone: "Asia/Shanghai", schedule, ...extra };
}

test("a once task is claimed once when due, then ends when its run finishes", async (t) => {
  const s = store(t);
  const task = await s.create(fields({ kind: "once", runAt: T0 + 60_000 }), { source: "agent", now: T0 });
  assert.equal(task.nextRunAt, T0 + 60_000);
  assert.deepEqual(await s.claimDue(T0 + 30_000, OWNER, alive), []);
  const claims = await s.claimDue(T0 + 61_000, OWNER, alive);
  assert.equal(claims.length, 1);
  assert.deepEqual(await s.claimDue(T0 + 62_000, OWNER, alive), [], "a claimed run is not due again");
  const done = await s.updateRun(task.id, claims[0].run.id, { status: "completed", finishedAt: T0 + 90_000, sessionId: "s1" });
  assert.equal(done.status, "ended");
  assert.equal(done.runs[0].owner, undefined);
});

test("a once task found past its grace is skipped and ended", async (t) => {
  const s = store(t);
  const task = await s.create(fields({ kind: "once", runAt: T0 + 60_000 }), { source: "user", now: T0 });
  assert.deepEqual(await s.claimDue(T0 + 60_000 + ONCE_MISFIRE_GRACE_MS + 1, OWNER, alive), []);
  const after = s.get(task.id);
  assert.equal(after.status, "ended");
  assert.equal(after.runs[0].status, "skipped");
});

test("a recurring task skips a run while the last one is active and replays no history", async (t) => {
  const s = store(t);
  const task = await s.create(fields({ kind: "interval", everyMinutes: 1, anchorAt: T0 }), { source: "user", now: T0 - 1 });
  const [claim] = await s.claimDue(T0, OWNER, alive);
  assert.equal(s.get(task.id).nextRunAt, T0 + 60_000);
  assert.deepEqual(await s.claimDue(T0 + 60_000, OWNER, alive), []);
  assert.equal(s.get(task.id).runs[0].error, "previous run still active");
  await s.updateRun(task.id, claim.run.id, { status: "completed" });
  // Asleep for an hour: one skipped run, next planned from now.
  assert.deepEqual(await s.claimDue(T0 + 3_600_000 + 1, OWNER, alive), []);
  const after = s.get(task.id);
  assert.equal(after.status, "enabled");
  assert.equal(after.nextRunAt, T0 + 3_660_000);
});

test("a run left running by a dead process is settled as failed", async (t) => {
  const s = store(t);
  const task = await s.create(fields({ kind: "daily", time: "09:00" }), { source: "user", now: T0 });
  await s.claimManual(task.id, T0, OWNER);
  await assert.rejects(s.claimManual(task.id, T0, OWNER), /still active/);
  await s.claimDue(T0 + 1, { pid: 2, boot: "b" }, (owner) => owner.boot !== "a");
  const run = s.get(task.id).runs[0];
  assert.equal(run.status, "failed");
  assert.match(run.error, /interrupted/);
});

test("a same-session task binds the session its first run created; pause clears the plan", async (t) => {
  const s = store(t);
  const task = await s.create(fields({ kind: "daily", time: "09:00" }, { target: "same_session" }), { source: "user", now: T0 });
  const claim = await s.claimManual(task.id, T0, OWNER);
  await s.updateRun(task.id, claim.run.id, { sessionId: "s1" }, "s1");
  assert.equal(s.get(task.id).sessionId, "s1");
  const paused = await s.update(task.id, { status: "paused" }, T0);
  assert.equal(paused.nextRunAt, null);
  const resumed = await s.update(task.id, { status: "enabled" }, T0);
  assert.ok(resumed.nextRunAt > T0);
  assert.equal(await s.remove(task.id), true);
  assert.equal(s.list().length, 0);
});
