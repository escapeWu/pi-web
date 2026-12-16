import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// The layout with the file browser in the right panel (the desktop setting's third choice),
// rendered. useFilesPlacement's server snapshot is always "below", so the hook is aliased to a
// fixture that answers "panel", as SessionSidebar.tabs.test.mjs does for "tab"; it needs a process
// of its own for the same reason.
const placementHook = fileURLToPath(new URL("../hooks/useFilesPlacement", import.meta.url))
  .replaceAll("\\", "/")
  .replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    [placementHook]: fileURLToPath(new URL("./__fixtures__/files-placement-panel.mjs", import.meta.url)),
  },
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SessionSidebar } = await jiti.import("./SessionSidebar.tsx");

const h = React.createElement;
const noop = () => {};

function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(SessionSidebar, {
    selectedSessionId: null,
    onSelectSession: noop,
    ...props,
  })));
}

test("the fixture stands in for the whole hook module", async () => {
  const hookSource = await readFile(new URL("../hooks/useFilesPlacement.ts", import.meta.url), "utf8");
  const fixture = await import("./__fixtures__/files-placement-panel.mjs");
  const exported = [...hookSource.matchAll(/^export (?:const|function) (\w+)/gm)].map((match) => match[1]);
  assert.deepEqual(Object.keys(fixture).sort(), exported.sort());
  assert.equal(fixture.useFilesPlacement(), "panel");
});

test("with the files in the right panel the sidebar shows sessions alone, under the brand", () => {
  const html = render({ selectedCwd: "/work/alpha", onOpenTerminal: noop });
  // No tabs to choose from, no files section below the sessions.
  assert.doesNotMatch(html, /role="tab"|role="tablist"|sidebar-files-section|is-files-below|sidebar-files-resize-handle/);
  assert.match(html, /sidebar-brand/);
  // The sessions are not behind a tab.
  assert.match(html, /<div id="session-sidebar-panel-sessions" role="region" aria-label="Sessions" class="sidebar-panel sidebar-sessions-panel"/);
  assert.doesNotMatch(html, /id="session-sidebar-panel-sessions"[^>]* hidden/);
});

test("the browser is drawn only where the panel gives it a host", () => {
  // The host is not there yet (the page has not rendered it): nothing of the browser is drawn,
  // and no layout of the sidebar's own stands in for it.
  assert.doesNotMatch(render({ selectedCwd: "/work/alpha", filesHost: null }), /session-sidebar-panel-files|sidebar-files-head/);
  assert.doesNotMatch(render({ selectedCwd: "/work/alpha" }), /session-sidebar-panel-files|sidebar-files-head/);
});
