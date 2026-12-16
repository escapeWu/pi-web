import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const OTPAuth = createRequire(import.meta.url)("otpauth");

const originalPassword = process.env.PI_WEB_PASSWORD;
const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, POST, DELETE } = await jiti.import("./route.ts");
const { recordAuthSuccess } = await import("../../../lib/auth-throttle.ts");

before(() => { process.env.PI_WEB_PASSWORD = "correct horse battery staple"; });
beforeEach(() => { recordAuthSuccess(); });
after(() => {
  recordAuthSuccess();
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
});

function request(method, body, headers = {}) {
  return new NextRequest("http://localhost/api/web-auth", {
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

test("logs in with one password and reports the signed session", async () => {
  let response = await POST(request("POST", { password: "wrong" }));
  assert.equal(response.status, 401);
  assert.equal(response.headers.has("set-cookie"), false);
  assert.equal(response.headers.get("retry-after"), "1");

  recordAuthSuccess();
  response = await POST(request("POST", { password: "correct horse battery staple" }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /^pi_web_session=v1\./);
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.match(cookie, /Path=\//i);

  const cookiePair = cookie.split(";", 1)[0];
  response = await GET(request("GET", undefined, { Cookie: cookiePair }));
  assert.deepEqual(await response.json(), { enabled: true, authenticated: true, twoFactor: false });
});

test("blocks further attempts after a failure, even with the right password", async () => {
  let response = await POST(request("POST", { password: "wrong" }));
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Invalid password", retryAfterMs: 1000 });

  response = await POST(request("POST", { password: "correct horse battery staple" }));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "1");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.has("set-cookie"), false);
  const body = await response.json();
  assert.equal(body.error, "Too many failed attempts");
  assert.ok(body.retryAfterMs > 0 && body.retryAfterMs <= 1000);
});

test("attempts sent together get one password check, not one each", async () => {
  // Each request's body is read before the check, so the whole burst is in
  // flight before the first failure could be recorded.
  const responses = await Promise.all([
    ...Array.from({ length: 20 }, (_, index) => POST(request("POST", { password: `guess-${index}` }))),
    POST(request("POST", { password: "correct horse battery staple" })),
  ]);
  const statuses = responses.map((response) => response.status);

  assert.equal(statuses.filter((status) => status === 401).length, 1, statuses.join(","));
  assert.equal(statuses.filter((status) => status === 429).length, 20, statuses.join(","));
  assert.ok(responses.every((response) => !response.headers.has("set-cookie")));
});

test("logout clears the session cookie", async () => {
  const response = await DELETE(request("DELETE"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), /pi_web_session=;/);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/i);
});

test("rejects cross-origin login attempts", async () => {
  const response = await POST(request(
    "POST",
    { password: "correct horse battery staple" },
    { Origin: "https://attacker.example", "Sec-Fetch-Site": "cross-site" },
  ));
  assert.equal(response.status, 403);
});

const PASSWORD = "correct horse battery staple";
const STEP_MS = 30_000;

function withSecondFactor(t, contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-route-2fa-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  fs.writeFileSync(path.join(dir, "pi-web-2fa.json"), contents ?? JSON.stringify({ version: 1, secret }));
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return secret;
}

function codeFor(secret, offsetSteps = 0) {
  return new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) })
    .generate({ timestamp: Date.now() + offsetSteps * STEP_MS });
}

test("with a second factor, login needs the password and a current code", async (t) => {
  const secret = withSecondFactor(t);
  let response = await GET(request("GET"));
  assert.deepEqual(await response.json(), { enabled: true, authenticated: false, twoFactor: true });

  for (const body of [
    { password: PASSWORD },
    { password: PASSWORD, code: "000000" },
    { password: "wrong", code: codeFor(secret) },
    { code: codeFor(secret) },
  ]) {
    recordAuthSuccess();
    response = await POST(request("POST", body));
    assert.equal(response.status, 401, JSON.stringify(body));
    assert.equal(response.headers.has("set-cookie"), false);
    assert.deepEqual(await response.json(), { error: "Invalid password or code", retryAfterMs: 1000, twoFactor: true });
  }

  recordAuthSuccess();
  response = await POST(request("POST", { password: PASSWORD, code: codeFor(secret) }));
  assert.equal(response.status, 200);
  const cookiePair = response.headers.get("set-cookie").split(";", 1)[0];
  response = await GET(request("GET", undefined, { Cookie: cookiePair }));
  assert.deepEqual(await response.json(), { enabled: true, authenticated: true, twoFactor: true });
});

test("a code works for one login only, and a wrong password does not spend it", async (t) => {
  const secret = withSecondFactor(t);
  const code = codeFor(secret);

  assert.equal((await POST(request("POST", { password: "wrong", code }))).status, 401);
  recordAuthSuccess();
  assert.equal((await POST(request("POST", { password: PASSWORD, code }))).status, 200, "still good after a wrong password");

  recordAuthSuccess();
  assert.equal((await POST(request("POST", { password: PASSWORD, code }))).status, 401, "replayed");
  recordAuthSuccess();
  assert.equal((await POST(request("POST", { password: PASSWORD, code: codeFor(secret, 1) }))).status, 200, "the next step is a new code");
});

test("failed codes feed the same throttle as failed passwords", async (t) => {
  const secret = withSecondFactor(t);
  assert.equal((await POST(request("POST", { password: PASSWORD, code: "000000" }))).status, 401);
  const blocked = await POST(request("POST", { password: PASSWORD, code: codeFor(secret) }));
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.has("set-cookie"), false);
});

test("a session forged from the password alone is not accepted while a second factor is on", async (t) => {
  withSecondFactor(t);
  const { createWebSessionToken } = await jiti.import("../../../lib/web-auth.ts");
  const forged = createWebSessionToken(PASSWORD);
  const response = await GET(request("GET", undefined, { Cookie: `pi_web_session=${forged}` }));
  assert.deepEqual(await response.json(), { enabled: true, authenticated: false, twoFactor: true });
});

test("Basic Auth does not authenticate GET /api/web-auth while a second factor is on", async (t) => {
  withSecondFactor(t);
  const basic = `Basic ${Buffer.from(`pi:${PASSWORD}`).toString("base64")}`;
  const response = await GET(request("GET", undefined, { Authorization: basic }));
  assert.deepEqual(await response.json(), { enabled: true, authenticated: false, twoFactor: true });
});

test("an unreadable second-factor file refuses every login with a clear answer", async (t) => {
  withSecondFactor(t, "garbage");
  t.mock.method(console, "error", () => {});
  const response = await POST(request("POST", { password: PASSWORD, code: "123456" }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.has("set-cookie"), false);
  assert.equal((await response.json()).twoFactor, true);
});
