import type { SessionStatsInfo } from "./pi-types";
import type { ChatContextUsage } from "./chat-toolbar-feed";

/** What the composer's footer shows of the session: how much of the input the cache served, and the window's use. */
export interface ComposerUsage {
  /** Share of the input tokens read from the provider's prompt cache, 0-100; null before any input. */
  cacheHitPercent: number | null;
  cacheRead: number;
  cacheWrite: number;
  /** Input tokens that were neither read from nor written to the cache. */
  uncachedInput: number;
  context: ChatContextUsage | null;
}

/**
 * The session's input is `uncached + cache read + cache write` tokens, and the cache served the
 * read share of it. Totals of the whole session, as the stats popover counts them.
 */
export function composerUsage(
  stats: Pick<SessionStatsInfo, "tokens"> | null,
  context: ChatContextUsage | null,
): ComposerUsage | null {
  const tokens = stats?.tokens;
  const input = tokens ? tokens.input + tokens.cacheRead + tokens.cacheWrite : 0;
  const hasContext = context !== null && context.contextWindow > 0;
  if (input <= 0 && !hasContext) return null;
  return {
    cacheHitPercent: tokens && input > 0 ? (tokens.cacheRead / input) * 100 : null,
    cacheRead: tokens?.cacheRead ?? 0,
    cacheWrite: tokens?.cacheWrite ?? 0,
    uncachedInput: tokens?.input ?? 0,
    context: hasContext ? context : null,
  };
}
