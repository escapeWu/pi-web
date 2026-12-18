"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ScheduleRule, ScheduleRun, ScheduleStatus, ScheduledTask, ScheduledTaskSummary } from "@/lib/scheduler-shared";
import {
  createSchedule,
  deleteSchedule,
  formatSpan,
  formatWhen,
  getSchedule,
  listSchedules,
  runScheduleNow,
  updateSchedule,
} from "@/lib/scheduler-client";
import { SchedulerTaskForm, draftFromTask, fieldsFromDraft, type ScheduleDraft } from "./SchedulerTaskForm";
import { useSchedulerText, type SchedulerText } from "./scheduler-text";

// 定时调度: the page over the main column that lists scheduled tasks (lib/scheduler-store.ts),
// edits their rule and shows their runs. The sidebar stays usable; opening a session closes it.

type Filter = ScheduleStatus | "all";
const POLL_MS = 5_000;

function ruleSummary(rule: ScheduleRule, t: SchedulerText): string {
  const weekdays = t("weekdays").split(",");
  switch (rule.kind) {
  case "once": return t("onceAt", { time: formatWhen(rule.runAt) });
  case "interval": return rule.everyMinutes % 60 === 0
    ? t("everyN", { n: rule.everyMinutes / 60, unit: t("hours") })
    : t("everyN", { n: rule.everyMinutes, unit: t("minutes") });
  case "daily": return `${t("kindDaily")} ${rule.time}`;
  case "weekdays": return `${t("kindWeekdays")} ${rule.time}`;
  case "weekly": return t("weeklyOn", { days: rule.days.map((day) => weekdays[day]).join("、"), time: rule.time });
  case "monthly": return t("monthlyOn", { day: rule.dayOfMonth, time: rule.time });
  }
}

function runLabel(run: ScheduleRun, t: SchedulerText): string {
  return t(run.status === "running" ? "runRunning" : run.status === "completed" ? "runCompleted" : run.status === "failed" ? "runFailed" : "runSkipped");
}

function runColor(status: ScheduleRun["status"]): string {
  return status === "completed" ? "var(--success)" : status === "failed" ? "var(--danger)" : status === "running" ? "var(--accent)" : "var(--text-dim)";
}

const linkStyle: React.CSSProperties = {
  border: "none", background: "none", padding: 0, fontSize: 12, color: "var(--accent)", cursor: "pointer",
};

const buttonStyle: React.CSSProperties = {
  padding: "5px 10px", borderRadius: 8, fontSize: 12, cursor: "pointer",
  border: "1px solid var(--border)", background: "none", color: "var(--text)", whiteSpace: "nowrap",
};

const primaryStyle: React.CSSProperties = {
  ...buttonStyle, background: "var(--accent)", borderColor: "var(--accent)", color: "var(--accent-contrast)",
};

function RunList({ runs, t, zh, onOpenSession }: { runs: ScheduleRun[]; t: SchedulerText; zh: boolean; onOpenSession: (id: string) => void }) {
  if (runs.length === 0) return <div style={{ color: "var(--text-muted)", fontSize: 13 }}>{t("runsEmpty")}</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {runs.map((run) => (
        <div key={run.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, background: runColor(run.status), flexShrink: 0 }} />
            <span style={{ color: "var(--text)" }}>{runLabel(run, t)}</span>
            {run.manual && <span style={{ fontSize: 11, color: "var(--text-dim)" }}>{t("manual")}</span>}
            <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{formatWhen(run.startedAt)}</span>
            {run.finishedAt !== undefined && run.status !== "skipped" && (
              <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{t("duration")} {formatSpan(run.finishedAt - run.startedAt, zh)}</span>
            )}
            <span style={{ flex: 1 }} />
            {run.sessionId && (
              <button type="button" style={linkStyle} onClick={() => onOpenSession(run.sessionId!)}>{t("openSession")}</button>
            )}
          </div>
          {!run.manual && run.scheduledFor !== run.startedAt && (
            <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{t("planned")} {formatWhen(run.scheduledFor)}</div>
          )}
          {run.error && <div style={{ fontSize: 12, color: run.status === "failed" ? "var(--danger)" : "var(--text-muted)", wordBreak: "break-word" }}>{run.error}</div>}
        </div>
      ))}
    </div>
  );
}

function TaskRow({ task, selected, now, t, zh, onSelect }: {
  task: ScheduledTaskSummary;
  selected: boolean;
  now: number;
  t: SchedulerText;
  zh: boolean;
  onSelect: () => void;
}) {
  const last = task.lastRun;
  const model = task.model ? task.model.modelId : null;
  return (
    <button
      type="button"
      onClick={onSelect}
      style={{
        textAlign: "left", width: "100%", border: "none", borderRadius: 10, padding: "10px 12px", cursor: "pointer",
        background: selected ? "var(--bg-selected)" : "none", color: "var(--text)", display: "flex", flexDirection: "column", gap: 4,
      }}
      onMouseEnter={(e) => { if (!selected) e.currentTarget.style.background = "var(--bg-hover)"; }}
      onMouseLeave={(e) => { if (!selected) e.currentTarget.style.background = "none"; }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        {last && <span title={runLabel(last, t)} style={{ width: 7, height: 7, borderRadius: 4, background: runColor(last.status), flexShrink: 0 }} />}
        <span style={{ fontSize: 13, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{task.name}</span>
        {task.source === "agent" && <span style={{ fontSize: 10, color: "var(--text-dim)", border: "1px solid var(--border)", borderRadius: 5, padding: "0 4px" }}>{t("fromAgent")}</span>}
      </div>
      <div style={{ fontSize: 11, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {ruleSummary(task.schedule, t)}{model ? ` · ${model}` : ""}{task.thinkingLevel ? ` · ${task.thinkingLevel}` : ""}
      </div>
      <div style={{ fontSize: 11, color: "var(--text-dim)" }}>
        {task.status === "enabled" && task.nextRunAt !== null
          ? `${t("next")} ${formatWhen(task.nextRunAt)} · ${task.nextRunAt > now ? t("inFuture", { n: formatSpan(task.nextRunAt - now, zh) }) : t("overdue")}`
          : task.status === "paused" ? t("statusPaused") : task.status === "ended" ? t("statusEnded") : t("noNext")}
      </div>
    </button>
  );
}

export function SchedulerPage({
  defaultCwd,
  isMobile,
  onClose,
  onOpenSession,
}: {
  defaultCwd: string | null;
  isMobile: boolean;
  onClose: () => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const { t, zh } = useSchedulerText();
  const [tasks, setTasks] = useState<ScheduledTaskSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("enabled");
  const [query, setQuery] = useState("");
  /** A task id, "new" for the create form, or null. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ScheduledTask | null>(null);
  const [schedulerDisabled, setSchedulerDisabled] = useState(false);
  const [tab, setTab] = useState<"rule" | "runs">("rule");
  const [draft, setDraft] = useState<ScheduleDraft | null>(null);
  const [baseline, setBaseline] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;

  const fallbackCwd = defaultCwd ?? workspaces[0] ?? "";

  const refresh = useCallback(async () => {
    try {
      const reply = await listSchedules();
      setTasks(reply.tasks);
      setLoadError(null);
      const id = selectedRef.current;
      if (id && id !== "new") {
        const { task, schedulerDisabled: disabled } = await getSchedule(id);
        if (selectedRef.current === id) {
          setDetail(task);
          setSchedulerDisabled(disabled);
        }
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
    setNow(Date.now());
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    fetch("/api/workspaces", { cache: "no-store" })
      .then((response) => response.ok ? response.json() as Promise<{ state?: { workspaces?: Array<{ root: string }> } }> : null)
      .then((reply) => setWorkspaces((reply?.state?.workspaces ?? []).map((workspace) => workspace.root)))
      .catch(() => setWorkspaces([]));
  }, []);

  const openDraft = useCallback((task: ScheduledTask | null) => {
    const next = draftFromTask(task, fallbackCwd);
    setDraft(next);
    setBaseline(JSON.stringify(next));
    setActionError(null);
  }, [fallbackCwd]);

  const selectTask = useCallback(async (id: string) => {
    setSelectedId(id);
    setTab("rule");
    setDetail(null);
    setDraft(null);
    try {
      const { task, schedulerDisabled: disabled } = await getSchedule(id);
      if (selectedRef.current !== id) return;
      setDetail(task);
      setSchedulerDisabled(disabled);
      openDraft(task);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }, [openDraft]);

  const startCreate = useCallback(() => {
    setSelectedId("new");
    setDetail(null);
    setTab("rule");
    openDraft(null);
  }, [openDraft]);

  // A new form needs a folder; the workspaces may arrive after it opened.
  useEffect(() => {
    if (selectedId === "new" && draft && !draft.cwd && fallbackCwd) {
      const next = { ...draft, cwd: fallbackCwd };
      setDraft(next);
      setBaseline(JSON.stringify(next));
    }
  }, [selectedId, draft, fallbackCwd]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tasks
      .filter((task) => filter === "all" || task.status === filter)
      .filter((task) => !needle || task.name.toLowerCase().includes(needle) || task.prompt.toLowerCase().includes(needle))
      .sort((a, b) => {
        if (a.status === "enabled" && b.status === "enabled") return (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity);
        if (a.status === "enabled") return -1;
        if (b.status === "enabled") return 1;
        return b.updatedAt - a.updatedAt;
      });
  }, [tasks, filter, query]);

  const counts = useMemo(() => ({
    enabled: tasks.filter((task) => task.status === "enabled").length,
    paused: tasks.filter((task) => task.status === "paused").length,
    ended: tasks.filter((task) => task.status === "ended").length,
    all: tasks.length,
  }), [tasks]);

  const act = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const dirty = draft !== null && JSON.stringify(draft) !== baseline;

  const save = () => act(async () => {
    if (!draft) return;
    const fields = fieldsFromDraft(draft);
    if (selectedId === "new") {
      const task = await createSchedule(fields);
      setSelectedId(task.id);
      setDetail(task);
      openDraft(task);
      setFilter((current) => current === "all" || current === "enabled" ? current : "enabled");
    } else if (detail) {
      const task = await updateSchedule(detail.id, { fields });
      setDetail(task);
      openDraft(task);
    }
  });

  const setStatus = (status: ScheduleStatus) => act(async () => {
    if (!detail) return;
    const task = await updateSchedule(detail.id, { status });
    setDetail(task);
  });

  const remove = () => {
    if (!detail || !window.confirm(t("removeConfirm", { name: detail.name }))) return;
    void act(async () => {
      await deleteSchedule(detail.id);
      setSelectedId(null);
      setDetail(null);
      setDraft(null);
    });
  };

  const runNow = () => act(async () => {
    if (!detail) return;
    await runScheduleNow(detail.id);
    setTab("runs");
  });

  const showList = !isMobile || selectedId === null;
  const showDetail = !isMobile || selectedId !== null;
  const filters: Array<[Filter, string]> = [
    ["enabled", t("filterEnabled")], ["paused", t("filterPaused")], ["ended", t("filterEnded")], ["all", t("filterAll")],
  ];

  return (
    <div className="scheduler-page" style={{ position: "absolute", inset: 0, zIndex: 40, background: "var(--bg)", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 14px", height: "calc(var(--top-bar-height) + env(safe-area-inset-top))", paddingTop: "env(safe-area-inset-top)", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)", flexShrink: 0 }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text)", flex: 1 }}>{t("title")}</span>
        <button type="button" onClick={onClose} title={t("close")} aria-label={t("close")} style={{ ...buttonStyle, border: "none", fontSize: 18, lineHeight: 1, padding: "4px 8px", color: "var(--text-muted)" }}>×</button>
      </div>
      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        {showList && (
          <div style={{ width: isMobile ? "100%" : 320, flexShrink: 0, borderRight: isMobile ? "none" : "1px solid var(--border)", display: "flex", flexDirection: "column", minHeight: 0 }}>
            <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10, borderBottom: "1px solid var(--border)" }}>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("search")}
                  style={{ flex: 1, minWidth: 0, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text)", fontSize: 13 }}
                />
                <button type="button" style={primaryStyle} onClick={startCreate}>+ {t("create")}</button>
              </div>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                {filters.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    style={{
                      padding: "3px 10px", borderRadius: 999, fontSize: 12, cursor: "pointer", border: "none",
                      background: filter === key ? "var(--bg-selected)" : "none",
                      color: filter === key ? "var(--text)" : "var(--text-muted)",
                    }}
                  >
                    {label} {counts[key] > 0 ? counts[key] : ""}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: 6 }}>
              {loadError && <div style={{ color: "var(--danger)", fontSize: 12, padding: 8 }}>{t("loadFailed")}: {loadError}</div>}
              {visible.length === 0 && !loadError && <div style={{ color: "var(--text-muted)", fontSize: 13, padding: 12 }}>{t("empty")}</div>}
              {visible.map((task) => (
                <TaskRow key={task.id} task={task} selected={task.id === selectedId} now={now} t={t} zh={zh} onSelect={() => void selectTask(task.id)} />
              ))}
            </div>
          </div>
        )}
        {showDetail && (
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", minHeight: 0 }}>
            {selectedId === null ? (
              <div style={{ margin: "auto", color: "var(--text-muted)", fontSize: 13 }}>{t("pickTask")}</div>
            ) : (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "10px 14px", borderBottom: "1px solid var(--border)", flexWrap: "wrap" }}>
                  {isMobile && <button type="button" style={{ ...buttonStyle, border: "none" }} onClick={() => setSelectedId(null)}>‹ {t("back")}</button>}
                  {selectedId !== "new" && (
                    <>
                      {(["rule", "runs"] as const).map((key) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setTab(key)}
                          style={{ ...buttonStyle, border: "none", background: tab === key ? "var(--bg-selected)" : "none", color: tab === key ? "var(--text)" : "var(--text-muted)" }}
                        >
                          {key === "rule" ? t("tabRule") : `${t("tabRuns")}${detail?.runs.length ? ` ${detail.runs.length}` : ""}`}
                        </button>
                      ))}
                      <span style={{ flex: 1 }} />
                      {detail && (
                        <>
                          <button type="button" style={buttonStyle} disabled={busy || detail.runs[0]?.status === "running"} onClick={() => void runNow()}>{t("runNow")}</button>
                          {detail.status === "enabled"
                            ? <button type="button" style={buttonStyle} disabled={busy} onClick={() => void setStatus("paused")}>{t("pause")}</button>
                            : <button type="button" style={buttonStyle} disabled={busy} onClick={() => void setStatus("enabled")}>{t("enable")}</button>}
                          <button type="button" style={{ ...buttonStyle, color: "var(--danger)" }} disabled={busy} onClick={remove}>{t("remove")}</button>
                        </>
                      )}
                    </>
                  )}
                </div>
                <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>
                  <div style={{ maxWidth: 720, margin: "0 auto", display: "flex", flexDirection: "column", gap: 12 }}>
                    {schedulerDisabled && <div style={{ fontSize: 12, color: "var(--warning)" }}>{t("disabledNote")}</div>}
                    {actionError && <div style={{ fontSize: 12, color: "var(--danger)", wordBreak: "break-word" }}>{actionError}</div>}
                    {tab === "runs" && detail
                      ? <RunList runs={detail.runs} t={t} zh={zh} onOpenSession={onOpenSession} />
                      : draft && (
                        <SchedulerTaskForm draft={draft} onChange={setDraft} workspaces={workspaces} t={t} onOpenSession={onOpenSession} />
                      )}
                  </div>
                </div>
                {tab === "rule" && draft && (
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: "10px 16px", borderTop: "1px solid var(--border)" }}>
                    <button
                      type="button"
                      style={buttonStyle}
                      disabled={busy || (selectedId !== "new" && !dirty)}
                      onClick={() => selectedId === "new" ? setSelectedId(null) : openDraft(detail)}
                    >
                      {t("discard")}
                    </button>
                    <button
                      type="button"
                      style={{ ...primaryStyle, opacity: busy || (selectedId !== "new" && !dirty) ? 0.5 : 1 }}
                      disabled={busy || (selectedId !== "new" && !dirty)}
                      onClick={() => void save()}
                    >
                      {busy ? t("saving") : selectedId === "new" ? t("createSubmit") : t("save")}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
