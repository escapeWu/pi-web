"use client";

import type { ScheduleFields, ScheduleRun, ScheduleStatus, ScheduledTask, ScheduledTaskSummary } from "./scheduler-shared";

// The schedule page's requests to /api/schedules.

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

export function listSchedules(): Promise<{ tasks: ScheduledTaskSummary[]; serverTimezone: string }> {
  return call("/api/schedules");
}

export async function getSchedule(id: string): Promise<{ task: ScheduledTask; schedulerDisabled: boolean }> {
  return call(`/api/schedules/${encodeURIComponent(id)}`);
}

export async function createSchedule(fields: ScheduleFields): Promise<ScheduledTask> {
  return (await call<{ task: ScheduledTask }>("/api/schedules", { method: "POST", body: JSON.stringify(fields) })).task;
}

/** `fields` replace the stored ones; an optional field left out is sent as null to clear it. */
export async function updateSchedule(id: string, patch: { fields?: ScheduleFields; status?: ScheduleStatus }): Promise<ScheduledTask> {
  const body = patch.fields
    ? { ...patch, fields: { sessionId: null, model: null, thinkingLevel: null, ...patch.fields } }
    : patch;
  return (await call<{ task: ScheduledTask }>(`/api/schedules/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) })).task;
}

export async function deleteSchedule(id: string): Promise<void> {
  await call(`/api/schedules/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
}

export async function runScheduleNow(id: string): Promise<ScheduleRun> {
  return (await call<{ run: ScheduleRun }>(`/api/schedules/${encodeURIComponent(id)}/run`, { method: "POST", body: "{}" })).run;
}

export function browserTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

const pad = (value: number) => String(value).padStart(2, "0");

/** `MM-DD HH:MM` in the browser's time, with the year when it is not this year. */
export function formatWhen(ms: number): string {
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${sameYear ? "" : `${date.getFullYear()}-`}${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A compact span: `45s`, `12m`, `3h 5m`, `2d 4h`. */
export function formatSpan(ms: number, zh: boolean): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const unit = zh ? { d: "天", h: "小时", m: "分", s: "秒" } : { d: "d", h: "h", m: "m", s: "s" };
  if (s < 60) return `${s}${unit.s}`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}${unit.m}`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}${unit.h}${m % 60 ? ` ${m % 60}${unit.m}` : ""}`;
  const d = Math.floor(h / 24);
  return `${d}${unit.d}${h % 24 ? ` ${h % 24}${unit.h}` : ""}`;
}

/** `YYYY-MM-DDTHH:MM` for a datetime-local input, in the browser's time. */
export function toLocalInput(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
