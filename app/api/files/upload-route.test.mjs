import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-upload-route-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRoots = globalThis.__piAllowedRootsCache;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piAllowedRootsCache = previousRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { POST } = await jiti.import("./[...path]/route.ts");
const { encodeFilePathForApi } = await jiti.import("../../../lib/file-paths.ts");
const { NextRequest } = await jiti.import("next/server");

function fixture() {
  const directory = fs.mkdtempSync(path.join(base, "files-"));
  globalThis.__piAllowedRootsCache = { roots: new Set([directory]), expiresAt: Date.now() + 60_000 };
  const destination = path.join(directory, "important.txt");
  fs.writeFileSync(destination, "original contents");
  return { directory, destination };
}

async function upload(directory, strategy = "overwrite", names = ["important.txt"], contents = "replacement") {
  const encoded = encodeFilePathForApi(directory);
  const form = new FormData();
  for (const name of names) form.append("files", name instanceof File ? name : new File([contents], name));
  return POST(new NextRequest(`http://localhost/api/files/${encoded}?type=upload&conflict=${strategy}`, {
    method: "POST", headers: { host: "localhost" }, body: form,
  }), { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) });
}

test("accepts a 50 MiB ZIP and other binary file types without changing their bytes", async (t) => {
  const previous = process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
  delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
    else process.env.PI_WEB_UPLOAD_MAX_FILE_MB = previous;
  });
  const { directory } = fixture();
  const archiveBytes = Buffer.alloc(50 * 1024 * 1024, 0xa5);
  const binaryBytes = Buffer.from([0, 0xff, 0x80, 0x50, 0x4b, 0, 0x0d, 0x0a]);
  const response = await upload(directory, "skip", [
    new File([archiveBytes], "archive.zip", { type: "application/zip" }),
    new File([binaryBytes], "archive.7z", { type: "application/x-7z-compressed" }),
    new File([binaryBytes], "archive.tar.gz"),
    new File([binaryBytes], "data.bin", { type: "application/octet-stream" }),
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).uploaded, ["archive.zip", "archive.7z", "archive.tar.gz", "data.bin"]);
  assert.deepEqual(fs.readFileSync(path.join(directory, "archive.zip")), archiveBytes);
  for (const name of ["archive.7z", "archive.tar.gz", "data.bin"]) {
    assert.deepEqual(fs.readFileSync(path.join(directory, name)), binaryBytes);
  }
});

test("rejects a file one byte above a configured 50 MiB limit before writing files", async (t) => {
  const previous = process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
  process.env.PI_WEB_UPLOAD_MAX_FILE_MB = "50";
  t.after(() => {
    if (previous === undefined) delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
    else process.env.PI_WEB_UPLOAD_MAX_FILE_MB = previous;
  });
  const { directory } = fixture();
  const response = await upload(directory, "skip", [
    new File(["small"], "small.txt"),
    new File([Buffer.alloc(50 * 1024 * 1024 + 1)], "too-large.zip"),
  ]);
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Each upload must be 50MB or smaller" });
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("enforces a configured limit and reports it in the error", async (t) => {
  const previous = process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
  process.env.PI_WEB_UPLOAD_MAX_FILE_MB = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
    else process.env.PI_WEB_UPLOAD_MAX_FILE_MB = previous;
  });
  const { directory } = fixture();
  const accepted = await upload(directory, "skip", [new File([Buffer.alloc(1024 * 1024)], "at-limit.zip")]);
  assert.equal(accepted.status, 200);
  assert.equal(fs.statSync(path.join(directory, "at-limit.zip")).size, 1024 * 1024);
  const rejected = await upload(directory, "skip", [new File([Buffer.alloc(1024 * 1024 + 1)], "above-limit.zip")]);
  assert.equal(rejected.status, 413);
  assert.deepEqual(await rejected.json(), { error: "Each upload must be 1MB or smaller" });
  assert.equal(fs.existsSync(path.join(directory, "above-limit.zip")), false);
});

test("enforces this instance's saved limit from Settings", async (t) => {
  const previous = process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
  delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
  const { writeUploadMaxFileMb } = await jiti.import("../../../lib/upload-preference.ts");
  const preferencePath = path.join(process.env.PI_CODING_AGENT_DIR, "pi-web-uploads.json");
  writeUploadMaxFileMb(2, preferencePath);
  t.after(() => {
    fs.rmSync(preferencePath, { force: true });
    if (previous === undefined) delete process.env.PI_WEB_UPLOAD_MAX_FILE_MB;
    else process.env.PI_WEB_UPLOAD_MAX_FILE_MB = previous;
  });
  const { directory } = fixture();
  // The saved limit wins over the environment (unset here) and the 100 MiB default.
  process.env.PI_WEB_UPLOAD_MAX_FILE_MB = "100";
  const rejected = await upload(directory, "skip", [new File([Buffer.alloc(2 * 1024 * 1024 + 1)], "above.zip")]);
  assert.equal(rejected.status, 413);
  assert.deepEqual(await rejected.json(), { error: "Each upload must be 2MB or smaller" });
  const accepted = await upload(directory, "skip", [new File([Buffer.alloc(2 * 1024 * 1024)], "at-limit.zip")]);
  assert.equal(accepted.status, 200);
});

for (const partial of [false, true]) {
  test(`failed overwrite preserves original and cleans staging (partial write: ${partial})`, async (t) => {
    const { directory, destination } = fixture();
    const write = fs.promises.writeFile;
    let injected = false;
    t.mock.method(fs.promises, "writeFile", async (target, ...args) => {
      if (String(target).startsWith(directory + path.sep)) {
        injected = true;
        if (partial) await write(target, "partial replacement", args[1]);
        throw Object.assign(new Error("simulated ENOSPC"), { code: "ENOSPC" });
      }
      return write(target, ...args);
    });
    const response = await upload(directory);
    assert.equal(injected, true);
    assert.equal(response.status, 207);
    assert.deepEqual(await response.json(), {
      uploaded: [], skipped: [], errors: [{ name: "important.txt", error: "simulated ENOSPC" }],
    });
    assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
    assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
  });
}

test("failed replacement rename preserves original and cleans staging", async (t) => {
  const { directory, destination } = fixture();
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === destination) {
      assert.equal(fs.readFileSync(from, "utf8"), "replacement");
      assert.equal(fs.readFileSync(to, "utf8"), "original contents");
      throw Object.assign(new Error("simulated EACCES"), { code: "EACCES" });
    }
    return rename(from, to);
  });
  const response = await upload(directory);
  assert.equal(response.status, 207);
  assert.equal((await response.json()).errors[0].error, "simulated EACCES");
  assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("successful overwrite and fresh upload leave only complete destination files", async () => {
  const { directory, destination } = fixture();
  const response = await upload(directory, "overwrite", ["important.txt", "new.txt"]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: ["important.txt", "new.txt"], skipped: [], errors: [] });
  assert.equal(fs.readFileSync(destination, "utf8"), "replacement");
  assert.equal(fs.readFileSync(path.join(directory, "new.txt"), "utf8"), "replacement");
  assert.deepEqual(fs.readdirSync(directory).sort(), ["important.txt", "new.txt"]);
});

test("refuses a destination changed to a link while the replacement is staged", async (t) => {
  const { directory, destination } = fixture();
  const outside = fs.mkdtempSync(path.join(base, "changed-outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "private contents");
  const write = fs.promises.writeFile;
  t.mock.method(fs.promises, "writeFile", async (target, ...args) => {
    const result = await write(target, ...args);
    if (String(target).startsWith(directory + path.sep)) {
      fs.unlinkSync(destination);
      fs.symlinkSync(outside, destination, process.platform === "win32" ? "junction" : "dir");
    }
    return result;
  });
  const response = await upload(directory);
  assert.equal(response.status, 207);
  assert.equal((await response.json()).errors[0].error, "Cannot replace a directory or symbolic link");
  assert.equal(fs.lstatSync(destination).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "private contents");
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("one file may fill the 100MB limit, and one byte more is refused", async () => {
  const { directory } = fixture();
  const limit = 100 * 1024 * 1024;

  const atLimit = await upload(directory, "error", ["full.bin"], Buffer.alloc(limit));
  assert.equal(atLimit.status, 200);
  assert.deepEqual(await atLimit.json(), { uploaded: ["full.bin"], skipped: [], errors: [] });
  assert.equal(fs.statSync(path.join(directory, "full.bin")).size, limit);

  const over = await upload(directory, "error", ["over.bin"], Buffer.alloc(limit + 1));
  assert.equal(over.status, 413);
  assert.deepEqual(await over.json(), { error: "Uploads must total 100MB or less" });
  assert.deepEqual(fs.readdirSync(directory).sort(), ["full.bin", "important.txt"]);
});

test("files that pass the limit only together are refused before any is written", async () => {
  const { directory } = fixture();
  const half = Buffer.alloc(50 * 1024 * 1024 + 1);
  const response = await upload(directory, "error", ["first.bin", "second.bin"], half);
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Uploads must total 100MB or less" });
  assert.deepEqual(fs.readdirSync(directory), ["important.txt"]);
});

test("error and skip conflict strategies preserve the existing file", async () => {
  const { directory, destination } = fixture();
  assert.equal((await upload(directory, "error")).status, 409);
  const response = await upload(directory, "skip");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: [], skipped: ["important.txt"], errors: [] });
  assert.equal(fs.readFileSync(destination, "utf8"), "original contents");
});

test("overwrite refuses directories and directory links without touching their targets", async () => {
  const { directory } = fixture();
  const outside = fs.mkdtempSync(path.join(base, "outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "private contents");
  fs.mkdirSync(path.join(directory, "folder"));
  fs.symlinkSync(outside, path.join(directory, "linked"), process.platform === "win32" ? "junction" : "dir");
  const response = await upload(directory, "overwrite", ["folder", "linked"]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual(body.uploaded, []);
  assert.deepEqual(body.errors.map((entry) => entry.name), ["folder", "linked"]);
  assert.equal(fs.lstatSync(path.join(directory, "linked")).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "private contents");
});
