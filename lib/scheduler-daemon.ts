import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { allowFileRoot } from "./file-access";
import { errorMessage } from "./errors";
import { evictStaleRpcSession, getLiveRpcSession, startRpcSession, type AgentSessionWrapper } from "./rpc-manager";
import { invalidateSessionListCache, resolveSessionPath } from "./session-reader";
import { scheduleStore, type RunClaim, type RunOwner } from "./scheduler-store";
import { zonedParts } from "./scheduler-rules";
import type { ScheduleRun, ScheduledTask } from "./scheduler-shared";

// The clock of scheduled tasks: one interval per process (on globalThis, which hot reload and
// Next's separate bundles share) claims due runs from the store and runs each in a session.
// It ticks rather than sleeping until the next run: a long setTimeout overflows past 2^31 ms
// and drifts across a laptop's sleep, and a tick also notices tasks another process added.
// Started from instrumentation-node.ts; `PI_WEB_SCHEDULER=off` keeps a process from running
// tasks (a dev server beside the installed one).

export const SCHEDULER_TICK_MS = 10_000;
/** A run still going after this long is recorded as failed; its session keeps running. */
const RUN_WATCH_LIMIT_MS = 24 * 60 * 60_000;
const RUN_POLL_MS = 2_000;

interface SchedulerState {
  boot: string;
  timer: ReturnType<typeof setInterval> | null;
  ticking: boolean;
}

declare global {
  var __piWebScheduler: SchedulerState | undefined;
}

function state(): SchedulerState {
  return (globalThis.__piWebScheduler ??= { boot: randomUUID(), timer: null, ticking: false });
}

function owner(): RunOwner {
  return { pid: process.pid, boot: state().boot };
}

function isOwnerAlive(candidate: RunOwner): boolean {
  if (candidate.pid === process.pid) return candidate.boot === state().boot;
  try {
    process.kill(candidate.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function isSchedulerDisabled(): boolean {
  return process.env.PI_WEB_SCHEDULER?.trim().toLowerCase() === "off";
}

function formatPlanned(ms: number, timezone: string): string {
  const p = zonedParts(ms, timezone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * The message a run sends. The marker tells the model the text was queued earlier and comes
 * from the scheduler, so it does not read it as the user speaking at this moment.
 */
export function scheduledPromptText(task: ScheduledTask, run: ScheduleRun): string {
  const when = formatPlanned(run.scheduledFor, task.timezone);
  const how = run.manual ? "run manually from the schedule page" : `planned for ${when} (${task.timezone})`;
  return `[Scheduled task "${task.name}" (${task.id}), ${how}. Pi Web's scheduler sent this message; it was set up earlier, not typed by the user just now.]\n\n${task.prompt}`;
}

function sessionTitle(task: ScheduledTask, run: ScheduleRun): string {
  return `${task.name} · ${formatPlanned(run.scheduledFor, task.timezone).slice(5)}`;
}

async function openTargetSession(task: ScheduledTask, run: ScheduleRun): Promise<{ wrapper: AgentSessionWrapper; sessionId: string; created: boolean }> {
  if (task.target === "same_session" && task.sessionId) {
    const sessionId = task.sessionId;
    // A wrapper the file has moved past (the pi CLI went on in this session) must not take it.
    evictStaleRpcSession(sessionId, "prompt");
    const live = getLiveRpcSession(sessionId);
    if (live) return { wrapper: live, sessionId, created: false };
    const sessionFile = await resolveSessionPath(sessionId);
    if (!sessionFile) throw new Error(`The bound session ${sessionId} no longer exists`);
    const { session } = await startRpcSession(sessionId, sessionFile, undefined);
    return { wrapper: session, sessionId, created: false };
  }
  const { session, realSessionId } = await startRpcSession(`__new__${randomUUID()}`, "", task.cwd, {
    ...(task.model ? { initialModel: task.model } : {}),
    ...(task.thinkingLevel ? { thinkingLevel: task.thinkingLevel } : {}),
  });
  allowFileRoot(task.cwd);
  session.inner.setSessionName(sessionTitle(task, run));
  invalidateSessionListCache();
  return { wrapper: session, sessionId: realSessionId, created: true };
}

function waitForRunEnd(wrapper: AgentSessionWrapper): Promise<"settled" | "gone" | "timeout"> {
  const deadline = Date.now() + RUN_WATCH_LIMIT_MS;
  return new Promise((resolve) => {
    const check = () => {
      if (!wrapper.isAlive()) return resolve("gone");
      if (!wrapper.isRunning()) return resolve("settled");
      if (Date.now() > deadline) return resolve("timeout");
      setTimeout(check, RUN_POLL_MS);
    };
    setTimeout(check, RUN_POLL_MS);
  });
}

/** The error of the run's last assistant message, when the model call failed. */
function lastRunError(wrapper: AgentSessionWrapper): string | undefined {
  const branch = wrapper.inner.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const message = entry.message as { stopReason?: string; errorMessage?: string };
    if (message.stopReason === "error") return message.errorMessage || "the model call failed";
    if (message.stopReason === "aborted") return "the run was stopped";
    return undefined;
  }
  return undefined;
}

async function executeRun({ task, run }: RunClaim): Promise<void> {
  const store = scheduleStore();
  let sessionId: string | undefined;
  try {
    if (!existsSync(task.cwd)) throw new Error(`The workspace folder no longer exists: ${task.cwd}`);
    const target = await openTargetSession(task, run);
    sessionId = target.sessionId;
    await store.updateRun(task.id, run.id, { sessionId }, target.created ? sessionId : undefined);
    const message = scheduledPromptText(task, run);
    // A session already at work takes it as a follow-up, as the composer queues one.
    await target.wrapper.send(target.wrapper.isRunning()
      ? { type: "prompt", message, streamingBehavior: "followUp" }
      : { type: "prompt", message });
    const outcome = await waitForRunEnd(target.wrapper);
    const error = outcome === "timeout"
      ? "still running after 24 hours; no longer watched"
      : outcome === "gone" ? "the session closed before the run finished" : lastRunError(target.wrapper);
    await store.updateRun(task.id, run.id, { status: error ? "failed" : "completed", finishedAt: Date.now(), ...(error ? { error } : {}) });
  } catch (error) {
    console.warn(`[pi-web] scheduled task ${task.id} failed: ${errorMessage(error)}`);
    await store.updateRun(task.id, run.id, {
      status: "failed",
      finishedAt: Date.now(),
      error: errorMessage(error),
      ...(sessionId ? { sessionId } : {}),
    }).catch(() => undefined);
  }
}

async function tick(): Promise<void> {
  const current = state();
  if (current.ticking) return;
  current.ticking = true;
  try {
    const claims = await scheduleStore().claimDue(Date.now(), owner(), isOwnerAlive);
    for (const claim of claims) void executeRun(claim);
  } catch (error) {
    console.warn(`[pi-web] scheduler tick failed: ${errorMessage(error)}`);
  } finally {
    current.ticking = false;
  }
}

export function startScheduler(): void {
  if (isSchedulerDisabled()) return;
  const current = state();
  if (current.timer) return;
  current.timer = setInterval(() => void tick(), SCHEDULER_TICK_MS);
  current.timer.unref?.();
  void tick();
}

/** Check for due runs now, after a change that may have made one due (a create, an enable). */
export function pokeScheduler(): void {
  if (isSchedulerDisabled() || !state().timer) return;
  void tick();
}

/** "Run now" from the page: claimed like a planned run, then run in this process. */
export async function runTaskNow(taskId: string): Promise<ScheduleRun> {
  const claim = await scheduleStore().claimManual(taskId, Date.now(), owner());
  void executeRun(claim);
  return claim.run;
}
