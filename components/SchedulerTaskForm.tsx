"use client";

import { useEffect, useMemo, useState } from "react";
import type { ScheduleFields, ScheduleKind, ScheduledTask } from "@/lib/scheduler-shared";
import { browserTimezone, toLocalInput } from "@/lib/scheduler-client";
import { isThinkingLevel } from "@/lib/thinking-levels";
import type { SchedulerText } from "./scheduler-text";

// The rule form of a scheduled task: create and edit. It holds a flat draft the inputs bind to
// and turns it into the API's fields on save; the server validates them.

export interface ScheduleDraft {
  name: string;
  prompt: string;
  cwd: string;
  target: "new_session" | "same_session";
  sessionId: string;
  /** JSON of { provider, modelId }, or "" for the default. */
  model: string;
  thinkingLevel: string;
  kind: ScheduleKind;
  onceAt: string;
  everyValue: number;
  everyUnit: "minutes" | "hours";
  time: string;
  days: number[];
  dayOfMonth: number;
  timezone: string;
  /** An interval's anchor, kept while its length is unchanged. */
  anchorAt: number | null;
  anchorMinutes: number | null;
}

export function draftFromTask(task: ScheduledTask | null, defaultCwd: string): ScheduleDraft {
  const rule = task?.schedule;
  const inHour = Date.now() + 60 * 60_000;
  const everyMinutes = rule?.kind === "interval" ? rule.everyMinutes : 60;
  return {
    name: task?.name ?? "",
    prompt: task?.prompt ?? "",
    cwd: task?.cwd ?? defaultCwd,
    target: task?.target ?? "new_session",
    sessionId: task?.sessionId ?? "",
    model: task?.model ? JSON.stringify({ provider: task.model.provider, modelId: task.model.modelId }) : "",
    thinkingLevel: task?.thinkingLevel ?? "",
    kind: rule?.kind ?? "daily",
    onceAt: toLocalInput(rule?.kind === "once" ? rule.runAt : inHour),
    everyValue: everyMinutes % 60 === 0 ? everyMinutes / 60 : everyMinutes,
    everyUnit: everyMinutes % 60 === 0 ? "hours" : "minutes",
    time: rule && "time" in rule ? rule.time : "09:00",
    days: rule?.kind === "weekly" ? rule.days : [1],
    dayOfMonth: rule?.kind === "monthly" ? rule.dayOfMonth : 1,
    timezone: task?.timezone ?? browserTimezone(),
    anchorAt: rule?.kind === "interval" ? rule.anchorAt : null,
    anchorMinutes: rule?.kind === "interval" ? rule.everyMinutes : null,
  };
}

export function fieldsFromDraft(draft: ScheduleDraft): ScheduleFields {
  const everyMinutes = Math.round(draft.everyValue * (draft.everyUnit === "hours" ? 60 : 1));
  const schedule = (() => {
    switch (draft.kind) {
    case "once": return { kind: "once" as const, runAt: new Date(draft.onceAt).getTime() };
    case "interval": return {
      kind: "interval" as const,
      everyMinutes,
      anchorAt: draft.anchorAt !== null && draft.anchorMinutes === everyMinutes ? draft.anchorAt : Date.now(),
    };
    case "daily": return { kind: "daily" as const, time: draft.time };
    case "weekdays": return { kind: "weekdays" as const, time: draft.time };
    case "weekly": return { kind: "weekly" as const, days: draft.days, time: draft.time };
    case "monthly": return { kind: "monthly" as const, dayOfMonth: draft.dayOfMonth, time: draft.time };
    }
  })();
  const model = draft.model ? JSON.parse(draft.model) as { provider: string; modelId: string } : undefined;
  return {
    name: draft.name,
    prompt: draft.prompt,
    cwd: draft.cwd,
    target: draft.target,
    ...(draft.target === "same_session" && draft.sessionId ? { sessionId: draft.sessionId } : {}),
    ...(model ? { model } : {}),
    ...(isThinkingLevel(draft.thinkingLevel) ? { thinkingLevel: draft.thinkingLevel } : {}),
    schedule,
    timezone: draft.timezone,
  };
}

interface ModelOption {
  id: string;
  name: string;
  provider: string;
  providerName: string;
}

interface ModelsReply {
  modelList?: ModelOption[];
  thinkingLevels?: Record<string, string[]>;
}

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const linkStyle: React.CSSProperties = {
  border: "none", background: "none", padding: 0, fontSize: 12, color: "var(--accent)", cursor: "pointer",
};

const fieldStyle: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", padding: "7px 10px", borderRadius: 8,
  border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text)", fontSize: 13,
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, color: "var(--text-muted)" }}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, string]>; onChange: (value: T) => void }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          onClick={() => onChange(key)}
          style={{
            padding: "5px 10px", borderRadius: 8, fontSize: 12, cursor: "pointer",
            border: `1px solid ${value === key ? "var(--accent)" : "var(--border)"}`,
            background: value === key ? "var(--bg-selected)" : "none",
            color: value === key ? "var(--text)" : "var(--text-muted)",
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function SchedulerTaskForm({
  draft,
  onChange,
  workspaces,
  t,
  onOpenSession,
}: {
  draft: ScheduleDraft;
  onChange: (draft: ScheduleDraft) => void;
  workspaces: string[];
  t: SchedulerText;
  onOpenSession: (sessionId: string) => void;
}) {
  const set = <K extends keyof ScheduleDraft>(key: K, value: ScheduleDraft[K]) => onChange({ ...draft, [key]: value });
  const [models, setModels] = useState<ModelsReply>({});

  useEffect(() => {
    if (!draft.cwd) return;
    let cancelled = false;
    fetch(`/api/models?cwd=${encodeURIComponent(draft.cwd)}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() as Promise<ModelsReply> : {})
      .then((reply) => { if (!cancelled) setModels(reply); })
      .catch(() => { if (!cancelled) setModels({}); });
    return () => { cancelled = true; };
  }, [draft.cwd]);

  const modelGroups = useMemo(() => {
    const groups = new Map<string, ModelOption[]>();
    for (const model of models.modelList ?? []) {
      const list = groups.get(model.providerName) ?? [];
      list.push(model);
      groups.set(model.providerName, list);
    }
    return [...groups];
  }, [models.modelList]);

  const selectedModel = draft.model ? JSON.parse(draft.model) as { provider: string; modelId: string } : null;
  const selectedKnown = !selectedModel || (models.modelList ?? []).some((m) => m.provider === selectedModel.provider && m.id === selectedModel.modelId);
  const levels = selectedModel ? models.thinkingLevels?.[`${selectedModel.provider}:${selectedModel.modelId}`] ?? LEVELS : LEVELS;
  const cwdOptions = workspaces.includes(draft.cwd) || !draft.cwd ? workspaces : [draft.cwd, ...workspaces];
  const weekdayNames = t("weekdays").split(",");
  const sameSession = draft.target === "same_session";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Row label={t("name")}>
        <input style={fieldStyle} value={draft.name} maxLength={120} onChange={(e) => set("name", e.target.value)} />
      </Row>
      <Row label={t("prompt")}>
        <textarea
          style={{ ...fieldStyle, minHeight: 120, resize: "vertical", fontFamily: "inherit", lineHeight: 1.5 }}
          value={draft.prompt}
          placeholder={t("promptHint")}
          onChange={(e) => set("prompt", e.target.value)}
        />
      </Row>
      <Row label={t("target")}>
        <Segmented
          value={draft.target}
          options={[["new_session", t("targetNew")], ["same_session", t("targetSame")]]}
          onChange={(value) => set("target", value)}
        />
        {sameSession && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--text-muted)" }}>
            <span>{t("boundSession")}:</span>
            {draft.sessionId ? (
              <>
                <code style={{ fontSize: 11, color: "var(--text)" }}>{draft.sessionId.slice(0, 8)}</code>
                <button type="button" style={linkStyle} onClick={() => onOpenSession(draft.sessionId)}>{t("open")}</button>
                <button type="button" style={linkStyle} onClick={() => set("sessionId", "")}>{t("unbind")}</button>
              </>
            ) : <span>{t("boundNone")}</span>}
          </div>
        )}
      </Row>
      <Row label={t("workspace")}>
        <select style={fieldStyle} value={draft.cwd} onChange={(e) => set("cwd", e.target.value)} disabled={sameSession && Boolean(draft.sessionId)}>
          {cwdOptions.map((root) => <option key={root} value={root}>{root}</option>)}
        </select>
      </Row>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)", gap: 12 }}>
        <Row label={t("model")}>
          <select
            style={fieldStyle}
            value={draft.model}
            disabled={sameSession && Boolean(draft.sessionId)}
            onChange={(e) => onChange({ ...draft, model: e.target.value, thinkingLevel: "" })}
          >
            <option value="">{t("modelDefault")}</option>
            {!selectedKnown && selectedModel && <option value={draft.model}>{selectedModel.provider}/{selectedModel.modelId}</option>}
            {modelGroups.map(([provider, list]) => (
              <optgroup key={provider} label={provider}>
                {list.map((model) => (
                  <option key={`${model.provider}:${model.id}`} value={JSON.stringify({ provider: model.provider, modelId: model.id })}>
                    {model.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Row>
        <Row label={t("thinking")}>
          <select style={fieldStyle} value={draft.thinkingLevel} disabled={sameSession && Boolean(draft.sessionId)} onChange={(e) => set("thinkingLevel", e.target.value)}>
            <option value="">{t("thinkingDefault")}</option>
            {levels.map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
        </Row>
      </div>
      {sameSession && draft.sessionId && <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: -8 }}>{t("modelSameNote")}</div>}
      <Row label={t("repeat")}>
        <select style={fieldStyle} value={draft.kind} onChange={(e) => set("kind", e.target.value as ScheduleKind)}>
          <option value="once">{t("kindOnce")}</option>
          <option value="interval">{t("kindInterval")}</option>
          <option value="daily">{t("kindDaily")}</option>
          <option value="weekdays">{t("kindWeekdays")}</option>
          <option value="weekly">{t("kindWeekly")}</option>
          <option value="monthly">{t("kindMonthly")}</option>
        </select>
      </Row>
      {draft.kind === "once" && (
        <Row label={t("at")}>
          <input style={fieldStyle} type="datetime-local" value={draft.onceAt} onChange={(e) => set("onceAt", e.target.value)} />
        </Row>
      )}
      {draft.kind === "interval" && (
        <Row label={t("every")}>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              style={{ ...fieldStyle, width: 120 }}
              type="number"
              min={1}
              value={draft.everyValue}
              onChange={(e) => set("everyValue", Math.max(1, Math.floor(Number(e.target.value) || 1)))}
            />
            <Segmented
              value={draft.everyUnit}
              options={[["minutes", t("minutes")], ["hours", t("hours")]]}
              onChange={(value) => set("everyUnit", value)}
            />
          </div>
        </Row>
      )}
      {draft.kind === "weekly" && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {[1, 2, 3, 4, 5, 6, 0].map((day) => {
            const on = draft.days.includes(day);
            return (
              <button
                key={day}
                type="button"
                onClick={() => set("days", on ? draft.days.filter((d) => d !== day) : [...draft.days, day])}
                style={{
                  width: 36, height: 30, borderRadius: 8, fontSize: 12, cursor: "pointer",
                  border: `1px solid ${on ? "var(--accent)" : "var(--border)"}`,
                  background: on ? "var(--bg-selected)" : "none", color: on ? "var(--text)" : "var(--text-muted)",
                }}
              >
                {weekdayNames[day]}
              </button>
            );
          })}
        </div>
      )}
      {(draft.kind === "daily" || draft.kind === "weekdays" || draft.kind === "weekly" || draft.kind === "monthly") && (
        <div style={{ display: "grid", gridTemplateColumns: draft.kind === "monthly" ? "1fr 1fr 2fr" : "1fr 2fr", gap: 12 }}>
          {draft.kind === "monthly" && (
            <Row label={t("dayOfMonth")}>
              <input
                style={fieldStyle}
                type="number"
                min={1}
                max={31}
                value={draft.dayOfMonth}
                onChange={(e) => set("dayOfMonth", Math.min(31, Math.max(1, Math.floor(Number(e.target.value) || 1))))}
              />
            </Row>
          )}
          <Row label={t("at")}>
            <input style={fieldStyle} type="time" value={draft.time} onChange={(e) => set("time", e.target.value)} />
          </Row>
          <Row label={t("timezone")}>
            <input style={fieldStyle} value={draft.timezone} onChange={(e) => set("timezone", e.target.value)} />
          </Row>
        </div>
      )}
    </div>
  );
}
