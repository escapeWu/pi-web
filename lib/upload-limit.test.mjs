import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// The preference module resolves its siblings without extensions, as Next
// does, so the test loads both through the same resolver.
const jiti = createJiti(import.meta.url);

async function loadSubject() {
  return {
    ...(await jiti.import("./upload-limit.ts")),
    ...(await jiti.import("./upload-preference.ts")),
  };
}

test("parses a whole number of MiB within 1-100 and nothing else", async () => {
  const { parseUploadMaxFileMb } = await loadSubject();

  for (const value of [1, 25, 50, 100, "1", "75", " 25 "]) {
    assert.equal(parseUploadMaxFileMb(value), Number(value), String(value));
  }
  for (const value of [undefined, null, "", " ", 0, -1, 101, 1.5, "1.5", "50MB", "Infinity", 2 ** 53, "0x10", true, {}]) {
    assert.equal(parseUploadMaxFileMb(value), null, String(value));
  }
});

test("reads and clears this instance's saved upload limit", async (t) => {
  const { readUploadMaxFileMb, writeUploadMaxFileMb } = await loadSubject();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-upload-limit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "nested", "pi-web-uploads.json");

  assert.equal(readUploadMaxFileMb(file), null, "no file means no choice of this instance's own");

  writeUploadMaxFileMb(25, file);
  assert.equal(readUploadMaxFileMb(file), 25);

  writeUploadMaxFileMb(100, file);
  assert.equal(readUploadMaxFileMb(file), 100);

  writeUploadMaxFileMb(null, file);
  assert.equal(fs.existsSync(file), false);
  assert.equal(readUploadMaxFileMb(file), null);

  // A damaged or out-of-range file is no limit of its own, never a refusal.
  fs.writeFileSync(file, "{ not json");
  assert.equal(readUploadMaxFileMb(file), null);
  fs.writeFileSync(file, JSON.stringify({ maxFileMb: 0 }));
  assert.equal(readUploadMaxFileMb(file), null);
  fs.writeFileSync(file, JSON.stringify({ maxFileMb: "25" }));
  assert.equal(readUploadMaxFileMb(file), 25);
});
