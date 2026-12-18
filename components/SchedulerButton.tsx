"use client";

import { useSchedulerText } from "./scheduler-text";

/** The sidebar footer's entry to the schedule page (components/SchedulerPage.tsx). */
export function SchedulerButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  const { t } = useSchedulerText();
  return (
    <button
      type="button"
      onClick={onClick}
      title={t("title")}
      aria-label={t("title")}
      aria-pressed={active}
      style={{
        flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
        height: 32, padding: 0, border: "none", borderRadius: 9, cursor: "pointer", fontSize: 12,
        background: active ? "var(--bg-selected)" : "none",
        color: active ? "var(--text)" : "var(--text-muted)",
      }}
      onMouseEnter={(event) => { if (!active) { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; } }}
      onMouseLeave={(event) => { if (!active) { event.currentTarget.style.background = "none"; event.currentTarget.style.color = "var(--text-muted)"; } }}
    >
      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="13" r="8" />
        <path d="M12 9v4l2.5 2.5" />
        <path d="M5 3 2 6" />
        <path d="m22 6-3-3" />
      </svg>
      <span>{t("short")}</span>
    </button>
  );
}
