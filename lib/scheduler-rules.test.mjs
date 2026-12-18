import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { computeNextRunAt, zonedTimeToUtc } = await jiti.import("./scheduler-rules.ts");
const { normalizeScheduleFields, ScheduleValidationError } = await jiti.import("./scheduler-shared.ts");

const SH = "Asia/Shanghai";
const NY = "America/New_York";
const iso = (ms) => new Date(ms).toISOString();

test("zonedTimeToUtc reads wall-clock time in the zone, across DST", () => {
  assert.equal(iso(zonedTimeToUtc(2026, 12, 18, 9, 30, SH)), "2026-12-18T01:30:00.000Z");
  assert.equal(iso(zonedTimeToUtc(2026, 1, 15, 9, 0, NY)), "2026-01-15T14:00:00.000Z");
  assert.equal(iso(zonedTimeToUtc(2026, 7, 15, 9, 0, NY)), "2026-07-15T13:00:00.000Z");
});

test("daily runs later today, else tomorrow", () => {
  const before = Date.parse("2026-12-18T00:00:00Z"); // 08:00 Shanghai
  assert.equal(iso(computeNextRunAt({ kind: "daily", time: "09:30" }, SH, before)), "2026-12-18T01:30:00.000Z");
  const after = Date.parse("2026-12-18T01:30:00Z");
  assert.equal(iso(computeNextRunAt({ kind: "daily", time: "09:30" }, SH, after)), "2026-12-19T01:30:00.000Z");
});

test("weekdays skips the weekend; weekly picks the listed days", () => {
  const friday = Date.parse("2026-12-18T02:00:00Z"); // Fri 10:00 Shanghai
  assert.equal(iso(computeNextRunAt({ kind: "weekdays", time: "09:00" }, SH, friday)), "2026-12-21T01:00:00.000Z");
  assert.equal(iso(computeNextRunAt({ kind: "weekly", days: [0, 3], time: "09:00" }, SH, friday)), "2026-12-20T01:00:00.000Z");
});

test("monthly clamps to the month's last day", () => {
  const start = Date.parse("2027-02-01T00:00:00Z");
  assert.equal(iso(computeNextRunAt({ kind: "monthly", dayOfMonth: 31, time: "08:00" }, SH, start)), "2027-02-28T00:00:00.000Z");
});

test("interval counts from its anchor; once plans nothing after it ran", () => {
  const anchor = Date.parse("2026-12-18T00:00:00Z");
  const rule = { kind: "interval", everyMinutes: 15, anchorAt: anchor };
  assert.equal(computeNextRunAt(rule, SH, anchor - 1), anchor);
  assert.equal(computeNextRunAt(rule, SH, anchor), anchor + 15 * 60_000);
  assert.equal(computeNextRunAt(rule, SH, anchor + 61 * 60_000), anchor + 75 * 60_000);
  assert.equal(computeNextRunAt({ kind: "once", runAt: anchor }, SH, anchor), null);
  assert.equal(computeNextRunAt({ kind: "once", runAt: anchor }, SH, anchor - 1), anchor);
});

test("fields validation refuses what the scheduler cannot run", () => {
  const base = { name: "n", prompt: "p", cwd: "/tmp", target: "new_session", timezone: SH, schedule: { kind: "daily", time: "09:00" } };
  assert.deepEqual(normalizeScheduleFields({ ...base, sessionId: "x" }).sessionId, undefined);
  assert.equal(normalizeScheduleFields({ ...base, target: "same_session", sessionId: "x" }).sessionId, "x");
  assert.throws(() => normalizeScheduleFields({ ...base, timezone: "Mars/Base" }), ScheduleValidationError);
  assert.throws(() => normalizeScheduleFields({ ...base, schedule: { kind: "daily", time: "24:00" } }), ScheduleValidationError);
  assert.throws(() => normalizeScheduleFields({ ...base, schedule: { kind: "interval", everyMinutes: 0, anchorAt: 1 } }), ScheduleValidationError);
  assert.throws(() => normalizeScheduleFields({ ...base, thinkingLevel: "huge" }), ScheduleValidationError);
});
