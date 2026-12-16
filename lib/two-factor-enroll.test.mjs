import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const require = createRequire(import.meta.url);
const OTPAuth = require("otpauth");
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const { matchTwoFactorCode, readTwoFactorState } = await jiti.import("./two-factor.ts");
const {
  ENROLLMENT_TTL_MS,
  beginTwoFactorEnrollment,
  confirmTwoFactorEnrollment,
  removeTwoFactorSecret,
} = await jiti.import("./two-factor-enroll.ts");

function tempFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-enroll-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "nested", "pi-web-2fa.json");
}

function codeFor(secret, timestamp = Date.now()) {
  return new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp });
}

test("begin makes a secret, the address and a QR code that hold the same secret", () => {
  const enrollment = beginTwoFactorEnrollment("pi@example.test");
  assert.match(enrollment.secret, /^[A-Z2-7]{32}$/);

  const parsed = OTPAuth.URI.parse(enrollment.uri);
  assert.equal(parsed.secret.base32, enrollment.secret);
  assert.equal(parsed.issuer, "Pi Web");
  assert.equal(parsed.label, "pi@example.test");
  assert.equal(parsed.digits, 6);
  assert.equal(parsed.period, 30);

  assert.match(enrollment.qr, /^data:image\/svg\+xml;base64,/);
  const svg = Buffer.from(enrollment.qr.split(",")[1], "base64").toString("utf8");
  assert.match(svg, /^<svg [^>]*xmlns=/);
  assert.match(svg, /<rect fill="white"/, "its own white ground");
  assert.equal(enrollment.expiresInMs, ENROLLMENT_TTL_MS);
  assert.notEqual(beginTwoFactorEnrollment().secret, enrollment.secret, "a new secret each time");
});

test("nothing is written until a code from the shown secret is entered", (t) => {
  const file = tempFile(t);
  const { secret } = beginTwoFactorEnrollment();

  assert.equal(fs.existsSync(file), false, "showing a secret writes nothing");
  assert.equal(confirmTwoFactorEnrollment("000000", file), "mismatch");
  assert.equal(confirmTwoFactorEnrollment("12345", file), "mismatch");
  assert.equal(confirmTwoFactorEnrollment(undefined, file), "mismatch");
  assert.equal(fs.existsSync(file), false);

  assert.equal(confirmTwoFactorEnrollment(codeFor(secret), file), "confirmed");
  assert.deepEqual(readTwoFactorState(file), { enabled: true, secret });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0, "private to the owner");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["pi-web-2fa.json"], "no temp file left behind");
});

test("a wrong code leaves the setup waiting; a confirmed one is not confirmable again", (t) => {
  const file = tempFile(t);
  const { secret } = beginTwoFactorEnrollment();
  assert.equal(confirmTwoFactorEnrollment("000000", file), "mismatch");
  assert.equal(confirmTwoFactorEnrollment(codeFor(secret), file), "confirmed");
  assert.equal(confirmTwoFactorEnrollment(codeFor(secret), file), "none");
});

test("the code that confirmed is used up, so the login right after cannot reuse it", (t) => {
  const file = tempFile(t);
  const { secret } = beginTwoFactorEnrollment();
  const code = codeFor(secret);
  assert.equal(confirmTwoFactorEnrollment(code, file), "confirmed");
  assert.equal(matchTwoFactorCode(secret, code), null);
});

test("without a begin, or after it expired, there is nothing to confirm", (t) => {
  const file = tempFile(t);
  const { secret } = beginTwoFactorEnrollment("pi", 1_000_000);
  const code = codeFor(secret, 1_000_000 + ENROLLMENT_TTL_MS);
  assert.equal(confirmTwoFactorEnrollment(code, file, 1_000_000 + ENROLLMENT_TTL_MS), "none");
  assert.equal(fs.existsSync(file), false);
  assert.equal(confirmTwoFactorEnrollment(code, file, 1_000_000 + 1), "none", "an expired setup is gone for good");
});

test("a second begin replaces the first: a code from the old secret no longer confirms", (t) => {
  const file = tempFile(t);
  const first = beginTwoFactorEnrollment();
  const second = beginTwoFactorEnrollment();
  assert.equal(confirmTwoFactorEnrollment(codeFor(first.secret), file), "mismatch");
  assert.equal(fs.existsSync(file), false);
  assert.equal(confirmTwoFactorEnrollment(codeFor(second.secret), file), "confirmed");
  assert.equal(readTwoFactorState(file).secret, second.secret);
});

test("confirming a new secret replaces the old one, which then stops working", (t) => {
  const file = tempFile(t);
  const first = beginTwoFactorEnrollment();
  confirmTwoFactorEnrollment(codeFor(first.secret), file);
  const second = beginTwoFactorEnrollment();
  const oldCode = codeFor(first.secret, Date.now() + 30_000);
  assert.equal(confirmTwoFactorEnrollment(codeFor(second.secret), file), "confirmed");
  assert.equal(readTwoFactorState(file).secret, second.secret);
  assert.equal(matchTwoFactorCode(readTwoFactorState(file).secret, oldCode, Date.now() + 30_000), null);
});

test("remove turns the factor off and drops a setup that was waiting", (t) => {
  const file = tempFile(t);
  const { secret } = beginTwoFactorEnrollment();
  confirmTwoFactorEnrollment(codeFor(secret), file);
  assert.equal(readTwoFactorState(file).enabled, true);

  const waiting = beginTwoFactorEnrollment();
  removeTwoFactorSecret(file);
  assert.deepEqual(readTwoFactorState(file), { enabled: false });
  assert.equal(confirmTwoFactorEnrollment(codeFor(waiting.secret), file), "none");
  removeTwoFactorSecret(file);
});
