"use strict";

// `pi-web 2fa setup | status | disable`: the second login factor (a TOTP secret,
// RFC 6238) that `lib/two-factor.ts` reads. The codes themselves come from the
// `otpauth` library; this file only enrols and removes the secret.
//
// It runs on the host and is the only thing that writes the secret file: no
// route can, so whoever has the password, or a session, cannot enrol a device.
// `lib/two-factor.ts` is the reader; the file name and the secret shape below
// are its contract, and `lib/two-factor.test.mjs` round-trips a file written
// here through it.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const OTPAuth = require("otpauth");

const TWO_FACTOR_FILE = "pi-web-2fa.json";
const ISSUER = "Pi Web";
const SECRET_PATTERN = /^[A-Z2-7]{32}$/;
const CONFIRM_ATTEMPTS = 3;

function totpFor(secret) {
  return new OTPAuth.TOTP({
    issuer: ISSUER,
    label: "pi",
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
}

function readSecret(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return { state: "off" };
    return { state: "broken" };
  }
  try {
    const secret = JSON.parse(text)?.secret;
    return typeof secret === "string" && SECRET_PATTERN.test(secret)
      ? { state: "on", secret }
      : { state: "broken" };
  } catch {
    return { state: "broken" };
  }
}

/** Write to a sibling temp file and rename, so the server never reads half a file. */
function writeSecretFile(file, secret) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tempPath = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(
      tempPath,
      `${JSON.stringify({ version: 1, secret, createdAt: new Date().toISOString() }, null, 2)}\n`,
      { flag: "wx", mode: 0o600 },
    );
    fs.renameSync(tempPath, file);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

function groupSecret(secret) {
  return secret.match(/.{1,4}/g).join(" ");
}

async function defaultAgentDir() {
  const { getAgentDir } = await import("@earendil-works/pi-coding-agent");
  return getAgentDir();
}

async function defaultRenderQr(text) {
  const { renderUnicodeCompact } = await import("uqr");
  return renderUnicodeCompact(text);
}

async function defaultPrompt(question) {
  if (!process.stdin.isTTY) return null;
  const { createInterface } = await import("readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

async function setup({ file, force, prompt, renderQr, now, log, error }) {
  if (readSecret(file).state !== "off" && !force) {
    error(`Two-factor authentication is already set up (${file}).\nRun "pi-web 2fa setup --force" to replace the secret: every authenticator entry made from the old one stops working.`);
    return 1;
  }

  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  const totp = totpFor(secret);
  log("Scan this QR code with an authenticator app (1Password, Aegis, Google Authenticator, ...):\n");
  log(await renderQr(totp.toString()));
  log(`\nOr enter this key by hand (time-based, 6 digits, SHA-1):\n  ${groupSecret(secret)}\n`);

  for (let attempt = 1; attempt <= CONFIRM_ATTEMPTS; attempt += 1) {
    const answer = await prompt("Enter the 6-digit code the app shows to confirm: ");
    if (answer === null) {
      error("Setting up two-factor authentication needs an interactive terminal to confirm the code. Nothing was changed.");
      return 1;
    }
    const token = answer.replace(/\s/g, "");
    if (/^\d{6}$/.test(token) && totp.validate({ token, timestamp: now(), window: 1 }) !== null) {
      writeSecretFile(file, secret);
      log(`\nTwo-factor authentication is on (${file}).`);
      log("It applies to the running server at once, and everyone is signed out.");
      log("It only guards logins while the server has PI_WEB_PASSWORD set. Basic Auth no longer works for API clients.");
      log("Lost the device? Run \"pi-web 2fa disable\" on this machine.");
      return 0;
    }
    error("That code does not match.");
  }
  error("Nothing was changed.");
  return 1;
}

function disable({ file, log }) {
  if (readSecret(file).state === "off") {
    log("Two-factor authentication is already off.");
    return 0;
  }
  fs.rmSync(file, { force: true });
  log("Two-factor authentication is off. Everyone is signed out.");
  log("Sessions signed with the password alone before it was turned on work again until they expire; change PI_WEB_PASSWORD to end those too.");
  return 0;
}

function status({ file, log }) {
  const { state } = readSecret(file);
  if (state === "off") log("Two-factor authentication is off.");
  else if (state === "on") log(`Two-factor authentication is on (${file}).`);
  else log(`Two-factor authentication is on but ${file} is unreadable or malformed: every login is refused. Run "pi-web 2fa setup --force" or "pi-web 2fa disable".`);
  return 0;
}

async function runTwoFactorCommand(options, {
  agentDir,
  prompt = defaultPrompt,
  renderQr = defaultRenderQr,
  now = Date.now,
  log = console.log,
  error = console.error,
} = {}) {
  const file = path.join(agentDir ?? await defaultAgentDir(), TWO_FACTOR_FILE);
  switch (options.action) {
    case "setup":
      return setup({ file, force: options.force === true, prompt, renderQr, now, log, error });
    case "disable":
      return disable({ file, log });
    case "status":
      return status({ file, log });
    default:
      error("Usage: pi-web 2fa <setup [--force] | status | disable>");
      return 1;
  }
}

module.exports = { runTwoFactorCommand, TWO_FACTOR_FILE };
