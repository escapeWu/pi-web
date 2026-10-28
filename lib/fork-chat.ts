/**
 * Fork chat (client-safe): the composer's model menu ticks up to
 * MAX_FORK_CHAT_MODELS models (the session's own included), and the question
 * goes to each of them in a fork of this conversation, an independent session
 * of its own (app/api/agent/[id]/fork-chat). The current session may sit the
 * question out (`mainAnswers: false`). Once a fork has finished, the bar picks
 * up the replies the user chooses and hands them to the current session in one
 * message, which compares them and decides. Which forks belong to a session is
 * page state, kept per browser in localStorage so the bar survives a remount
 * or a reload.
 */

/** Forks of one question: three at most. */
export const MAX_FORK_CHAT_MODELS = 3;

/**
 * What a fork may load beyond the read-only built-in tools; both off by default,
 * chosen in Settings › General and read by the fork-chat route at every start.
 * `extensions`: installed extensions and plugins. `mcp`: the built-ins that reach
 * other tools (codemode, tool search, MCP servers), under the read-only MCP policy.
 */
export interface ForkChatCapabilities {
  extensions: boolean;
  mcp: boolean;
}

export const FORK_CHAT_CAPABILITIES_DEFAULT: ForkChatCapabilities = { extensions: false, mcp: false };

export interface ForkChatModel {
  provider: string;
  modelId: string;
}

export interface ForkChatStartResult extends ForkChatModel {
  label: string;
  /** Missing when the session could not be created. */
  sessionId?: string;
  error?: string;
}

export interface ForkChatRun {
  mainSessionId: string;
  startedAt: number;
  /** The question the forks were asked (images are not kept): a pickup carries it when the current session never saw it. */
  question: string;
  /** False when the current session did not take the question: it answers only what is picked up. */
  mainAnswers: boolean;
  forks: ForkChatStartResult[];
}

const STORAGE_PREFIX = "pi-web:fork-chat:";
/** Longest question kept in localStorage. */
const QUESTION_MAX_CHARS = 20_000;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function sameForkChatModel(a: ForkChatModel | null | undefined, b: ForkChatModel | null | undefined): boolean {
  return Boolean(a && b && a.provider === b.provider && a.modelId === b.modelId);
}

export function readForkChatRun(sessionId: string | null | undefined): ForkChatRun | null {
  if (!sessionId) return null;
  try {
    const raw = storage()?.getItem(STORAGE_PREFIX + sessionId);
    if (!raw) return null;
    const run = JSON.parse(raw) as ForkChatRun;
    return run && run.mainSessionId === sessionId && Array.isArray(run.forks)
      ? { ...run, question: typeof run.question === "string" ? run.question : "", mainAnswers: run.mainAnswers !== false }
      : null;
  } catch {
    return null;
  }
}

export function saveForkChatRun(run: ForkChatRun): void {
  try {
    const kept = { ...run, question: run.question.slice(0, QUESTION_MAX_CHARS) };
    storage()?.setItem(STORAGE_PREFIX + run.mainSessionId, JSON.stringify(kept));
  } catch {
    /* quota or private mode: the bar is gone after a reload */
  }
  notify();
}

export function clearForkChatRun(sessionId: string): void {
  try {
    storage()?.removeItem(STORAGE_PREFIX + sessionId);
  } catch {
    /* ignore */
  }
  notify();
}

/** Drops the forks that were picked up; the run ends with its last fork. */
export function removeForkChats(run: ForkChatRun, sessionIds: ReadonlySet<string>): void {
  const forks = run.forks.filter((fork) => !fork.sessionId || !sessionIds.has(fork.sessionId));
  if (forks.length === 0) clearForkChatRun(run.mainSessionId);
  else saveForkChatRun({ ...run, forks });
}

export function subscribeForkChatRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function startForkChats(sessionId: string, body: {
  message: string;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
  models: Array<ForkChatModel & { label: string }>;
  thinkingLevel?: string;
  fresh?: boolean;
}): Promise<ForkChatStartResult[]> {
  const res = await fetch(`/api/agent/${encodeURIComponent(sessionId)}/fork-chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({})) as { forks?: ForkChatStartResult[]; error?: string };
  if (!res.ok || !Array.isArray(data.forks)) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data.forks;
}

interface ContentBlock {
  type?: string;
  text?: string;
}

/** The text of the last assistant message that has any, else the error that ended the run. */
export function lastAssistantText(messages: readonly unknown[]): { text: string } | { error: string } | null {
  let error: string | null = null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: string; content?: unknown; stopReason?: string; errorMessage?: string };
    if (message?.role === "user") break;
    if (message?.role !== "assistant") continue;
    const text = typeof message.content === "string"
      ? message.content
      : Array.isArray(message.content)
        ? (message.content as ContentBlock[])
            .filter((block) => block?.type === "text" && typeof block.text === "string")
            .map((block) => block.text)
            .join("\n\n")
        : "";
    if (text.trim()) return { text: text.trim() };
    if (!error && message.stopReason === "error" && message.errorMessage) error = message.errorMessage;
  }
  return error ? { error } : null;
}

/** The latest reply of a fork session, read like the viewer tab reads it. */
export async function fetchForkChatAnswer(sessionId: string): Promise<{ text: string } | { error: string } | null> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/context?tail=40`, { cache: "no-store" });
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const data = await res.json() as { context?: { messages?: unknown[] } };
  return lastAssistantText(data.context?.messages ?? []);
}

/**
 * The message handing picked-up replies to the current session: an intro, the
 * question when the session never saw it, then each reply under its fork's name.
 */
export function forkChatPickupPrompt(
  intro: string,
  question: { heading: string; text: string } | null,
  answers: ReadonlyArray<{ label: string; text: string }>,
): string {
  return [
    intro,
    ...(question?.text.trim() ? [`### ${question.heading}\n\n${question.text.trim()}`] : []),
    ...answers.map((answer) => `### ${answer.label}\n\n${answer.text}`),
  ].join("\n\n");
}
