"use client";

import type { ChatContextUsage } from "@/lib/chat-toolbar-feed";
import type { Translate } from "@/lib/i18n/types";
import { formatCompactCount } from "@/lib/session-stats-format";
import type { ToolEntry } from "@/lib/tool-presets";

interface Props {
  loading: boolean;
  prompt: string | null;
  tools: ToolEntry[] | null;
  usage: ChatContextUsage | null;
  onReload: () => void;
  translate: Translate;
}

function meterClass(percent: number | null): string {
  if (percent !== null && percent > 90) return "context-meter is-danger";
  if (percent !== null && percent > 70) return "context-meter is-warning";
  return "context-meter";
}

/**
 * What the model is given, in a right-panel tab: how full the context window is, the system
 * prompt and the tools it may call. The same data as the toolbar's System and Tools panels.
 */
export function ContextPanel({ loading, prompt, tools, usage, onReload, translate }: Props) {
  const activeTools = tools?.filter((tool) => tool.active) ?? [];
  const percent = usage?.percent ?? null;
  return (
    <section className="context-panel" aria-label={translate("panel.entry.context")}>
      <div className="context-panel-inner">
        <div>
          <div className="context-section-head">
            <span>{translate("panel.context.usage")}</span>
            <button type="button" className="context-reload" disabled={loading} onClick={onReload}>
              {translate(loading ? "system.loading" : "panel.context.reload")}
            </button>
          </div>
          {usage?.contextWindow ? (
            <>
              <div className={meterClass(percent)} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
                <span style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }} />
              </div>
              <div className="context-usage-line">
                {percent !== null && usage.tokens !== null
                  ? translate("panel.context.tokens", {
                    percent: percent.toFixed(1),
                    tokens: usage.tokens.toLocaleString(),
                    window: formatCompactCount(usage.contextWindow),
                  })
                  : translate("panel.context.unmeasured", { window: formatCompactCount(usage.contextWindow) })}
              </div>
            </>
          ) : (
            <div className="context-empty">{translate("panel.context.noUsage")}</div>
          )}
        </div>

        <div>
          <div className="context-section-head">
            <span>{translate("system.prompt")}</span>
            {prompt ? <span>{translate("panel.context.chars", { count: prompt.length.toLocaleString() })}</span> : null}
          </div>
          {prompt ? (
            <pre className="context-prompt">{prompt}</pre>
          ) : (
            <div className="context-empty">
              {prompt === "" ? translate("system.empty") : loading ? translate("system.loading") : translate("system.load")}
            </div>
          )}
        </div>

        <div>
          <div className="context-section-head">
            <span>{translate("tools.label")}</span>
            {tools ? <span>{translate("panel.context.toolsActive", { active: activeTools.length, total: tools.length })}</span> : null}
          </div>
          {tools ? (
            <ul className="context-tools">
              {tools.map((tool) => (
                <li
                  key={tool.name}
                  className={`context-tool${tool.active ? "" : " is-inactive"}`}
                  title={tool.description}
                >
                  {tool.name}
                </li>
              ))}
            </ul>
          ) : (
            <div className="context-empty">{loading ? translate("system.loading") : translate("system.load")}</div>
          )}
        </div>
      </div>
    </section>
  );
}
