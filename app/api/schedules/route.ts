import { NextResponse } from "next/server";
import { scheduleStore } from "@/lib/scheduler-store";
import { normalizeScheduleFields, summarizeTask } from "@/lib/scheduler-shared";
import { NO_STORE, readWriteBody, requireWorkspaceDir, scheduleError } from "@/lib/scheduler-api";
import { pokeScheduler } from "@/lib/scheduler-daemon";

export const dynamic = "force-dynamic";

// Scheduled tasks (lib/scheduler-store.ts). GET lists them with their latest run; POST creates
// one the user set up on the schedule page.

export async function GET() {
  const tasks = scheduleStore().list().map(summarizeTask);
  return NextResponse.json({ tasks, serverTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, { headers: NO_STORE });
}

export async function POST(req: Request) {
  try {
    const fields = normalizeScheduleFields(await readWriteBody(req));
    requireWorkspaceDir(fields);
    const task = await scheduleStore().create(fields, { source: "user" });
    pokeScheduler();
    return NextResponse.json({ task }, { headers: NO_STORE });
  } catch (error) {
    return scheduleError(error);
  }
}
