import { NextResponse } from "next/server";
import { refusal } from "@/lib/errors";
import { scheduleStore, type TaskPatch } from "@/lib/scheduler-store";
import { normalizeScheduleFields, scheduleFieldsOf } from "@/lib/scheduler-shared";
import { NO_STORE, readWriteBody, requireWorkspaceDir, scheduleError } from "@/lib/scheduler-api";
import { isSchedulerDisabled, pokeScheduler } from "@/lib/scheduler-daemon";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// GET: the task with its runs. PATCH { fields?, status? }: `fields` are merged onto the stored
// ones (null clears an optional one) and validated as a whole. DELETE removes it with its runs.

export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  const task = scheduleStore().get(id);
  if (!task) return NextResponse.json({ error: `Scheduled task not found: ${id}` }, { status: 404, headers: NO_STORE });
  return NextResponse.json({ task, schedulerDisabled: isSchedulerDisabled() }, { headers: NO_STORE });
}

export async function PATCH(req: Request, { params }: Params) {
  const { id } = await params;
  try {
    const body = await readWriteBody(req);
    const store = scheduleStore();
    const existing = store.get(id);
    if (!existing) throw refusal(`Scheduled task not found: ${id}`, 404);
    const patch: TaskPatch = {};
    if (body.fields !== undefined) {
      if (!body.fields || typeof body.fields !== "object") throw refusal("fields must be an object", 400);
      patch.fields = normalizeScheduleFields({ ...scheduleFieldsOf(existing), ...(body.fields as Record<string, unknown>) });
      if (patch.fields.cwd !== existing.cwd) requireWorkspaceDir(patch.fields);
    }
    if (body.status !== undefined) {
      if (body.status !== "enabled" && body.status !== "paused" && body.status !== "ended") {
        throw refusal("status must be enabled, paused or ended", 400);
      }
      patch.status = body.status;
    }
    const task = await store.update(id, patch);
    pokeScheduler();
    return NextResponse.json({ task }, { headers: NO_STORE });
  } catch (error) {
    return scheduleError(error);
  }
}

export async function DELETE(req: Request, { params }: Params) {
  const { id } = await params;
  try {
    await readWriteBody(req);
    const removed = await scheduleStore().remove(id);
    if (!removed) throw refusal(`Scheduled task not found: ${id}`, 404);
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (error) {
    return scheduleError(error);
  }
}
