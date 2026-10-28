import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { FORK_CHAT_CAPABILITIES_DEFAULT, type ForkChatCapabilities } from "./fork-chat";
import { readRegularFileText } from "./regular-file";

/**
 * What a fork chat's sessions may load (extensions, MCP), chosen in Settings ›
 * General, in `pi-web-fork-chat.json` beside pi's own files. It belongs to this
 * instance rather than to a browser: the fork-chat route reads it at every
 * start, so a client cannot widen it. The file holds just these two flags and
 * writes replace it whole, so a reader sees the old or the new choice, never
 * half of one.
 */
const MAX_BYTES = 4 * 1024;

export function getForkChatPreferencePath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-fork-chat.json");
}

/** Never throws: a missing, unreadable or invalid file reads as the default (nothing allowed). */
export function readForkChatCapabilities(path?: string): ForkChatCapabilities {
  try {
    const text = readRegularFileText(path ?? getForkChatPreferencePath(), MAX_BYTES);
    if (text === undefined) return { ...FORK_CHAT_CAPABILITIES_DEFAULT };
    const raw = JSON.parse(text) as { extensions?: unknown; mcp?: unknown } | null;
    return { extensions: raw?.extensions === true, mcp: raw?.mcp === true };
  } catch {
    return { ...FORK_CHAT_CAPABILITIES_DEFAULT };
  }
}

export function writeForkChatCapabilities(next: ForkChatCapabilities, path?: string): void {
  const target = path ?? getForkChatPreferencePath();
  mkdirSync(dirname(target), { recursive: true });
  writePrivateFileAtomicSync(target, JSON.stringify({ extensions: next.extensions, mcp: next.mcp }, null, 2) + "\n");
}
