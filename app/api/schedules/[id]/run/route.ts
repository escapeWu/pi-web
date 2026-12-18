import { NextResponse } from "next/server";
import { NO_STORE, readWriteBody, scheduleError } from "@/lib/scheduler-api";
import { runTaskNow } from "@/lib/scheduler-daemon";

export const dynamic = "force-dynamic";

// POST: run the task once now, outside its plan and whatever its status. Answers once the run
// is claimed; the page follows it through the task's runs.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    await readWriteBody(req);
    const run = await runTaskNow(id);
    return NextResponse.json({ run }, { headers: NO_STORE });
  } catch (error) {
    return scheduleError(error);
  }
}
