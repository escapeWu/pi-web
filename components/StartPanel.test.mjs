import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { StartPanel } = await jiti.import("./StartPanel.tsx");
const { ContextPanel } = await jiti.import("./ContextPanel.tsx");
const { enMessages } = await jiti.import("@/lib/i18n/messages/en.ts");

const h = React.createElement;
const noop = () => {};
const entry = (id, extra = {}) => ({ id, title: `Title ${id}`, icon: h("i"), onSelect: noop, ...extra });
const render = (element) => renderToStaticMarkup(h(I18nProvider, null, element));

test("the start page lists the panel's views, then the plugins' entries under their own heading", () => {
  const html = render(h(StartPanel, {
    builtIn: [entry("files", { description: "Browse files" }), entry("terminal", { disabledReason: "Select project…" })],
    plugins: [entry("plugin:memory", { title: "Memory", description: "Browse notes" })],
    label: "Start",
    pluginsLabel: "Plugins",
  }));
  assert.match(html, /<section class="start-panel" aria-label="Start">/);
  assert.equal((html.match(/class="start-card"/g) ?? []).length, 3);
  assert.match(html, /<span class="start-card-title">Title files<\/span><span class="start-card-description">Browse files<\/span>/);
  // A card that cannot be used says why, and is not clickable.
  assert.match(html, /<button type="button" class="start-card" disabled="" title="Select project…">/);
  assert.match(html, /<h3 class="start-panel-heading">Plugins<\/h3>/);
  assert.ok(html.indexOf("Title files") < html.indexOf("Plugins") && html.indexOf("Plugins") < html.indexOf("Memory"));
});

test("without plugin entries the start page has no plugins heading", () => {
  const html = render(h(StartPanel, { builtIn: [entry("files")], plugins: [], label: "Start", pluginsLabel: "Plugins" }));
  assert.doesNotMatch(html, /start-panel-heading/);
});

test("every message the panel views use exists", () => {
  for (const key of [
    "panel.newTab", "panel.start", "panel.plugins", "panel.needsSession",
    "panel.entry.files", "panel.entry.filesDesc", "panel.entry.terminal", "panel.entry.terminalDesc",
    "panel.entry.sideChat", "panel.entry.sideChatDesc", "panel.entry.context", "panel.entry.contextDesc",
    "panel.context.usage", "panel.context.reload", "panel.context.tokens", "panel.context.unmeasured",
    "panel.context.noUsage", "panel.context.chars", "panel.context.toolsActive", "settings.filesPlacementPanel",
  ]) assert.equal(typeof enMessages[key], "string", key);
});

function contextPanel(props) {
  const t = (key, params = {}) => enMessages[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  return render(h(ContextPanel, { loading: false, prompt: null, tools: null, usage: null, onReload: noop, translate: t, ...props }));
}

test("the context view shows the window's use, the system prompt and the tools", () => {
  const html = contextPanel({
    prompt: "You are a coding assistant.",
    tools: [{ name: "read", description: "Read a file", active: true }, { name: "write", description: "Write", active: false }],
    usage: { percent: 72.5, tokens: 145000, contextWindow: 200000 },
  });
  assert.match(html, /class="context-meter is-warning" role="meter"[^>]*aria-valuenow="72.5"/);
  assert.match(html, /<span style="width:72.5%"><\/span>/);
  assert.match(html, /72\.5% · 145,000 tokens of 200k/);
  assert.match(html, /<pre class="context-prompt">You are a coding assistant\.<\/pre>/);
  assert.match(html, /27 characters/);
  assert.match(html, /1 of 2 active/);
  assert.match(html, /<li class="context-tool" title="Read a file">read<\/li>/);
  assert.match(html, /<li class="context-tool is-inactive" title="Write">write<\/li>/);
});

test("before anything is loaded the context view says so, and the reload is offered", () => {
  const html = contextPanel({});
  assert.match(html, /No usage reported yet/);
  assert.match(html, /System prompt has not loaded yet/);
  assert.match(html, /<button type="button" class="context-reload">Reload<\/button>/);
  assert.match(contextPanel({ loading: true }), /<button type="button" class="context-reload" disabled="">Loading system prompt…<\/button>/);
  assert.match(contextPanel({ prompt: "" }), /System prompt is empty/);
});

test("the composer footer shows the cache hit rate and a context ring, each with its counts on hover", async () => {
  const { ComposerUsage } = await jiti.import("./ComposerUsage.tsx");
  const html = render(h(ComposerUsage, {
    usage: { cacheHitPercent: 97.6, cacheRead: 9_760_000, cacheWrite: 120_000, uncachedInput: 20_000, context: { percent: 25.4, tokens: 50_800, contextWindow: 200_000 } },
  }));
  assert.match(html, /<span class="composer-usage-item" title="Cache read 9\.8M · written 120k · uncached input 20k tokens">Cache hit 98%<\/span>/);
  assert.match(html, /title="Context: 25\.4% · 50,800 tokens of 200k"/);
  assert.match(html, /stroke-dasharray="[\d.]+ 37\.69[\d]*"/);
  assert.match(html, /<\/svg>25%<\/span>/);
  // Past 90% the ring turns to the danger colour; without a window there is no ring.
  assert.match(render(h(ComposerUsage, { usage: { cacheHitPercent: null, cacheRead: 0, cacheWrite: 0, uncachedInput: 0, context: { percent: 95, tokens: 1, contextWindow: 10 } } })), /stroke="var\(--danger\)"/);
  const bare = render(h(ComposerUsage, { usage: { cacheHitPercent: 50, cacheRead: 1, cacheWrite: 0, uncachedInput: 1, context: null } }));
  assert.doesNotMatch(bare, /<svg/);
});
