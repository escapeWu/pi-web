"use client";

import type { ReactNode } from "react";

export interface StartEntry {
  id: string;
  title: string;
  description?: string;
  icon: ReactNode;
  onSelect: () => void;
  /** Why the entry cannot be used now: it shows dimmed, with this as its tooltip. */
  disabledReason?: string;
}

interface Props {
  /** The panel's own views. */
  builtIn: readonly StartEntry[];
  /** What the session's extensions list (`pi-web/v1/panel-entry`). */
  plugins: readonly StartEntry[];
  label: string;
  pluginsLabel: string;
}

function StartCard({ entry }: { entry: StartEntry }) {
  return (
    <li>
      <button
        type="button"
        className="start-card"
        disabled={entry.disabledReason !== undefined}
        title={entry.disabledReason ?? entry.description}
        onClick={entry.onSelect}
      >
        <span className="start-card-icon" aria-hidden="true">{entry.icon}</span>
        <span className="start-card-text">
          <span className="start-card-title">{entry.title}</span>
          {entry.description && <span className="start-card-description">{entry.description}</span>}
        </span>
      </button>
    </li>
  );
}

/**
 * The right panel's start page: one card for each of the panel's views, then the entries the
 * session's extensions list. A card opens a view; a plugin's runs that extension's command.
 */
export function StartPanel({ builtIn, plugins, label, pluginsLabel }: Props) {
  return (
    <section className="start-panel" aria-label={label}>
      <div className="start-panel-inner">
        <ul className="start-panel-grid">
          {builtIn.map((entry) => <StartCard key={entry.id} entry={entry} />)}
        </ul>
        {plugins.length > 0 && (
          <div>
            <h3 className="start-panel-heading">{pluginsLabel}</h3>
            <ul className="start-panel-grid">
              {plugins.map((entry) => <StartCard key={entry.id} entry={entry} />)}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
