import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const OTPAuth = createRequire(import.meta.url)("otpauth");
const PASSWORD = "correct horse battery staple";
const originalPassword = process.env.PI_WEB_PASSWORD;
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-2fa-route-"));
const factorFile = path.join(agentDir, "pi-web-2fa.json");

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const { GET, POST } = await jiti.import("./route.ts");
const { POST: login } = await jiti.import("../route.ts");
const { createWebSessionToken, isValidWebSessionToken, webSessionKey } = await jiti.import("../../../../lib/web-auth.ts");
const { readTwoFactorState } = await jiti.import("../../../../lib/two-factor.ts");
const { removeTwoFactorSecret } = await jiti.import("../../../../lib/two-factor-enroll.ts");
const { recordAuthSuccess, getAuthRetryAfterMs } = await import("../../../../lib/auth-throttle.ts");

before(() => {
  process.env.PI_WEB_PASSWORD = PASSWORD;
  process.env.PI_CODING_AGENT_DIR = agentDir;
});
beforeEach(() => {
  recordAuthSuccess();
  removeTwoFactorSecret(factorFile);
});
after(() => {
  recordAuthSuccess();
  fs.rmSync(agentDir, { recursive: true, force: true });
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
});

/** The cookie of a browser that is signed in under the factor as it stands now. */
function sessionCookie() {
  return `pi_web_session=${createWebSessionToken(webSessionKey(PASSWORD, readTwoFactorState()))}`;
}

function request(method, body, headers = {}) {
  return new NextRequest("http://localhost/api/web-auth/two-factor", {
    method,
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const post = (body, headers = {}) => POST(request("POST", body, { Cookie: sessionCookie(), ...headers }));
const codeFor = (secret, offsetSteps = 0) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + offsetSteps * 30_000 });

/** Turns the factor on through the route, as Settings does. Returns its secret. */
async function turnOn() {
  const begun = await (await post({ action: "begin", password: PASSWORD })).json();
  const response = await post({ action: "confirm", code: codeFor(begun.secret) });
  assert.equal(response.status, 200);
  recordAuthSuccess();
  return begun.secret;
}

test("reports whether the factor is on", async () => {
  assert.deepEqual(await (await GET(request("GET"))).json(), { available: true, enabled: false });
  await turnOn();
  assert.deepEqual(await (await GET(request("GET"))).json(), { available: true, enabled: true });
});

test("turning it on: the password, a QR code to scan, and a code from the app to confirm", async () => {
  let response = await post({ action: "begin", password: "wrong" });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "invalid-password");
  assert.ok(getAuthRetryAfterMs() > 0, "a wrong password feeds the login throttle");
  assert.equal(fs.existsSync(factorFile), false);

  recordAuthSuccess();
  response = await post({ action: "begin", password: PASSWORD });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store", "the secret is never cached");
  const begun = await response.json();
  assert.match(begun.secret, /^[A-Z2-7]{32}$/);
  assert.match(begun.qr, /^data:image\/svg\+xml;base64,/);
  assert.equal(OTPAuth.URI.parse(begun.uri).label, "pi@localhost");
  assert.equal(fs.existsSync(factorFile), false, "scanning is not enough: nothing is saved yet");

  response = await post({ action: "confirm", code: "000000" });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "invalid-code");
  assert.equal(fs.existsSync(factorFile), false);

  response = await post({ action: "confirm", code: codeFor(begun.secret) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, enabled: true });
  assert.deepEqual(readTwoFactorState(), { enabled: true, secret: begun.secret });

  // This browser stays signed in under the new key; a cookie made before is dead.
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /^pi_web_session=v1\./);
  assert.match(cookie, /HttpOnly/i);
  const token = cookie.split(";", 1)[0].split("=")[1];
  const key = webSessionKey(PASSWORD, readTwoFactorState());
  assert.equal(isValidWebSessionToken(token, key), true);
  assert.equal(isValidWebSessionToken(createWebSessionToken(PASSWORD), key), false);
});

test("the factor it turns on is the one login asks for", async () => {
  const secret = await turnOn();
  let response = await login(request("POST", { password: PASSWORD, code: "000000" }));
  assert.equal(response.status, 401);
  recordAuthSuccess();
  response = await login(request("POST", { password: PASSWORD, code: codeFor(secret, 1) }));
  assert.equal(response.status, 200, "the next step's code logs in; the one that confirmed is used up");
});

test("the code that confirmed cannot log in again", async () => {
  const begun = await (await post({ action: "begin", password: PASSWORD })).json();
  const code = codeFor(begun.secret);
  assert.equal((await post({ action: "confirm", code })).status, 200);
  recordAuthSuccess();
  assert.equal((await login(request("POST", { password: PASSWORD, code }))).status, 401);
});

test("confirming without a setup in progress is refused", async () => {
  const response = await post({ action: "confirm", code: "123456" });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "no-enrollment");
});

test("changing the authenticator asks for the password and a code from the current one", async () => {
  const oldSecret = await turnOn();

  let response = await post({ action: "begin", password: PASSWORD });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "invalid-code", "the password alone is not enough");
  recordAuthSuccess();

  response = await post({ action: "begin", password: PASSWORD, currentCode: "000000" });
  assert.equal(response.status, 401);
  recordAuthSuccess();
  assert.deepEqual(readTwoFactorState(), { enabled: true, secret: oldSecret }, "nothing changed yet");

  response = await post({ action: "begin", password: "wrong", currentCode: codeFor(oldSecret, 1) });
  assert.equal((await response.json()).code, "invalid-password");
  recordAuthSuccess();

  response = await post({ action: "begin", password: PASSWORD, currentCode: codeFor(oldSecret, 1) });
  assert.equal(response.status, 200);
  const begun = await response.json();
  assert.notEqual(begun.secret, oldSecret);
  assert.deepEqual(readTwoFactorState(), { enabled: true, secret: oldSecret }, "the old secret stays until the new one is confirmed");

  response = await post({ action: "confirm", code: codeFor(begun.secret) });
  assert.equal(response.status, 200);
  assert.deepEqual(readTwoFactorState(), { enabled: true, secret: begun.secret });
});

test("the current code used to start a change cannot be used again", async () => {
  const secret = await turnOn();
  const code = codeFor(secret, 1);
  assert.equal((await post({ action: "begin", password: PASSWORD, currentCode: code })).status, 200);
  recordAuthSuccess();
  assert.equal((await post({ action: "begin", password: PASSWORD, currentCode: code })).status, 401);
});

test("turning it off asks for the password and a current code, and signs the browser in the old way", async () => {
  const secret = await turnOn();

  let response = await post({ action: "disable", password: PASSWORD, currentCode: "000000" });
  assert.equal(response.status, 401);
  recordAuthSuccess();
  response = await post({ action: "disable", password: "wrong", currentCode: codeFor(secret, 1) });
  assert.equal(response.status, 401);
  recordAuthSuccess();
  assert.equal(readTwoFactorState().enabled, true);

  response = await post({ action: "disable", password: PASSWORD, currentCode: codeFor(secret, 1) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, enabled: false });
  assert.deepEqual(readTwoFactorState(), { enabled: false });
  const token = response.headers.get("set-cookie").split(";", 1)[0].split("=")[1];
  assert.equal(isValidWebSessionToken(token, PASSWORD), true);
});

test("turning off what is not on is a conflict", async () => {
  const response = await post({ action: "disable", password: PASSWORD });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "not-enabled");
});

test("a session alone changes nothing: a cookie, the right password and the code are all needed", async () => {
  // No cookie at all.
  let response = await POST(request("POST", { action: "begin", password: PASSWORD }));
  assert.equal(response.status, 401);

  // A cookie forged from the password alone, once the factor is on.
  const secret = await turnOn();
  const forged = `pi_web_session=${createWebSessionToken(PASSWORD)}`;
  response = await POST(request("POST", { action: "disable", password: PASSWORD, currentCode: codeFor(secret, 1) }, { Cookie: forged }));
  assert.equal(response.status, 401);
  assert.equal(readTwoFactorState().enabled, true);

  // Basic Auth is not a session here.
  const basic = `Basic ${Buffer.from(`pi:${PASSWORD}`).toString("base64")}`;
  response = await POST(request("POST", { action: "disable", password: PASSWORD, currentCode: codeFor(secret, 1) }, { Authorization: basic }));
  assert.equal(response.status, 401);
  assert.equal(readTwoFactorState().enabled, true);
});

test("failed credentials block the next attempt, even a right one", async () => {
  assert.equal((await post({ action: "begin", password: "wrong" })).status, 401);
  const blocked = await post({ action: "begin", password: PASSWORD });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), "1");
  assert.equal((await blocked.json()).code, "throttled");
});

test("refuses cross-origin requests, other content types, unknown actions and a disabled password", async () => {
  let response = await post({ action: "begin", password: PASSWORD }, { Origin: "https://attacker.example", "Sec-Fetch-Site": "cross-site" });
  assert.equal(response.status, 403);

  response = await POST(new NextRequest("http://localhost/api/web-auth/two-factor", {
    method: "POST",
    headers: { Host: "localhost", "Content-Type": "text/plain", Cookie: sessionCookie() },
    body: "{}",
  }));
  assert.equal(response.status, 415);

  response = await post({ action: "reset", password: PASSWORD });
  assert.equal(response.status, 400);
  response = await post({});
  assert.equal(response.status, 400);

  delete process.env.PI_WEB_PASSWORD;
  try {
    assert.equal((await post({ action: "begin", password: PASSWORD })).status, 404);
    assert.deepEqual(await (await GET(request("GET"))).json(), { available: false, enabled: false });
  } finally {
    process.env.PI_WEB_PASSWORD = PASSWORD;
  }
});

test("an unreadable factor file refuses with 503 rather than changing it", async (t) => {
  t.mock.method(console, "error", () => {});
  fs.writeFileSync(factorFile, "garbage");
  // No cookie can be made while the key is unknown; the answer comes before the session check.
  const response = await POST(request("POST", { action: "begin", password: PASSWORD }));
  assert.equal(response.status, 503);
  assert.equal(fs.readFileSync(factorFile, "utf8"), "garbage");
});
