import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { monacoAssetRoot, resolveMonacoAsset } = await import("./monaco-assets.ts");

test("finds the installed Monaco AMD build and serves its loader and editor", () => {
  const root = monacoAssetRoot();
  assert.ok(root, "monaco-editor/min/vs is installed");
  assert.equal(resolveMonacoAsset(root, ["loader.js"])?.contentType, "text/javascript; charset=utf-8");
  assert.ok(resolveMonacoAsset(root, ["editor", "editor.main.js"]));
  assert.equal(resolveMonacoAsset(root, ["editor", "editor.main.css"])?.contentType, "text/css; charset=utf-8");
});

test("refuses any path that could leave the build, and files that are not scripts or styles", () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-monaco-assets-")));
  try {
    const root = path.join(base, "vs");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, "loader.js"), "");
    fs.writeFileSync(path.join(root, "page.html"), "<script>");
    fs.writeFileSync(path.join(base, "outside.js"), "");
    fs.symlinkSync(path.join(base, "outside.js"), path.join(root, "link.js"));

    assert.ok(resolveMonacoAsset(root, ["loader.js"]));
    for (const segments of [[], [".."], ["..", "outside.js"], [".", "loader.js"], ["a/../../outside.js"], ["..\\outside.js"], ["", "loader.js"], ["loader.js\0"]]) {
      assert.equal(resolveMonacoAsset(root, segments), null, JSON.stringify(segments));
    }
    assert.equal(resolveMonacoAsset(root, ["page.html"]), null);
    assert.equal(resolveMonacoAsset(root, ["link.js"]), null);
    assert.equal(resolveMonacoAsset(root, ["missing.js"]), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
