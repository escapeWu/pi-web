import { readFileSync, realpathSync, statSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";

// Web plugins (ADR 0008): a pi extension registers a browser card for one of its tools
// with a message on pi's event bus, and hands a `ctx.ui.custom` request to that card with
// another. A command's `custom()` names its card in the claim itself. Nothing here is a
// pi-web setting: a card exists only where pi registered the tool or command, and its module
// is read from inside that tool's or command's own folder.

export const WEB_CARD_CHANNEL = "pi-web/v1/tool-card";
export const WEB_CLAIM_CHANNEL = "pi-web/v1/claim-ui";
/** An entry for the right panel's start page: a title that runs one of the extension's own commands. */
export const WEB_PANEL_ENTRY_CHANNEL = "pi-web/v1/panel-entry";

/** A card module is one self-contained file; bigger than this is refused. */
export const WEB_CARD_MAX_BYTES = 2 * 1024 * 1024;
const MODULE_EXTENSIONS = new Set([".js", ".mjs", ".ts", ".mts"]);
const TYPESCRIPT_EXTENSIONS = new Set([".ts", ".mts"]);
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

/** The part of pi's EventBus the host uses (`createEventBus()` from the SDK). */
export type WebPluginEventBus = {
  on(channel: string, handler: (data: unknown) => void): () => void;
};

export type WebCardRegistration = { tool: string; entry: string };

/** A card's module: read only inside its extension's own folder. */
export type WebCardModuleRef = {
  /** The extension's own folder: its package root, or its extension file's directory. */
  root: string;
  /** Absolute path of the module, inside `root`. */
  entry: string;
};

export type WebCard = WebCardModuleRef & { tool: string };

/** Where a command's card shows: in the extension panel's place, or in a right-panel tab. */
export type WebCardPlacement = "float" | "panel";

/**
 * `pi-web/v1/claim-ui`. A tool's call names the call, whose tool registered the card. A
 * command's `custom()` names its card's module and placement, and hands over two functions
 * on pi's in-process bus: `props()`, the JSON its card draws, and `onMessage`, what the card
 * sends back.
 */
export type WebCardClaim =
  | { toolCallId: string }
  | {
    entry: string;
    placement: WebCardPlacement;
    props?: () => unknown;
    onMessage?: (message: unknown) => void;
  };

/**
 * `pi-web/v1/panel-entry { id, title, description?, command }`: what an extension lists on the
 * right panel's start page. Clicking it runs `/<command>` in the session, the same prompt a
 * person types, so the command opens its own card (`claim-ui` with `placement: "panel"`). It
 * lists nothing the session lacks: an entry whose command pi did not register is not shown.
 */
export type PanelEntry = { id: string; title: string; description?: string; command: string };

const PANEL_ENTRY_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const PANEL_ENTRY_TITLE_MAX = 40;
const PANEL_ENTRY_DESCRIPTION_MAX = 120;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export function parsePanelEntryMessage(data: unknown): PanelEntry | null {
  if (!data || typeof data !== "object") return null;
  const { id, title, description, command } = data as { id?: unknown; title?: unknown; description?: unknown; command?: unknown };
  if (typeof id !== "string" || !PANEL_ENTRY_ID_PATTERN.test(id)) return null;
  if (typeof command !== "string" || !PANEL_ENTRY_ID_PATTERN.test(command)) return null;
  if (typeof title !== "string") return null;
  const shownTitle = title.trim();
  if (shownTitle.length === 0 || shownTitle.length > PANEL_ENTRY_TITLE_MAX || CONTROL_CHARACTERS.test(shownTitle)) return null;
  if (description === undefined) return { id, title: shownTitle, command };
  if (typeof description !== "string") return null;
  const shownDescription = description.trim();
  if (shownDescription.length > PANEL_ENTRY_DESCRIPTION_MAX || CONTROL_CHARACTERS.test(shownDescription)) return null;
  return shownDescription ? { id, title: shownTitle, description: shownDescription, command } : { id, title: shownTitle, command };
}

/** The entries whose command the session has, in the start page's order: by title, then id. */
export function resolvePanelEntries(entries: ReadonlyMap<string, PanelEntry>, commandNames: Iterable<string>): PanelEntry[] {
  if (entries.size === 0) return [];
  const commands = new Set(commandNames);
  return [...entries.values()]
    .filter((entry) => commands.has(entry.command))
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export function isWebCardToolName(value: unknown): value is string {
  return typeof value === "string" && TOOL_NAME_PATTERN.test(value);
}

function isEntry(entry: unknown): entry is string {
  return typeof entry === "string" && entry.length > 0 && entry.length <= 1024 && !entry.includes("\0");
}

export function parseToolCardMessage(data: unknown): WebCardRegistration | null {
  if (!data || typeof data !== "object") return null;
  const { tool, entry } = data as { tool?: unknown; entry?: unknown };
  if (!isWebCardToolName(tool) || !isEntry(entry)) return null;
  return { tool, entry };
}

export function parseClaimMessage(data: unknown): WebCardClaim | null {
  if (!data || typeof data !== "object") return null;
  const { toolCallId, entry, placement, props, onMessage } = data as {
    toolCallId?: unknown;
    entry?: unknown;
    placement?: unknown;
    props?: unknown;
    onMessage?: unknown;
  };
  if (toolCallId !== undefined) {
    return typeof toolCallId === "string" && toolCallId.length > 0 && toolCallId.length <= 512
      ? { toolCallId }
      : null;
  }
  if (!isEntry(entry)) return null;
  if (placement !== undefined && placement !== "float" && placement !== "panel") return null;
  return {
    entry,
    placement: placement ?? "float",
    ...(typeof props === "function" ? { props: props as () => unknown } : {}),
    ...(typeof onMessage === "function" ? { onMessage: onMessage as (message: unknown) => void } : {}),
  };
}

/**
 * The host one session's resource loader shares its event bus with. It subscribes before
 * extensions load, so their default exports' registrations are heard; a reload runs them
 * again and the last registration for a tool wins. Claims are answered by the wrapper,
 * which knows the custom request being opened.
 */
export class WebPluginHost {
  private readonly registrations = new Map<string, string>();
  private readonly panelEntries = new Map<string, PanelEntry>();
  private claimHandler: ((claim: WebCardClaim) => void) | null = null;

  constructor(bus: WebPluginEventBus) {
    bus.on(WEB_CARD_CHANNEL, (data) => {
      const registration = parseToolCardMessage(data);
      if (registration) this.registrations.set(registration.tool, registration.entry);
    });
    bus.on(WEB_CLAIM_CHANNEL, (data) => {
      const claim = parseClaimMessage(data);
      if (claim) this.claimHandler?.(claim);
    });
    bus.on(WEB_PANEL_ENTRY_CHANNEL, (data) => {
      const entry = parsePanelEntryMessage(data);
      if (entry) this.panelEntries.set(entry.id, entry);
    });
  }

  onClaim(handler: ((claim: WebCardClaim) => void) | null): void {
    this.claimHandler = handler;
  }

  getRegistrations(): ReadonlyMap<string, string> {
    return this.registrations;
  }

  getPanelEntries(): ReadonlyMap<string, PanelEntry> {
    return this.panelEntries;
  }
}

type SourceInfoLike = { path?: unknown; origin?: unknown; baseDir?: unknown };

function isSyntheticPath(path: string): boolean {
  return path.startsWith("builtin:") || (path.startsWith("<") && path.endsWith(">"));
}

/**
 * The folder a tool's card may read from. A package's extension has the package root as
 * its `baseDir` (pi's package manager sets both together). Any other extension is its own
 * folder when pi names a directory (an extension path given as a folder), else its file's
 * directory, never the shared extensions folder pi lists it from. Built-in and inline
 * extensions have no folder.
 */
export function webCardRoot(sourceInfo: unknown, isDirectory: (path: string) => boolean = isDirectoryPath): string | null {
  if (!sourceInfo || typeof sourceInfo !== "object") return null;
  const { path, origin, baseDir } = sourceInfo as SourceInfoLike;
  if (typeof path !== "string" || path.length === 0 || isSyntheticPath(path) || !isAbsolute(path)) return null;
  if (origin === "package" && typeof baseDir === "string" && isAbsolute(baseDir) && (baseDir === path || isWithin(baseDir, path))) {
    return baseDir;
  }
  return isDirectory(path) ? path : dirname(path);
}

function isDirectoryPath(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * The cards a session has: each registration whose tool the session has, resolved against
 * that tool's own folder. A registration for a tool pi did not register (disabled,
 * untrusted, Chat only, a side chat's allow-list) resolves to nothing.
 */
export function resolveWebCards(
  registrations: ReadonlyMap<string, string>,
  tools: readonly { name: string; sourceInfo?: unknown }[],
): Map<string, WebCard> {
  const cards = new Map<string, WebCard>();
  if (registrations.size === 0) return cards;
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  for (const [tool, entry] of registrations) {
    const info = byName.get(tool);
    if (!info) continue;
    const card = resolveWebCardModule(info.sourceInfo, entry);
    if (card) cards.set(tool, { tool, ...card });
  }
  return cards;
}

/**
 * A card module named relative to the folder of the extension that registered the tool or
 * command (`sourceInfo`): inside that folder, with a module's extension, or nothing.
 */
export function resolveWebCardModule(sourceInfo: unknown, entry: string): WebCardModuleRef | null {
  const root = webCardRoot(sourceInfo);
  if (!root || isAbsolute(entry)) return null;
  const entryPath = resolve(root, entry);
  if (!isWithin(root, entryPath) || !MODULE_EXTENSIONS.has(extname(entryPath).toLowerCase())) return null;
  return { root, entry: entryPath };
}

declare global {
  var __piWebCardsByCwd: Map<string, Map<string, WebCard>> | undefined;
  var __piWebPanelEntriesByCwd: Map<string, PanelEntry[]> | undefined;
  var __piWebGlobalPanelEntries: PanelEntry[] | undefined;
}

function cardsByCwd(): Map<string, Map<string, WebCard>> {
  globalThis.__piWebCardsByCwd ??= new Map();
  return globalThis.__piWebCardsByCwd;
}

function panelEntriesByCwd(): Map<string, PanelEntry[]> {
  globalThis.__piWebPanelEntriesByCwd ??= new Map();
  return globalThis.__piWebPanelEntriesByCwd;
}

/**
 * A normal session's cards, kept for its folder in this process: a session read without a
 * live runtime draws its past calls with the cards its folder last loaded.
 */
export function rememberWebCards(cwd: string, cards: ReadonlyMap<string, WebCard>): void {
  if (cards.size === 0) cardsByCwd().delete(cwd);
  else cardsByCwd().set(cwd, new Map(cards));
}

export function recalledWebCards(cwd: string): Map<string, WebCard> {
  return new Map(cardsByCwd().get(cwd) ?? []);
}

export function rememberPanelEntries(cwd: string, entries: readonly PanelEntry[]): void {
  if (entries.length === 0) panelEntriesByCwd().delete(cwd);
  else panelEntriesByCwd().set(cwd, entries.map((entry) => ({ ...entry })));
}

export function recalledPanelEntries(cwd: string): PanelEntry[] {
  return (panelEntriesByCwd().get(cwd) ?? []).map((entry) => ({ ...entry }));
}

export function rememberGlobalPanelEntries(entries: readonly PanelEntry[]): void {
  globalThis.__piWebGlobalPanelEntries = entries.map((entry) => ({ ...entry }));
}

export function recalledGlobalPanelEntries(): PanelEntry[] {
  return (globalThis.__piWebGlobalPanelEntries ?? []).map((entry) => ({ ...entry }));
}

export type WebCardModule =
  | { ok: true; code: string; version: string }
  | { ok: false; status: number; error: string };

const moduleCache = new Map<string, { key: string; code: string }>();

/**
 * The card's module as the browser runs it: read only inside its extension's real folder, a
 * regular file, TypeScript with its types stripped as Node strips them (no transforms,
 * no bundling).
 */
export function readWebCardModule(card: WebCardModuleRef): WebCardModule {
  let realRoot: string;
  let realEntry: string;
  try {
    realRoot = realpathSync(card.root);
    realEntry = realpathSync(card.entry);
  } catch {
    return { ok: false, status: 404, error: "Card module not found" };
  }
  if (!isWithin(realRoot, realEntry)) return { ok: false, status: 404, error: "Card module not found" };
  const stats = statSync(realEntry);
  if (!stats.isFile()) return { ok: false, status: 404, error: "Card module not found" };
  if (stats.size > WEB_CARD_MAX_BYTES) return { ok: false, status: 413, error: "Card module is too large" };
  const version = `${Math.trunc(stats.mtimeMs)}-${stats.size}`;
  const cached = moduleCache.get(realEntry);
  if (cached?.key === version) return { ok: true, code: cached.code, version };
  const source = readFileSync(realEntry, "utf8");
  let code = source;
  if (TYPESCRIPT_EXTENSIONS.has(extname(realEntry).toLowerCase())) {
    try {
      code = stripTypeScriptTypes(source, { mode: "strip" });
    } catch (error) {
      return { ok: false, status: 422, error: error instanceof Error ? error.message : String(error) };
    }
  }
  moduleCache.set(realEntry, { key: version, code });
  return { ok: true, code, version };
}
