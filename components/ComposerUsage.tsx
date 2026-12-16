"use client";

import { useI18n } from "@/hooks/useI18n";
import type { ComposerUsage as ComposerUsageInfo } from "@/lib/composer-usage";
import { formatCompactCount } from "@/lib/session-stats-format";

const RING_RADIUS = 6;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

function contextColor(percent: number | null): string {
  if (percent !== null && percent > 90) return "var(--danger)";
  if (percent !== null && percent > 70) return "var(--warning)";
  return "var(--accent)";
}

/**
 * The composer footer's two numbers: the cache hit rate of the session's input, and a ring of how
 * full the context window is. Hovering says the counts behind them.
 */
export function ComposerUsage({ usage }: { usage: ComposerUsageInfo }) {
  const { t } = useI18n();
  const { context } = usage;
  const percent = context?.percent ?? null;
  const cacheTitle = t("chat.cacheHitTitle", {
    read: formatCompactCount(usage.cacheRead),
    write: formatCompactCount(usage.cacheWrite),
    input: formatCompactCount(usage.uncachedInput),
  });
  const contextTitle = context
    ? `${t("session.context")}: ${percent !== null && context.tokens !== null
      ? t("panel.context.tokens", { percent: percent.toFixed(1), tokens: context.tokens.toLocaleString(), window: formatCompactCount(context.contextWindow) })
      : t("panel.context.unmeasured", { window: formatCompactCount(context.contextWindow) })}`
    : "";
  return (
    <div className="composer-usage">
      {usage.cacheHitPercent !== null && (
        <span className="composer-usage-item" title={cacheTitle}>
          {t("chat.cacheHit", { percent: Math.round(usage.cacheHitPercent) })}
        </span>
      )}
      {context && (
        <span className="composer-usage-item" title={contextTitle}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r={RING_RADIUS} fill="none" stroke="var(--border)" strokeWidth="2" />
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              stroke={contextColor(percent)}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={`${(Math.min(100, Math.max(0, percent ?? 0)) / 100) * RING_LENGTH} ${RING_LENGTH}`}
              transform="rotate(-90 8 8)"
            />
          </svg>
          {percent !== null ? `${Math.round(percent)}%` : "?"}
        </span>
      )}
    </div>
  );
}
