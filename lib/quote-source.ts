import { splitQuotedPassage } from "./quote-reference";
import { compactText, findTextRange } from "./text-anchor";

/** A user message's blockquote that offers "jump to source" (components/QuoteSourceJump.tsx). */
export const QUOTE_BLOCK_SELECTOR = ".quote-jump-wrap";

/**
 * Which message `body` was quoted from, found in the messages themselves
 * rather than on the page: the page leaves out a folded process, a row
 * outside the render window. `texts[i]` is what message `i` can be quoted
 * for (null when it cannot be a source); only messages before `before` count,
 * nearest first, since a quote is of something already said. Its index, or -1.
 */
export function findQuoteSourceIndex(texts: readonly (string | null)[], before: number, body: string): number {
  // A long passage came back as its beginning and its end around an ellipsis.
  const { head, tail } = splitQuotedPassage(body);
  const needle = compactText(head);
  if (!needle) return -1;
  const tailNeedle = tail ? compactText(tail) : "";
  for (let index = Math.min(before, texts.length) - 1; index >= 0; index -= 1) {
    const text = texts[index];
    if (!text) continue;
    const compact = compactText(text);
    const at = compact.indexOf(needle);
    if (at === -1) continue;
    if (tailNeedle && compact.indexOf(tailNeedle, at + needle.length) === -1) continue;
    return index;
  }
  return -1;
}

/** The first passage of `body` under any of `roots`, outside the sent quotes themselves (a quote shown elsewhere is not the passage it quotes). */
export function findQuotePassage(roots: Iterable<Node>, body: string): Range | null {
  // The beginning of the passage: a truncated quote's ellipsis is not on the page.
  const head = splitQuotedPassage(body).head;
  for (const root of roots) {
    const range = findTextRange(root, head, (node) => !node.parentElement?.closest(QUOTE_BLOCK_SELECTOR));
    if (range) return range;
  }
  return null;
}

/**
 * Where in the rendered chat `body` was quoted from, by what is on the page:
 * the nearest message before the one holding `blockquote` that says it.
 */
export function findQuoteSourceInChat(chat: HTMLElement, blockquote: HTMLElement, body: string): Range | null {
  const entries = Array.from(chat.querySelectorAll<HTMLElement>("[data-entry-id]"));
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    // Only messages above the quote: skip it, what contains it and what follows.
    if (entry.contains(blockquote) || !(entry.compareDocumentPosition(blockquote) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const range = findQuotePassage([entry], body);
    if (range) return range;
  }
  return null;
}
