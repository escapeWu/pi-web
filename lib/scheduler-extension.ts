import { Type } from "typebox";
import { defineTool, type ExtensionContext, type InlineExtension, type ToolExposure } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "./errors";
import { scheduleStore } from "./scheduler-store";
import { zonedParts } from "./scheduler-rules";
import { normalizeScheduleFields, type ScheduledTask } from "./scheduler-shared";
import { isThinkingLevel } from "./thinking-levels";

// The agent's side of scheduled tasks: it may set up one-time runs, see the ones that concern
// its session and cancel its own. Recurring tasks are the user's to create, on the schedule
// page: an agent that could start a loop nobody watches could spend tokens without end.
// Not registered for subagents or Chat only; a side chat declares the tools (its request must
// match the parent's) and its tool policy refuses to run them. `model-only`, so a codemode script cannot create tasks in bulk.

export const HOST_SCHEDULER_EXTENSION_NAME = "pi-web-scheduler";
const SCHEDULER_TOOL_EXPOSURE = "model-only" satisfies ToolExposure;
export const MIN_AGENT_DELAY_SECONDS = 30;
const MAX_AGENT_DELAY_SECONDS = 366 * 24 * 60 * 60;
/** Pending one-time tasks one session may hold at once. */
export const MAX_PENDING_AGENT_TASKS = 20;

function serverTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function formatAt(ms: number | null, timezone: string): string {
  if (ms === null) return "none";
  const p = zonedParts(ms, timezone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)} ${timezone}`;
}

function callerSessionId(ctx: ExtensionContext): string {
  const id = ctx.sessionManager.getSessionId();
  if (!id) throw new Error("This session has no id yet");
  return id;
}

function runAtFrom(params: { delay_seconds?: number; run_at?: string }, now: number): number {
  const hasDelay = params.delay_seconds !== undefined;
  const hasAt = Boolean(params.run_at?.trim());
  if (hasDelay === hasAt) throw new Error("Give exactly one of delay_seconds or run_at");
  const at = hasDelay ? now + params.delay_seconds! * 1000 : Date.parse(params.run_at!.trim());
  if (!Number.isFinite(at)) throw new Error(`run_at is not a valid ISO 8601 time: ${params.run_at}`);
  if (at < now + MIN_AGENT_DELAY_SECONDS * 1000) throw new Error(`The run must be at least ${MIN_AGENT_DELAY_SECONDS} seconds from now`);
  if (at > now + MAX_AGENT_DELAY_SECONDS * 1000) throw new Error("The run must be within a year from now");
  return Math.floor(at);
}

/** "provider/modelId" with an optional ":level", as the Agent tool takes it. */
function parseModel(value: string): { model: { provider: string; modelId: string }; thinkingLevel?: string } {
  const trimmed = value.trim();
  const colon = trimmed.lastIndexOf(":");
  const level = colon > 0 ? trimmed.slice(colon + 1) : undefined;
  const ref = level !== undefined && isThinkingLevel(level) ? trimmed.slice(0, colon) : trimmed;
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) throw new Error(`model must be provider/modelId, got: ${value}`);
  return {
    model: { provider: ref.slice(0, slash), modelId: ref.slice(slash + 1) },
    ...(level !== undefined && isThinkingLevel(level) ? { thinkingLevel: level } : {}),
  };
}

function describeTask(task: ScheduledTask): string {
  const where = task.target === "same_session"
    ? `in session ${task.sessionId ?? "(bound on first run)"}`
    : `in a new session at ${task.cwd}`;
  const last = task.runs[0];
  const lastText = last ? `; last run ${last.status}${last.sessionId ? ` (session ${last.sessionId})` : ""}${last.error ? `: ${last.error}` : ""}` : "";
  return `- ${task.id} [${task.status}] "${task.name}" ${where}; next: ${formatAt(task.nextRunAt, task.timezone)}${lastText}`;
}

function concernsSession(task: ScheduledTask, sessionId: string): boolean {
  return task.createdBySessionId === sessionId || (task.target === "same_session" && task.sessionId === sessionId);
}

function text(value: string, isError = false) {
  return { content: [{ type: "text" as const, text: value }], details: undefined, ...(isError ? { isError: true } : {}) };
}

export function createSchedulerExtension(): InlineExtension {
  return {
    name: HOST_SCHEDULER_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.registerTool(defineTool({
        name: "schedule_once",
        label: "Schedule",
        description: `Schedule a one-time message to be sent later by Pi Web's scheduler, even if nobody has the page open. target "current_session" (default) wakes this session with the message; "new_session" starts a fresh session (optionally in another folder or with another model) and sends it there. The message arrives marked as a scheduled message. At least ${MIN_AGENT_DELAY_SECONDS} seconds from now. Recurring schedules can only be created by the user on the schedule page.`,
        promptSnippet: "Schedule a one-time message to this or a new session at a later time",
        exposure: SCHEDULER_TOOL_EXPOSURE,
        promptGuidelines: [
          "Use schedule_once when the user asks to do or check something later, or when you must wait for something that finishes outside this run; do not poll with sleep instead.",
          "Write the schedule_once prompt as a self-contained instruction: the reader may not remember why it was set up.",
        ],
        parameters: Type.Object({
          prompt: Type.String({ description: "The message to send when it fires: a complete instruction for whoever reads it then." }),
          delay_seconds: Type.Optional(Type.Integer({ minimum: MIN_AGENT_DELAY_SECONDS, maximum: MAX_AGENT_DELAY_SECONDS, description: "Fire this many seconds from now. Give this or run_at." })),
          run_at: Type.Optional(Type.String({ description: "Fire at this ISO 8601 time with a UTC offset, e.g. 2026-12-18T09:30:00+08:00. Give this or delay_seconds." })),
          target: Type.Optional(Type.Union([Type.Literal("current_session"), Type.Literal("new_session")], { description: 'Where it runs. Default: "current_session".' })),
          name: Type.Optional(Type.String({ description: "Short title shown on the schedule page." })),
          cwd: Type.Optional(Type.String({ description: "new_session only: the folder the new session works in. Default: this session's folder." })),
          model: Type.Optional(Type.String({ description: 'new_session only: "provider/modelId", optionally with ":<level>" for the thinking level. Default: this session\'s model and level.' })),
        }),
        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
          try {
            const now = Date.now();
            const sessionId = callerSessionId(ctx);
            const runAt = runAtFrom(params, now);
            const target = params.target ?? "current_session";
            if (target === "current_session" && (params.cwd?.trim() || params.model?.trim())) {
              throw new Error("cwd and model only apply to target new_session");
            }
            const store = scheduleStore();
            const pending = store.list().filter((task) => task.createdBySessionId === sessionId && task.status === "enabled").length;
            if (pending >= MAX_PENDING_AGENT_TASKS) {
              throw new Error(`This session already has ${pending} pending scheduled tasks; cancel some with cancel_schedule first`);
            }
            const chosen = params.model?.trim() ? parseModel(params.model) : undefined;
            const current = ctx.model ? { provider: ctx.model.provider, modelId: ctx.model.id } : undefined;
            const model = target === "new_session" ? chosen?.model ?? current : undefined;
            const thinkingLevel = target === "new_session"
              ? chosen ? chosen.thinkingLevel : ctx.thinkingLevel
              : undefined;
            const name = params.name?.trim() || params.prompt.trim().replace(/\s+/g, " ").slice(0, 40);
            const timezone = serverTimezone();
            const fields = normalizeScheduleFields({
              name,
              prompt: params.prompt,
              cwd: params.cwd?.trim() || ctx.cwd,
              target: target === "current_session" ? "same_session" : "new_session",
              ...(target === "current_session" ? { sessionId } : {}),
              ...(model ? { model } : {}),
              ...(thinkingLevel ? { thinkingLevel } : {}),
              schedule: { kind: "once", runAt },
              timezone,
            });
            const task = await store.create(fields, { source: "agent", createdBySessionId: sessionId, now });
            const where = target === "current_session" ? "this session" : `a new session in ${fields.cwd}`;
            return text(`Scheduled task ${task.id} created: "${task.name}" fires at ${formatAt(runAt, timezone)} in ${where}. Use cancel_schedule with this id to cancel it.`);
          } catch (error) {
            return text(errorMessage(error), true);
          }
        },
      }));

      pi.registerTool(defineTool({
        name: "list_schedules",
        label: "List schedules",
        description: "List the scheduled tasks this session created or that run in this session, with their next and last runs. Check it before scheduling to avoid duplicates.",
        exposure: SCHEDULER_TOOL_EXPOSURE,
        parameters: Type.Object({
          include_ended: Type.Optional(Type.Boolean({ description: "Also list ended tasks. Default: false." })),
        }),
        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
          try {
            const sessionId = callerSessionId(ctx);
            const tasks = scheduleStore().list()
              .filter((task) => concernsSession(task, sessionId))
              .filter((task) => params.include_ended || task.status !== "ended");
            return text(tasks.length > 0 ? tasks.map(describeTask).join("\n") : "No scheduled tasks for this session.");
          } catch (error) {
            return text(errorMessage(error), true);
          }
        },
      }));

      pi.registerTool(defineTool({
        name: "cancel_schedule",
        label: "Cancel schedule",
        description: "Cancel a scheduled task this session created, before it fires. The task is kept as ended on the schedule page.",
        exposure: SCHEDULER_TOOL_EXPOSURE,
        parameters: Type.Object({
          task_id: Type.String({ description: "The scheduled task id (sch_…)." }),
        }),
        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
          try {
            const sessionId = callerSessionId(ctx);
            const store = scheduleStore();
            const task = store.get(params.task_id.trim());
            if (!task) throw new Error(`Scheduled task not found: ${params.task_id}`);
            if (task.createdBySessionId !== sessionId) {
              throw new Error(`Scheduled task ${task.id} was not created by this session; the user can change it on the schedule page.`);
            }
            if (task.status === "ended") return text(`Scheduled task ${task.id} had already ended.`);
            await store.update(task.id, { status: "ended" });
            return text(`Scheduled task ${task.id} cancelled.`);
          } catch (error) {
            return text(errorMessage(error), true);
          }
        },
      }));
    },
  };
}
