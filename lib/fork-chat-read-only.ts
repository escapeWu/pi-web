import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { PRESET_READ_ONLY } from "./tool-presets";

// A fork chat session is read-only, whatever Settings lets it load. Its pinned
// selection is the Read-only preset, but that alone is not enough: pi activates
// the tools an extension registers, so an installed extension (or MCP server)
// would put its own tools in the fork's loadout beside `read`. Settings ›
// General › Fork chat decides *what* a fork may load (extensions, MCP), never
// whether it may write: this module is that guarantee, in two places.
//
// - Activation: `filterForkChatActiveTools()` narrows the loadout to the
//   read-only coding tools, `memory` (whose read actions are all it may call),
//   and whatever a tool declares `annotations.readOnlyHint: true`.
// - Every call: `createForkChatReadOnlyPolicyExtension()` re-checks, because an
//   extension registering later, a branch restore or a `set_tools` command can
//   put a tool back in the loadout. It reads the arguments too, so `memory`'s
//   write actions are refused while its reads go through.

export const FORK_CHAT_READ_ONLY_POLICY_EXTENSION_NAME = "pi-web-fork-chat-read-only";

const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set(PRESET_READ_ONLY);

/**
 * Tools whose capability depends on their arguments: only these actions read.
 * `memory` (pi-cc-memory) is one tool with reads and writes; the allowlist is
 * what may run, so a write action added later is refused instead of admitted.
 */
export const FORK_CHAT_READ_ONLY_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  memory: ["status", "list", "read", "index", "search"],
};

export interface ForkChatToolLike {
  name: string;
  annotations?: { readOnlyHint?: boolean } | null;
}

/** The tool may be in a fork's loadout: a read-only coding tool, a listed read action tool, or one that declares itself read-only. */
export function isForkChatToolAllowed(tool: ForkChatToolLike | undefined, name: string): boolean {
  if (READ_ONLY_TOOL_NAMES.has(name) || name in FORK_CHAT_READ_ONLY_ACTIONS) return true;
  return tool?.annotations?.readOnlyHint === true;
}

/**
 * Narrow a fork's active tools. A name whose tool is not registered (yet) is
 * dropped unless it is one of the read-only names: an unknown tool could be
 * anything.
 */
export function filterForkChatActiveTools(
  session: { getAllTools(): readonly ForkChatToolLike[] },
  names: readonly string[],
): string[] {
  const registered = new Map(session.getAllTools().map((tool) => [tool.name, tool]));
  return names.filter((name) => isForkChatToolAllowed(registered.get(name), name));
}

function actionOf(input: unknown): string | undefined {
  const action = (input as { action?: unknown } | null | undefined)?.action;
  return typeof action === "string" ? action : undefined;
}

export function forkChatWriteBlockReason(toolName: string): string {
  return `This is a fork chat session and it is read-only: "${toolName}" is not one of the read-only tools (read, grep, find, ls), so the call was blocked. Ask in the main session to make changes.`;
}

/** Why a call is refused, or undefined when it may run. */
export function forkChatBlockReason(
  tool: ForkChatToolLike | undefined,
  toolName: string,
  input: unknown,
): string | undefined {
  if (READ_ONLY_TOOL_NAMES.has(toolName)) return undefined;
  const actions = FORK_CHAT_READ_ONLY_ACTIONS[toolName];
  if (actions) {
    const action = actionOf(input);
    return action !== undefined && actions.includes(action)
      ? undefined
      : `This is a fork chat session and it is read-only: "${toolName}" allows only ${actions.join(", ")} here${
          action === undefined ? "" : `, not "${action}"`
        }. Ask in the main session to change memory.`;
  }
  if (tool?.annotations?.readOnlyHint === true) return undefined;
  return forkChatWriteBlockReason(toolName);
}

export function createForkChatReadOnlyPolicyExtension(): InlineExtension {
  return {
    name: FORK_CHAT_READ_ONLY_POLICY_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      // Nested calls (a tool another tool issued) pass through here as well.
      pi.on("tool_call", (event) => {
        const tool = pi.getAllTools().find((candidate) => candidate.name === event.toolName);
        const reason = forkChatBlockReason(tool, event.toolName, (event as { input?: unknown }).input);
        return reason === undefined ? undefined : { block: true, reason };
      });
    },
  };
}
