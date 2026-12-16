import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const require = createRequire(import.meta.url);
const OTPAuth = require("otpauth");
const { runTwoFactorCommand, TWO_FACTOR_FILE } = require("../bin/pi-web-2fa.js");
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const {
  consumeTwoFactorStep,
  getTwoFactorPath,
  matchTwoFactorCode,
  readTwoFactorState,
} = await jiti.import("./two-factor.ts");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-2fa-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function freshSecret() {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

function codeFor(secret, timestamp = Date.now()) {
  return new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp });
}

const STEP_MS = 30_000;

test("the file is named for the server and the CLI alike", () => {
  assert.equal(path.basename(getTwoFactorPath("/agent")), TWO_FACTOR_FILE);
});

test("the factor is off with no file, on with one, and follows the file without a restart", (t) => {
  const file = path.join(tempDir(t), TWO_FACTOR_FILE);
  assert.deepEqual(readTwoFactorState(file), { enabled: false });

  const secret = freshSecret();
  fs.writeFileSync(file, JSON.stringify({ version: 1, secret }));
  assert.deepEqual(readTwoFactorState(file), { enabled: true, secret });

  const other = freshSecret();
  fs.writeFileSync(file, JSON.stringify({ version: 1, secret: other }));
  assert.deepEqual(readTwoFactorState(file), { enabled: true, secret: other });

  fs.rmSync(file);
  assert.deepEqual(readTwoFactorState(file), { enabled: false });
});

test("a file that is there but unusable keeps the factor on with no secret", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, TWO_FACTOR_FILE);
  const quiet = t.mock.method(console, "error", () => {});

  for (const contents of ["not json", "{}", JSON.stringify({ secret: "short" }), JSON.stringify({ secret: "a".repeat(32) }), JSON.stringify({ secret: 7 })]) {
    fs.writeFileSync(file, contents);
    assert.deepEqual(readTwoFactorState(file), { enabled: true, secret: null }, contents);
  }

  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.deepEqual(readTwoFactorState(file), { enabled: true, secret: null }, "a directory in its place");
  assert.ok(quiet.mock.callCount() > 0);
});

test("accepts the current code, the spaced form an app shows and one step of clock drift", () => {
  const secret = freshSecret();
  const now = Date.now();
  assert.notEqual(matchTwoFactorCode(secret, codeFor(secret, now), now), null);
  const code = codeFor(secret, now);
  assert.notEqual(matchTwoFactorCode(secret, `${code.slice(0, 3)} ${code.slice(3)}`, now), null);
  assert.notEqual(matchTwoFactorCode(secret, codeFor(secret, now - STEP_MS), now), null);
  assert.notEqual(matchTwoFactorCode(secret, codeFor(secret, now + STEP_MS), now), null);
});

test("refuses a code from outside the window, another secret, or the wrong shape", () => {
  const secret = freshSecret();
  const now = Date.now();
  assert.equal(matchTwoFactorCode(secret, codeFor(secret, now - 3 * STEP_MS), now), null);
  assert.equal(matchTwoFactorCode(secret, codeFor(secret, now + 3 * STEP_MS), now), null);
  assert.equal(matchTwoFactorCode(secret, codeFor(freshSecret(), now), now), null);
  for (const code of ["", "12345", "1234567", "abcdef", undefined, null, 123456, { toString: () => "123456" }]) {
    assert.equal(matchTwoFactorCode(secret, code, now), null, String(code));
  }
});

test("a code logs in once: its step and every earlier one are used up", () => {
  const secret = freshSecret();
  const now = Date.now();
  const step = matchTwoFactorCode(secret, codeFor(secret, now), now);
  assert.notEqual(step, null);

  // Matching alone spends nothing: a wrong password must not burn the owner's code.
  assert.equal(matchTwoFactorCode(secret, codeFor(secret, now), now), step);

  consumeTwoFactorStep(secret, step);
  assert.equal(matchTwoFactorCode(secret, codeFor(secret, now), now), null);
  assert.equal(matchTwoFactorCode(secret, codeFor(secret, now - STEP_MS), now), null);
  assert.equal(matchTwoFactorCode(secret, codeFor(secret, now + STEP_MS), now), step + 1);
});

test("a used code stays used only for the secret it was spent on", () => {
  const spent = freshSecret();
  const other = freshSecret();
  const now = Date.now();
  consumeTwoFactorStep(spent, matchTwoFactorCode(spent, codeFor(spent, now), now));
  assert.notEqual(matchTwoFactorCode(other, codeFor(other, now), now), null);
});

test("setup writes a secret the server reads, after the code from the QR is confirmed", async (t) => {
  const agentDir = tempDir(t);
  const out = [];
  let uri = "";
  const code = await runTwoFactorCommand({ action: "setup" }, {
    agentDir,
    renderQr: async (text) => { uri = text; return "[qr]"; },
    prompt: async () => OTPAuth.URI.parse(uri).generate(),
    log: (line) => out.push(line),
    error: (line) => out.push(line),
  });
  assert.equal(code, 0, out.join("\n"));

  const file = path.join(agentDir, TWO_FACTOR_FILE);
  const state = readTwoFactorState(file);
  assert.equal(state.enabled, true);
  assert.equal(state.secret, OTPAuth.URI.parse(uri).secret.base32);
  assert.notEqual(matchTwoFactorCode(state.secret, OTPAuth.URI.parse(uri).generate()), null);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0, "private to the owner");
  assert.deepEqual(fs.readdirSync(agentDir), [TWO_FACTOR_FILE], "no temp file left behind");
  assert.ok(out.some((line) => line.includes("[qr]")));
  assert.ok(out.some((line) => /[A-Z2-7]{4} [A-Z2-7]{4}/.test(line)), "the key is printed for entering by hand");
});

test("setup writes nothing when the code is never right or there is no terminal", async (t) => {
  const agentDir = tempDir(t);
  const quiet = { log: () => {}, error: () => {}, renderQr: async () => "" };
  let asked = 0;
  assert.equal(await runTwoFactorCommand({ action: "setup" }, {
    ...quiet, agentDir, prompt: async () => { asked += 1; return "000000"; },
  }), 1);
  assert.equal(asked, 3, "three tries, then it stops");
  assert.equal(await runTwoFactorCommand({ action: "setup" }, { ...quiet, agentDir, prompt: async () => null }), 1);
  assert.deepEqual(fs.readdirSync(agentDir), []);
});

test("setup does not replace an existing secret without --force", async (t) => {
  const agentDir = tempDir(t);
  const file = path.join(agentDir, TWO_FACTOR_FILE);
  const secret = freshSecret();
  fs.writeFileSync(file, JSON.stringify({ version: 1, secret }));
  const quiet = { agentDir, log: () => {}, error: () => {}, renderQr: async () => "" };

  assert.equal(await runTwoFactorCommand({ action: "setup" }, { ...quiet, prompt: async () => assert.fail("must not ask") }), 1);
  assert.deepEqual(readTwoFactorState(file), { enabled: true, secret });

  let uri = "";
  assert.equal(await runTwoFactorCommand({ action: "setup", force: true }, {
    ...quiet,
    renderQr: async (text) => { uri = text; return ""; },
    prompt: async () => OTPAuth.URI.parse(uri).generate(),
  }), 0);
  assert.notEqual(readTwoFactorState(file).secret, secret);
});

test("disable removes the file and status reports each state", async (t) => {
  const agentDir = tempDir(t);
  const file = path.join(agentDir, TWO_FACTOR_FILE);
  const lines = [];
  const deps = { agentDir, log: (line) => lines.push(line), error: (line) => lines.push(line) };

  assert.equal(await runTwoFactorCommand({ action: "status" }, deps), 0);
  assert.match(lines.pop(), /is off/);

  fs.writeFileSync(file, JSON.stringify({ version: 1, secret: freshSecret() }));
  assert.equal(await runTwoFactorCommand({ action: "status" }, deps), 0);
  assert.match(lines.pop(), /is on \(/);

  fs.writeFileSync(file, "garbage");
  assert.equal(await runTwoFactorCommand({ action: "status" }, deps), 0);
  assert.match(lines.pop(), /unreadable or malformed/);

  assert.equal(await runTwoFactorCommand({ action: "disable" }, deps), 0);
  assert.equal(fs.existsSync(file), false);
  assert.equal(await runTwoFactorCommand({ action: "disable" }, deps), 0);
  assert.ok(lines.some((line) => /already off/.test(line)));
});
