import { mkdirSync, renameSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { errorCode, errorMessage, refusal } from "./errors";
import { serializeByKey } from "./key-serializer";
import { readRegularFileText } from "./regular-file";
import { computeNextRunAt, isRecurring } from "./scheduler-rules";
import {
  MAX_SCHEDULE_RUNS,
  MAX_SCHEDULED_TASKS,
  ScheduleValidationError,
  isActiveRun,
  type ScheduleFields,
  type ScheduleRun,
  type ScheduleSource,
  type ScheduleStatus,
  type ScheduledTask,
} from "./scheduler-shared";

// Scheduled tasks in `pi-web-schedules.json` beside pi's own files, each with its latest runs.
// Every process that serves Pi Web from this agent dir (a dev server beside the installed one)
// ticks the same file, so a run is claimed under the file lock: the claim advances `nextRunAt`
// and records a `running` run owned by the claiming process, and no other process sees that run
// as due. Writes are serialized in-process, locked across processes and replaced atomically; a
// file that cannot be parsed is set aside on the next write, never overwritten.

const MAX_BYTES = 8 * 1024 * 1024;
const STATE_VERSION = 1;
const QUEUE_KEY: symbol = Symbol.for("pi-web:schedules-write-queue");

/** A once task found this late (the server was down or asleep) is skipped, not run. */
export const ONCE_MISFIRE_GRACE_MS = 15 * 60_000;
/** A recurring run found this late is skipped and the next one planned; history is not replayed. */
export const RECURRING_MISFIRE_GRACE_MS = 5 * 60_000;

const LOCK_OPTIONS = {
  realpath: false,
  stale: 10_000,
  retries: { retries: 10, factor: 2, minTimeout: 25, maxTimeout: 500 },
  onCompromised: (error: Error) => {
    console.warn(`[pi-web] the schedules lock was compromised: ${error.message}`);
  },
};

export interface RunOwner {
  pid: number;
  boot: string;
}

export interface RunClaim {
  task: ScheduledTask;
  run: ScheduleRun;
}

export interface CreateTaskOptions {
  source: ScheduleSource;
  createdBySessionId?: string;
  now?: number;
}

export interface TaskPatch {
  fields?: ScheduleFields;
  status?: ScheduleStatus;
}

export interface RunPatch {
  status?: ScheduleRun["status"];
  sessionId?: string;
  error?: string;
  finishedAt?: number;
}

export function getSchedulesPath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-schedules.json");
}

function parseTasks(text: string): ScheduledTask[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { tasks?: unknown }).tasks)) return null;
  return ((raw as { tasks: unknown[] }).tasks).filter((task): task is ScheduledTask =>
    Boolean(task) && typeof task === "object" && typeof (task as ScheduledTask).id === "string"
      && Array.isArray((task as ScheduledTask).runs));
}

function readTasks(path: string): ScheduledTask[] {
  try {
    statSync(path);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
  const text = readRegularFileText(path, MAX_BYTES);
  if (text === undefined) return [];
  const tasks = parseTasks(text);
  if (tasks) return tasks;
  console.warn(`[pi-web] ${path} is not valid schedule state; reading it as empty until the next change sets it aside`);
  return [];
}

function pushRun(task: ScheduledTask, run: ScheduleRun): void {
  task.runs = [run, ...task.runs].slice(0, MAX_SCHEDULE_RUNS);
}

/** The next run of an enabled task planned from `now`, or null when the rule plans none. */
function planFrom(task: ScheduleFields, now: number): number | null {
  return computeNextRunAt(task.schedule, task.timezone, now);
}

export function createScheduleStore(path: string = getSchedulesPath()) {
  function edit<T>(change: (tasks: ScheduledTask[]) => { changed: boolean; result: T }): Promise<T> {
    return serializeByKey(QUEUE_KEY, path, async () => {
      mkdirSync(dirname(path), { recursive: true });
      let release: () => Promise<void>;
      try {
        release = await lockfile.lock(path, LOCK_OPTIONS);
      } catch (error) {
        if (errorCode(error) === "ELOCKED") throw refusal("Another process holds the schedules lock", 409);
        throw error;
      }
      try {
        const text = readRegularFileText(path, MAX_BYTES);
        let tasks: ScheduledTask[] = [];
        if (text !== undefined) {
          const parsed = parseTasks(text);
          if (parsed) tasks = parsed;
          else {
            const backup = `${path}.corrupt-${Date.now()}`;
            try {
              renameSync(path, backup);
              console.warn(`[pi-web] ${path} could not be parsed; moved it to ${backup}`);
            } catch (error) {
              console.warn(`[pi-web] ${path} could not be parsed or moved aside: ${errorMessage(error)}`);
            }
          }
        }
        const { changed, result } = change(tasks);
        if (changed) {
          writePrivateFileAtomicSync(path, JSON.stringify({ version: STATE_VERSION, tasks }, null, 2) + "\n");
        }
        return structuredClone(result);
      } finally {
        try {
          await release();
        } catch {
          // Reported through onCompromised.
        }
      }
    });
  }

  function find(tasks: ScheduledTask[], id: string): ScheduledTask {
    const task = tasks.find((candidate) => candidate.id === id);
    if (!task) throw refusal(`Scheduled task not found: ${id}`, 404);
    return task;
  }

  return {
    path,

    /** Never throws for a missing or corrupt file: it reads as empty. */
    list(): ScheduledTask[] {
      try {
        return readTasks(path);
      } catch (error) {
        console.warn(`[pi-web] could not read the schedules: ${errorMessage(error)}`);
        return [];
      }
    },

    get(id: string): ScheduledTask | null {
      return this.list().find((task) => task.id === id) ?? null;
    },

    create(fields: ScheduleFields, options: CreateTaskOptions): Promise<ScheduledTask> {
      const now = options.now ?? Date.now();
      const nextRunAt = planFrom(fields, now);
      if (nextRunAt === null) throw new ScheduleValidationError("The schedule has no run in the future");
      return edit((tasks) => {
        if (tasks.length >= MAX_SCHEDULED_TASKS) {
          throw refusal(`No room for another scheduled task (at most ${MAX_SCHEDULED_TASKS}); delete ended ones first`, 409);
        }
        const task: ScheduledTask = {
          ...fields,
          id: `sch_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
          source: options.source,
          status: "enabled",
          nextRunAt,
          createdAt: now,
          updatedAt: now,
          ...(options.createdBySessionId ? { createdBySessionId: options.createdBySessionId } : {}),
          runs: [],
        };
        tasks.push(task);
        return { changed: true, result: task };
      });
    },

    update(id: string, patch: TaskPatch, now = Date.now()): Promise<ScheduledTask> {
      return edit((tasks) => {
        const task = find(tasks, id);
        if (patch.fields) {
          // The fields are a complete set: an optional one they leave out is cleared.
          delete task.sessionId;
          delete task.model;
          delete task.thinkingLevel;
          Object.assign(task, patch.fields);
        }
        const status = patch.status ?? task.status;
        if (status === "enabled") {
          const next = planFrom(task, now);
          if (next === null) {
            // A once task whose time has passed can be edited but not switched back on.
            if (patch.status === "enabled" || patch.fields) {
              throw new ScheduleValidationError("The schedule has no run in the future; set a new time first");
            }
          }
          task.status = "enabled";
          task.nextRunAt = next;
        } else {
          task.status = status;
          task.nextRunAt = null;
        }
        task.updatedAt = now;
        return { changed: true, result: task };
      });
    },

    remove(id: string): Promise<boolean> {
      return edit((tasks) => {
        const index = tasks.findIndex((task) => task.id === id);
        if (index === -1) return { changed: false, result: false };
        tasks.splice(index, 1);
        return { changed: true, result: true };
      });
    },

    /**
     * The tick: settles runs a dead process left `running`, skips what is too late or still
     * busy, and claims the runs that are due for `owner`.
     */
    claimDue(now: number, owner: RunOwner, isOwnerAlive: (owner: RunOwner) => boolean): Promise<RunClaim[]> {
      return edit((tasks) => {
        let changed = false;
        const claims: RunClaim[] = [];
        for (const task of tasks) {
          for (const run of task.runs) {
            if (run.status !== "running" || !run.owner || isOwnerAlive(run.owner)) continue;
            run.status = "failed";
            run.error = "interrupted: the Pi Web process running it stopped";
            run.finishedAt = now;
            delete run.owner;
            changed = true;
          }
          if (task.status === "enabled" && task.nextRunAt === null && !isActiveRun(task.runs[0]) && !isRecurring(task.schedule)) {
            task.status = "ended";
            task.updatedAt = now;
            changed = true;
          }
          if (task.status !== "enabled" || task.nextRunAt === null || task.nextRunAt > now) continue;
          changed = true;
          const scheduledFor = task.nextRunAt;
          const late = now - scheduledFor;
          const recurring = isRecurring(task.schedule);
          const skip = (reason: string) => pushRun(task, {
            id: randomUUID(), scheduledFor, startedAt: now, finishedAt: now, status: "skipped", error: reason,
          });
          if (task.runs.some(isActiveRun)) {
            skip("previous run still active");
            task.nextRunAt = recurring ? planFrom(task, now) : null;
          } else if (late > (recurring ? RECURRING_MISFIRE_GRACE_MS : ONCE_MISFIRE_GRACE_MS)) {
            skip("missed: Pi Web was not running at the planned time");
            task.nextRunAt = recurring ? planFrom(task, now) : null;
          } else {
            const run: ScheduleRun = { id: randomUUID(), scheduledFor, startedAt: now, status: "running", owner };
            pushRun(task, run);
            task.nextRunAt = recurring ? planFrom(task, Math.max(now, scheduledFor)) : null;
            claims.push({ task, run });
          }
          if (task.nextRunAt === null && !claims.some((claim) => claim.task === task)) task.status = "ended";
          task.updatedAt = now;
        }
        return { changed, result: claims };
      });
    },

    /** "Run now": outside the plan, whatever the status; refused while a run is active. */
    claimManual(id: string, now: number, owner: RunOwner): Promise<RunClaim> {
      return edit((tasks) => {
        const task = find(tasks, id);
        if (task.runs.some(isActiveRun)) throw refusal("A run of this task is still active", 409);
        const run: ScheduleRun = { id: randomUUID(), scheduledFor: now, startedAt: now, status: "running", manual: true, owner };
        pushRun(task, run);
        task.updatedAt = now;
        return { changed: true, result: { task, run } };
      });
    },

    /**
     * Records what a run did. `bindSessionId` binds a same-session task that had no session to
     * the one its run created. A finished once task ends.
     */
    updateRun(taskId: string, runId: string, patch: RunPatch, bindSessionId?: string): Promise<ScheduledTask | null> {
      return edit((tasks) => {
        const task = tasks.find((candidate) => candidate.id === taskId);
        const run = task?.runs.find((candidate) => candidate.id === runId);
        if (!task || !run) return { changed: false, result: null };
        Object.assign(run, patch);
        if (patch.status && patch.status !== "running") delete run.owner;
        if (bindSessionId && task.target === "same_session" && !task.sessionId) task.sessionId = bindSessionId;
        if (patch.status && patch.status !== "running" && !run.manual && task.status === "enabled"
          && task.nextRunAt === null && !isRecurring(task.schedule)) {
          task.status = "ended";
        }
        task.updatedAt = Date.now();
        return { changed: true, result: task };
      });
    },
  };
}

export type ScheduleStore = ReturnType<typeof createScheduleStore>;

/** The store of this agent dir. */
export function scheduleStore(): ScheduleStore {
  return createScheduleStore();
}
