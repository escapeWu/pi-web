import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { isThinkingLevel } from "./thinking-levels";

// Scheduled tasks (定时调度): what the store keeps, what the routes and the page exchange, and
// the one validation both the HTTP API and the agent's tools go through. Client-safe: no
// Node imports. The store is lib/scheduler-store.ts, the clock lib/scheduler-daemon.ts.

export type ScheduleStatus = "enabled" | "paused" | "ended";
export type ScheduleTarget = "new_session" | "same_session";
export type ScheduleSource = "user" | "agent";
export type ScheduleRunStatus = "running" | "completed" | "failed" | "skipped";

/** `HH:MM`, 24-hour, in the task's timezone. */
export type TimeOfDay = string;

export type ScheduleRule =
  | { kind: "once"; runAt: number }
  | { kind: "interval"; everyMinutes: number; anchorAt: number }
  | { kind: "daily"; time: TimeOfDay }
  | { kind: "weekdays"; time: TimeOfDay }
  /** `days`: 0 = Sunday … 6 = Saturday. */
  | { kind: "weekly"; days: number[]; time: TimeOfDay }
  /** A month without that day runs on its last day. */
  | { kind: "monthly"; dayOfMonth: number; time: TimeOfDay };

export type ScheduleKind = ScheduleRule["kind"];

export interface ScheduleModel {
  provider: string;
  modelId: string;
}

export interface ScheduleRun {
  id: string;
  /** The planned time this run stands for (a manual run: when it was asked for). */
  scheduledFor: number;
  startedAt: number;
  finishedAt?: number;
  status: ScheduleRunStatus;
  manual?: boolean;
  sessionId?: string;
  /** Why it failed or was skipped. */
  error?: string;
  /** The process that claimed a running run, so another one can tell it was left behind. */
  owner?: { pid: number; boot: string };
}

/** What a person (or the agent) sets; everything else the scheduler keeps. */
export interface ScheduleFields {
  name: string;
  prompt: string;
  cwd: string;
  target: ScheduleTarget;
  /** same_session: the session it runs in. Unset, the first run creates one and binds it. */
  sessionId?: string;
  /** Unset: the default model of a new session. Only a new session takes it. */
  model?: ScheduleModel;
  thinkingLevel?: ThinkingLevel;
  schedule: ScheduleRule;
  /** IANA name; the clock times of the rule are read in it. */
  timezone: string;
}

export interface ScheduledTask extends ScheduleFields {
  id: string;
  source: ScheduleSource;
  status: ScheduleStatus;
  /** The next planned run; null once nothing is planned (an ended task, a once task that ran). */
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** The agent session that created it (source "agent"). */
  createdBySessionId?: string;
  /** Newest first, at most MAX_SCHEDULE_RUNS. */
  runs: ScheduleRun[];
}

/** A task as the list shows it: the latest run only. */
export type ScheduledTaskSummary = Omit<ScheduledTask, "runs"> & { lastRun: ScheduleRun | null; runCount: number };

export const MAX_SCHEDULED_TASKS = 200;
export const MAX_SCHEDULE_RUNS = 30;
export const MAX_SCHEDULE_NAME = 120;
export const MAX_SCHEDULE_PROMPT = 20_000;
export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 60 * 24 * 366;

export function summarizeTask(task: ScheduledTask): ScheduledTaskSummary {
  const { runs, ...rest } = task;
  return { ...rest, lastRun: runs[0] ?? null, runCount: runs.length };
}

export function isActiveRun(run: ScheduleRun | undefined): boolean {
  return run?.status === "running";
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTimeOfDay(value: unknown): value is TimeOfDay {
  return typeof value === "string" && TIME_PATTERN.test(value);
}

export function isValidTimezone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export class ScheduleValidationError extends Error {
  readonly status = 400 as const;
  readonly refusal = true as const;
  constructor(message: string) {
    super(message);
    this.name = "ScheduleValidationError";
  }
}

function fail(message: string): never {
  throw new ScheduleValidationError(message);
}

function requireString(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") fail(`${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) fail(`${field} is required`);
  if (trimmed.length > max) fail(`${field} is longer than ${max} characters`);
  return trimmed;
}

function requireInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    fail(`${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function requireTimestamp(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail(`${field} must be a timestamp in milliseconds`);
  return Math.floor(value);
}

function requireTime(value: unknown): TimeOfDay {
  if (!isTimeOfDay(value)) fail("time must be HH:MM (24-hour)");
  return value;
}

export function normalizeScheduleRule(raw: unknown): ScheduleRule {
  if (!raw || typeof raw !== "object") fail("schedule is required");
  const rule = raw as Record<string, unknown>;
  switch (rule.kind) {
  case "once":
    return { kind: "once", runAt: requireTimestamp(rule.runAt, "runAt") };
  case "interval":
    return {
      kind: "interval",
      everyMinutes: requireInteger(rule.everyMinutes, "everyMinutes", MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES),
      anchorAt: requireTimestamp(rule.anchorAt, "anchorAt"),
    };
  case "daily":
  case "weekdays":
    return { kind: rule.kind, time: requireTime(rule.time) };
  case "weekly": {
    if (!Array.isArray(rule.days) || rule.days.length === 0) fail("weekly needs at least one day");
    const days = [...new Set(rule.days.map((day) => requireInteger(day, "days", 0, 6)))].sort((a, b) => a - b);
    return { kind: "weekly", days, time: requireTime(rule.time) };
  }
  case "monthly":
    return { kind: "monthly", dayOfMonth: requireInteger(rule.dayOfMonth, "dayOfMonth", 1, 31), time: requireTime(rule.time) };
  default:
    fail(`Unknown schedule kind: ${String(rule.kind)}`);
  }
}

export function normalizeScheduleModel(raw: unknown): ScheduleModel | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object") fail("model must be { provider, modelId }");
  const { provider, modelId } = raw as Record<string, unknown>;
  return { provider: requireString(provider, "model.provider", 200), modelId: requireString(modelId, "model.modelId", 300) };
}

/** Validates a complete set of fields; the routes merge a PATCH onto the stored task first. */
export function normalizeScheduleFields(raw: unknown): ScheduleFields {
  if (!raw || typeof raw !== "object") fail("Request body must be an object");
  const input = raw as Record<string, unknown>;
  const target = input.target;
  if (target !== "new_session" && target !== "same_session") fail("target must be new_session or same_session");
  const sessionId = input.sessionId === undefined || input.sessionId === null || input.sessionId === ""
    ? undefined
    : requireString(input.sessionId, "sessionId", 200);
  const thinkingLevel = input.thinkingLevel === undefined || input.thinkingLevel === null || input.thinkingLevel === ""
    ? undefined
    : input.thinkingLevel;
  if (thinkingLevel !== undefined && !isThinkingLevel(thinkingLevel)) fail(`Invalid thinking level: ${String(thinkingLevel)}`);
  const timezone = input.timezone;
  if (!isValidTimezone(timezone)) fail(`Invalid timezone: ${String(timezone)}`);
  const model = normalizeScheduleModel(input.model);
  return {
    name: requireString(input.name, "name", MAX_SCHEDULE_NAME),
    prompt: requireString(input.prompt, "prompt", MAX_SCHEDULE_PROMPT),
    cwd: requireString(input.cwd, "cwd", 4096),
    target,
    ...(target === "same_session" && sessionId ? { sessionId } : {}),
    ...(model ? { model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    schedule: normalizeScheduleRule(input.schedule),
    timezone,
  };
}

/** The fields of a stored task, for merging a PATCH onto. */
export function scheduleFieldsOf(task: ScheduleFields): ScheduleFields {
  return {
    name: task.name,
    prompt: task.prompt,
    cwd: task.cwd,
    target: task.target,
    ...(task.sessionId ? { sessionId: task.sessionId } : {}),
    ...(task.model ? { model: task.model } : {}),
    ...(task.thinkingLevel ? { thinkingLevel: task.thinkingLevel } : {}),
    schedule: task.schedule,
    timezone: task.timezone,
  };
}
