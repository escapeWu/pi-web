import assert from "node:assert/strict";
import test from "node:test";

const {
  TWO_FACTOR_ENDPOINT,
  groupSecret,
  isCodeComplete,
  loadTwoFactorStatus,
  normalizeCodeInput,
  postTwoFactor,
  twoFactorFailureText,
} = await import("./two-factor-settings-helpers.ts");

function respond(status, body) {
  return async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("a code field keeps six digits, however the code was typed or pasted", () => {
  assert.equal(normalizeCodeInput("123 456"), "123456");
  assert.equal(normalizeCodeInput("12a3-4_5"), "12345");
  assert.equal(normalizeCodeInput("1234567890"), "123456");
  assert.equal(normalizeCodeInput(""), "");
  assert.equal(isCodeComplete("123 456"), true);
  assert.equal(isCodeComplete("12345"), false);
  assert.equal(isCodeComplete(""), false);
});

test("the key is shown four letters at a time", () => {
  assert.equal(groupSecret("ABCDEFGHIJKLMNOP"), "ABCD EFGH IJKL MNOP");
  assert.equal(groupSecret("ABCDEF"), "ABCD EF");
  assert.equal(groupSecret(""), "");
});

test("status is read from the route, and anything else reads as unavailable", async () => {
  assert.deepEqual(await loadTwoFactorStatus(respond(200, { available: true, enabled: true })), { available: true, enabled: true });
  assert.deepEqual(await loadTwoFactorStatus(respond(200, { available: false, enabled: false })), { available: false, enabled: false });
  assert.equal(await loadTwoFactorStatus(respond(401, {})), null);
  assert.equal(await loadTwoFactorStatus(async () => { throw new Error("offline"); }), null);
});

test("a request posts JSON to the route and returns the answer or the refusal", async () => {
  let seen;
  const ok = await postTwoFactor({ action: "confirm", code: "123456" }, async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ ok: true, enabled: true }), { status: 200 });
  });
  assert.deepEqual(ok, { ok: true, data: { ok: true, enabled: true } });
  assert.equal(seen.url, TWO_FACTOR_ENDPOINT);
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(seen.init.body), { action: "confirm", code: "123456" });

  assert.deepEqual(
    await postTwoFactor({}, respond(401, { code: "invalid-code", retryAfterMs: 2000 })),
    { ok: false, status: 401, code: "invalid-code", retryAfterMs: 2000 },
  );
  assert.deepEqual(await postTwoFactor({}, async () => new Response("<html>", { status: 502 })), { ok: false, status: 502, code: null, retryAfterMs: null });
  assert.deepEqual(await postTwoFactor({}, async () => { throw new Error("offline"); }), { ok: false, status: 0, code: null, retryAfterMs: null });
});

test("each refusal has its own words, and a throttle names the wait", () => {
  const refusal = (status, code, retryAfterMs = null) => ({ ok: false, status, code, retryAfterMs });
  assert.deepEqual(twoFactorFailureText(refusal(401, "invalid-password", 1000)), { key: "settings.twoFactorInvalidPassword" });
  assert.deepEqual(twoFactorFailureText(refusal(401, "invalid-code", 1000)), { key: "settings.twoFactorInvalidCode" });
  assert.deepEqual(twoFactorFailureText(refusal(409, "no-enrollment")), { key: "settings.twoFactorExpired" });
  assert.deepEqual(twoFactorFailureText(refusal(503, "unreadable")), { key: "auth.twoFactorUnavailable" });
  assert.deepEqual(twoFactorFailureText(refusal(429, "throttled", 4200)), { key: "auth.tooManyAttempts", seconds: 5 });
  assert.deepEqual(twoFactorFailureText(refusal(429, null)), { key: "auth.tooManyAttempts", seconds: 1 });
  assert.deepEqual(twoFactorFailureText(refusal(0, null)), { key: "settings.twoFactorFailed" });
  assert.deepEqual(twoFactorFailureText(refusal(500, "unreadable")), { key: "settings.twoFactorFailed" });
});
