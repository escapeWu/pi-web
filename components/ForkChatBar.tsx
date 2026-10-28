"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { ForkChatRun } from "@/lib/fork-chat";

const POLL_MS = 2500;

/**
 * The bar above the composer while a question has forks (lib/fork-chat.ts): one
 * chip per fork (its run state; a click opens its session in a right-panel
 * tab) with a checkbox once it has finished, then the button that picks up the
 * checked replies and hands them to this session to compare and decide, and a
 * dismiss. A finished fork is checked unless the user unchecks it.
 */
export function ForkChatBar({ run, mainBusy, picking, onOpen, onPickup, onDismiss }: {
  run: ForkChatRun;
  mainBusy: boolean;
  picking: boolean;
  onOpen?: (sessionId: string, label: string) => void;
  onPickup: (sessionIds: string[]) => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  // Unknown until the first poll answers: shown as running.
  const [runningIds, setRunningIds] = useState<Set<string> | null>(null);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const ids = run.forks.flatMap((fork) => fork.sessionId && !fork.error ? [fork.sessionId] : []);
  const idsKey = ids.join(",");
  const anyRunning = ids.length > 0 && (runningIds === null || ids.some((id) => runningIds.has(id)));
  const picked = useMemo(
    () => ids.filter((id) => runningIds !== null && !runningIds.has(id) && !unchecked.has(id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [idsKey, runningIds, unchecked],
  );
  const pickDisabled = picked.length === 0 || mainBusy || picking;

  useEffect(() => {
    if (!idsKey || !anyRunning) return;
    let cancelled = false;
    const poll = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/agent/running", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json() as { runningSessionIds?: string[] };
        if (!cancelled) setRunningIds(new Set(data.runningSessionIds ?? []));
      } catch {
        /* next poll */
      }
    };
    void poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [idsKey, anyRunning]);

  return (
    <div style={{ paddingLeft: 16, paddingRight: isMobile ? 16 : 52, paddingBottom: 6 }}>
      <div
        role="group"
        aria-label={t("chat.forkChat.barLabel")}
        style={{
          maxWidth: "var(--chat-content-max-width, 820px)",
          margin: "0 auto",
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
          fontSize: 12,
          color: "var(--text-muted)",
        }}
      >
        <span
          title={run.question.trim() ? run.question.trim().slice(0, 300) : undefined}
          style={{ color: "var(--text-dim)", fontSize: 11 }}
        >
          {t("chat.forkChat.barLabel")}
        </span>
        {run.forks.map((fork, index) => {
          const running = Boolean(fork.sessionId && !fork.error && (runningIds === null || runningIds.has(fork.sessionId)));
          const failed = Boolean(fork.error);
          const title = failed
            ? `${fork.label}: ${fork.error}`
            : running ? t("chat.forkChat.running", { model: fork.label }) : t("chat.forkChat.open", { model: fork.label });
          const id = fork.sessionId;
          const selectable = Boolean(id && !failed && !running);
          return (
            <span
              key={id ?? `${fork.provider}:${fork.modelId}:${index}`}
              style={{ display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0 }}
            >
              {selectable && id && (
                <input
                  type="checkbox"
                  checked={!unchecked.has(id)}
                  title={t("chat.forkChat.pick", { model: fork.label })}
                  aria-label={t("chat.forkChat.pick", { model: fork.label })}
                  onChange={() => setUnchecked((current) => {
                    const next = new Set(current);
                    if (next.has(id)) next.delete(id); else next.add(id);
                    return next;
                  })}
                  style={{ margin: 0, cursor: "pointer", accentColor: "var(--accent)" }}
                />
              )}
            <button
              type="button"
              title={title}
              disabled={!fork.sessionId || !onOpen}
              onClick={() => fork.sessionId && onOpen?.(fork.sessionId, fork.label)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                height: 24,
                maxWidth: 220,
                padding: "0 8px",
                border: "1px solid var(--border)",
                borderRadius: 12,
                background: "var(--bg-panel)",
                color: failed ? "#dc2626" : "var(--text-muted)",
                cursor: fork.sessionId && onOpen ? "pointer" : "default",
                fontSize: 12,
              }}
            >
              {running ? (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite", flexShrink: 0 }} aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                </svg>
              ) : failed ? (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" style={{ flexShrink: 0 }}>
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
                  <polyline points="1.5 5 4 7.5 8.5 2.5" />
                </svg>
              )}
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{fork.label}</span>
            </button>
            </span>
          );
        })}
        {/* The decision and the dismiss wrap together. */}
        <span style={{ display: "inline-flex", alignItems: "center", gap: 2, whiteSpace: "nowrap" }}>
          <button
            type="button"
            onClick={() => onPickup(picked)}
            disabled={pickDisabled}
            title={picked.length === 0 ? (anyRunning ? t("chat.forkChat.waiting") : t("chat.forkChat.nothingPicked")) : mainBusy ? t("chat.forkChat.mainBusy") : undefined}
            style={{
              height: 24,
              padding: "0 10px",
              border: "1px solid var(--accent)",
              borderRadius: 12,
              background: "none",
              color: "var(--accent)",
              cursor: pickDisabled ? "not-allowed" : "pointer",
              opacity: pickDisabled ? 0.5 : 1,
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            {t("chat.forkChat.pickup", { count: String(picked.length) })}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            title={t("chat.forkChat.dismiss")}
            aria-label={t("chat.forkChat.dismiss")}
            style={{
              display: "grid",
              placeItems: "center",
              width: 22,
              height: 22,
              padding: 0,
              border: "none",
              background: "none",
              color: "var(--text-dim)",
              cursor: "pointer",
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </span>
      </div>
    </div>
  );
}
