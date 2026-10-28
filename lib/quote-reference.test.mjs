import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const {
  buildQuoteReference, blockInsertion, inlineCode, splitQuoteHeader, QUOTE_FILE_LABELS,
  quotePassage, splitQuotedPassage, formatQuoteRange, lineColumnAt, fileQuoteHeader, QUOTE_EDGE_CHARS,
} = await createJiti(import.meta.url).import("./quote-reference.ts");

test("a chat selection is a bare blockquote", () => {
  assert.equal(buildQuoteReference(" first line\nsecond line \n"), "> first line\n> second line");
});

test("a file selection names the file, and where in it, in a header line", () => {
  assert.equal(
    buildQuoteReference("alpha\n\nbeta", fileQuoteHeader("Quoted from", "docs/plan.md", { line: 4, column: 2 }, { line: 6, column: 9 })),
    "> Quoted from `docs/plan.md` L4:2 ~ L6:9\n>\n> alpha\n>\n> beta",
  );
  assert.equal(
    buildQuoteReference("alpha", fileQuoteHeader("Quoted from", "docs/plan.md")),
    "> Quoted from `docs/plan.md`\n>\n> alpha",
  );
});

test("a long passage is quoted by its beginning and its end", () => {
  const passage = `${"a".repeat(QUOTE_EDGE_CHARS)}${"m".repeat(500)}${"z".repeat(QUOTE_EDGE_CHARS)}`;
  const quoted = quotePassage(passage, 5);
  assert.equal(quoted, "aaaaa .... zzzzz");
  assert.deepEqual(splitQuotedPassage(quoted), { head: "aaaaa", tail: "zzzzz" });
});

test("a short passage is kept whole, with its line breaks", () => {
  assert.equal(quotePassage("alpha\nbeta"), "alpha\nbeta");
  assert.equal(quotePassage("x".repeat(2 * QUOTE_EDGE_CHARS)), "x".repeat(2 * QUOTE_EDGE_CHARS));
  assert.deepEqual(splitQuotedPassage("alpha\nbeta"), { head: "alpha\nbeta", tail: null });
});

test("truncation counts characters, not UTF-16 units, and collapses whitespace runs", () => {
  const passage = `${"a".repeat(4)}      ${"b".repeat(40)}`;
  assert.equal(quotePassage(passage, 3), "aaa .... bbb", "the run of spaces is one space in the middle");
  assert.equal(quotePassage("😀😀😀😀😀😀", 2), "😀😀 .... 😀😀", "an emoji is one character");
});

test("a position reads as L{line}:{column}, a span as two of them", () => {
  assert.equal(formatQuoteRange({ line: 3, column: 1 }, { line: 3, column: 1 }), "L3:1");
  assert.equal(formatQuoteRange({ line: 3, column: 1 }, { line: 5, column: 12 }), "L3:1 ~ L5:12");
});

test("an offset becomes a line and a 1-based column", () => {
  const content = "one\ntwo\n\nthree";
  assert.deepEqual(lineColumnAt(content, 0), { line: 1, column: 1 });
  assert.deepEqual(lineColumnAt(content, 2), { line: 1, column: 3 });
  assert.deepEqual(lineColumnAt(content, 4), { line: 2, column: 1 });
  assert.deepEqual(lineColumnAt(content, content.length), { line: 4, column: 6 });
  assert.deepEqual(lineColumnAt(content, 9_999), { line: 4, column: 6 }, "past the end is the end");
});

test("a sent quote splits into the file its header names, its lines, and the passage", () => {
  assert.deepEqual(
    splitQuoteHeader("Quoted from docs/my plan.md L2:3 ~ L4:1\n\nalpha\n\nbeta"),
    { filePath: "docs/my plan.md", from: { line: 2, column: 3 }, to: { line: 4, column: 1 }, body: "alpha\n\nbeta" },
  );
  assert.deepEqual(splitQuoteHeader("引用自 notes.md L7:1\n\n部署窗口"), {
    filePath: "notes.md", from: { line: 7, column: 1 }, to: { line: 7, column: 1 }, body: "部署窗口",
  });
  assert.deepEqual(splitQuoteHeader("Quoted from notes.md"), { filePath: "notes.md", from: null, to: null, body: "" });
  assert.deepEqual(splitQuoteHeader("Quoted from `notes.md` L1:1"), { filePath: "notes.md", from: { line: 1, column: 1 }, to: { line: 1, column: 1 }, body: "" });
});

test("a chat quote has no header, even when its first words are a label", () => {
  assert.deepEqual(splitQuoteHeader("just a passage\nof two lines"), { filePath: null, from: null, to: null, body: "just a passage\nof two lines" });
  assert.deepEqual(splitQuoteHeader("Quoted from"), { filePath: null, from: null, to: null, body: "Quoted from" });
});

test("every language's header label is one a sent quote is recognised by", () => {
  for (const file of ["en", "zh-CN", "zh-TW"]) {
    const source = readFileSync(new URL(`./i18n/messages/${file}.ts`, import.meta.url), "utf8");
    const label = /"chat\.quoteFromFile": "([^"]+)"/.exec(source)?.[1];
    assert.ok(QUOTE_FILE_LABELS.includes(label), `${file}: ${label}`);
  }
});

test("blank lines stay blank quote lines and CRLF is normalised", () => {
  assert.equal(buildQuoteReference("alpha\r\n\r\nbeta"), "> alpha\n>\n> beta");
});

test("an empty selection builds nothing, header or not", () => {
  assert.equal(buildQuoteReference("   \n\t"), "");
  assert.equal(buildQuoteReference("", "Quoted from `a.md`"), "");
});

test("the code span outgrows backticks in a path", () => {
  assert.equal(inlineCode("docs/plan.md"), "`docs/plan.md`");
  assert.equal(inlineCode("a`b"), "``a`b``");
});

test("a block lands in a paragraph of its own, with room below it for the comment", () => {
  // `blockInsertion` is only the text to insert between what the composer holds around the caret.
  const insert = (before, after, block) => before + blockInsertion(before, after, block) + after;
  assert.equal(insert("", "", "> q"), "> q\n\n", "an empty composer needs no blank line above");
  assert.equal(insert("typed", "", "> q"), "typed\n\n> q\n\n");
  assert.equal(insert("typed\n", "", "> q"), "typed\n\n> q\n\n");
  assert.equal(insert("typed\n\n", "after", "> q"), "typed\n\n> q\n\nafter", "an existing paragraph below is kept apart");
  assert.equal(blockInsertion("typed", "", ""), "", "nothing to insert");
});
