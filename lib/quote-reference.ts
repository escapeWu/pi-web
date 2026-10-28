// What a quoted selection becomes in the composer: a markdown blockquote, so
// it reads the same in the user's own bubble and for the model. A quote from a
// file names the file (and where in it the passage starts and ends) in a header
// line; one from the chat is the bare text, since the model already has that
// conversation. A long passage is quoted by its beginning and its end; the
// middle the reader can see in the file is left out.

/** How many characters of a long passage's beginning and end a quote keeps. */
export const QUOTE_EDGE_CHARS = 80;
/** What stands for the middle a long quote leaves out. */
export const QUOTE_ELLIPSIS = "....";

/**
 * The header labels a file quote has led with (`chat.quoteFromFile` of each
 * language), so a sent quote is recognised whichever language it was written
 * in. A test keeps the list in step with the language files.
 */
export const QUOTE_FILE_LABELS = ["Quoted from", "引用自"] as const;

/** A place in a text file, line and column both 1-based. */
export interface QuotePosition {
  line: number;
  column: number;
}

/** `text` as an inline code span; the fence outgrows any backtick run inside it. */
export function inlineCode(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Runs of whitespace as one space, trimmed: a passage copied out of rendered text carries line breaks of its own. */
function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * `text` as a quote shows it: whole when it is short, else its first and last
 * `QUOTE_EDGE_CHARS` characters around `QUOTE_ELLIPSIS`.
 */
export function quotePassage(text: string, edgeChars: number = QUOTE_EDGE_CHARS): string {
  const collapsed = collapseWhitespace(text);
  const characters = [...collapsed];
  if (characters.length <= edgeChars * 2) return text;
  return `${characters.slice(0, edgeChars).join("")} ${QUOTE_ELLIPSIS} ${characters.slice(-edgeChars).join("")}`;
}

/** A quoted passage split back into what the quote kept of it: the beginning, and the end when the middle was left out. */
export function splitQuotedPassage(body: string): { head: string; tail: string | null } {
  const at = body.indexOf(` ${QUOTE_ELLIPSIS} `);
  if (at === -1) return { head: body, tail: null };
  return { head: body.slice(0, at), tail: body.slice(at + QUOTE_ELLIPSIS.length + 2) };
}

/** `L12:5`. */
export function formatQuotePosition(position: QuotePosition): string {
  return `L${position.line}:${position.column}`;
}

/** `L12:5 ~ L14:18`, or one position when the selection starts and ends there. */
export function formatQuoteRange(from: QuotePosition, to: QuotePosition): string {
  const start = formatQuotePosition(from);
  const end = formatQuotePosition(to);
  return start === end ? start : `${start} ~ ${end}`;
}

/** Where `offset` (a UTF-16 offset into `content`) is: line and column, both 1-based. */
export function lineColumnAt(content: string, offset: number): QuotePosition {
  const end = Math.max(0, Math.min(offset, content.length));
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < end; index += 1) {
    if (content.charCodeAt(index) === 10) {
      line += 1;
      lineStart = index + 1;
    }
  }
  return { line, column: end - lineStart + 1 };
}

/**
 * `text` as a blockquote, one `>` per line, after an optional header line.
 * Returns "" for a selection with nothing in it.
 */
export function buildQuoteReference(text: string, header?: string): string {
  const lines = quotePassage(text).replace(/\r\n?/g, "\n").trim().split("\n");
  if (lines.length === 1 && !lines[0]) return "";
  const quoted = lines.map((line) => (line.trim() ? `> ${line.trimEnd()}` : ">"));
  return header ? [`> ${header}`, ">", ...quoted].join("\n") : quoted.join("\n");
}

/** A file quote's header: the file, and where in it the passage is when that is known. */
export function fileQuoteHeader(label: string, relativePath: string, from?: QuotePosition | null, to?: QuotePosition | null): string {
  const range = from && to ? ` ${formatQuoteRange(from, to)}` : "";
  return `${label} ${inlineCode(relativePath)}${range}`;
}

const POSITION = "L(\\d+):(\\d+)";
const RANGE_AT_END = new RegExp(`\\s+(${POSITION})(?:\\s*~\\s*${POSITION})?$`);

/**
 * A sent quote's text (as rendered: the header line, if any, then the quoted
 * lines) split into the file its header names, where in it, and the passage.
 */
export function splitQuoteHeader(text: string): { filePath: string | null; from: QuotePosition | null; to: QuotePosition | null; body: string } {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  const newline = normalized.indexOf("\n");
  const first = newline === -1 ? normalized : normalized.slice(0, newline);
  const body = newline === -1 ? "" : normalized.slice(newline + 1).trim();
  const none = { filePath: null, from: null, to: null, body: normalized };
  for (const label of QUOTE_FILE_LABELS) {
    if (!first.startsWith(`${label} `)) continue;
    let named = first.slice(label.length + 1).trim();
    const positions = RANGE_AT_END.exec(named);
    let from: QuotePosition | null = null;
    let to: QuotePosition | null = null;
    if (positions) {
      named = named.slice(0, positions.index).trim();
      from = { line: Number(positions[2]), column: Number(positions[3]) };
      to = positions[4] ? { line: Number(positions[4]), column: Number(positions[5]) } : from;
    }
    // The path was an inline code span: a reader's text has no backticks around it, a quote typed by hand may.
    const filePath = named.replace(/^`|`$/g, "").trim();
    if (filePath) return { filePath, from, to, body };
    return none;
  }
  return none;
}

/**
 * What to insert so `block` stands as a paragraph of its own between `before`
 * and `after` (the composer's text around the caret), with the caret left in
 * a fresh paragraph below it for the user's comment.
 */
export function blockInsertion(before: string, after: string, block: string): string {
  if (!block) return "";
  const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const tail = after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  return lead + block + tail;
}
