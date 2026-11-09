import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createEntry, deleteEntry, renameEntry, validateEntryName } = await jiti.import("./file-ops.ts");

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-file-ops-")));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("names that could leave the directory or are empty are refused", () => {
  for (const name of ["", " ", ".", "..", "a/b", "a\\b", "a\0b", " lead", "trail ", "x".repeat(256), 5]) {
    assert.notEqual(validateEntryName(name), null, JSON.stringify(name));
  }
  for (const name of [".env", "a b.txt", "中文.md"]) assert.equal(validateEntryName(name), null, name);
});

test("create makes an empty file or a folder and never overwrites", () => {
  assert.equal(createEntry(dir, "a.txt", "file").ok, true);
  assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "");
  assert.equal(createEntry(dir, "sub", "directory").ok, true);
  assert.ok(fs.statSync(path.join(dir, "sub")).isDirectory());
  fs.writeFileSync(path.join(dir, "keep.txt"), "data");
  const again = createEntry(dir, "keep.txt", "file");
  assert.deepEqual([again.ok, again.status], [false, 409]);
  assert.equal(fs.readFileSync(path.join(dir, "keep.txt"), "utf8"), "data");
  assert.equal(createEntry(dir, "../x", "file").status, 400);
});

test("rename refuses an existing name and a missing source", () => {
  fs.writeFileSync(path.join(dir, "r1.txt"), "1");
  fs.writeFileSync(path.join(dir, "r2.txt"), "2");
  assert.equal(renameEntry(dir, "r1.txt", "r2.txt").status, 409);
  assert.equal(fs.readFileSync(path.join(dir, "r2.txt"), "utf8"), "2");
  assert.equal(renameEntry(dir, "nope", "x").status, 404);
  assert.equal(renameEntry(dir, "r1.txt", "r3.txt").ok, true);
  assert.ok(fs.existsSync(path.join(dir, "r3.txt")));
  assert.equal(renameEntry(dir, "r3.txt", "R3.txt").ok, true);
});

test("delete removes a folder tree, and a link without following it", () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-file-ops-out-"));
  fs.writeFileSync(path.join(outside, "precious"), "x");
  fs.mkdirSync(path.join(dir, "tree/inner"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tree/inner/f"), "x");
  fs.symlinkSync(outside, path.join(dir, "tree/link"));
  assert.equal(deleteEntry(dir, "tree").ok, true);
  assert.equal(fs.existsSync(path.join(dir, "tree")), false);
  assert.equal(fs.existsSync(path.join(outside, "precious")), true);
  assert.equal(deleteEntry(dir, "tree").status, 404);
  fs.rmSync(outside, { recursive: true, force: true });
});
