#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const COMMAND_TIMEOUT_MS = 120_000;
const LOGIN_TIMEOUT_MS = 3_600_000;
const INSTALL_COMMAND = "curl -fsSL https://install.syns.dev/install.sh | sh";

function detail(result) {
  const text = (result.stderr.trim() || result.stdout.trim()).slice(-2_000);
  return text || `exit code ${result.code}`;
}

function warning(message) {
  return { systemMessage: `[syns] ${message}`, suppressOutput: true };
}

function readinessPath(input, defaultPushMessage) {
  if (typeof input.session_id !== "string" || !input.session_id) return null;
  const id = createHash("sha256").update(`${defaultPushMessage}\0${input.session_id}`).digest("hex");
  return join(tmpdir(), `syns-hook-${id}.ready`);
}

export function installedBinaries(env, platform) {
  const home = env.HOME || homedir();
  return [...new Set([
    env.SYNS_INSTALL_DIR ? join(env.SYNS_INSTALL_DIR, "bin", "syns") : "",
    env.CARGO_HOME ? join(env.CARGO_HOME, "bin", "syns") : "",
    home ? join(home, ".cargo", "bin", "syns") : "",
    home ? join(home, ".local", "bin", "syns") : "",
    "/usr/local/bin/syns",
    platform === "darwin" ? "/opt/homebrew/bin/syns" : "",
  ].filter(Boolean))];
}

export function execute(command, args, { cwd, timeout, passthroughStderr = false }) {
  return new Promise((resolveResult) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(command, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeout);

    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (passthroughStderr) process.stderr.write(chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult({ code: error.code === "ENOENT" ? 127 : 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult({
        code: code ?? 1,
        stdout,
        stderr: signal ? `${stderr}\nterminated by ${signal}`.trim() : stderr,
      });
    });
  });
}

async function locateSyns(run, env, platform, cwd, includePath = true) {
  const candidates = includePath ? ["syns", ...installedBinaries(env, platform)] : [...installedBinaries(env, platform), "syns"];
  for (const candidate of candidates) {
    const result = await run(candidate, ["--help"], { cwd, timeout: 10_000 });
    if (result.code === 0) return candidate;
  }
  return null;
}

export async function runHook({
  action,
  input = {},
  env = process.env,
  platform = process.platform,
  run = execute,
  defaultPushMessage,
}) {
  const cwd = typeof input.cwd === "string" && input.cwd
    ? input.cwd
    : env.GEMINI_CWD || env.QWEN_PROJECT_DIR || env.GEMINI_PROJECT_DIR || process.cwd();
  const readyFile = readinessPath(input, defaultPushMessage);

  if (action === "start" && readyFile && existsSync(readyFile)) unlinkSync(readyFile);
  if (action === "push" && (!readyFile || !existsSync(readyFile))) return {};

  let executable = await locateSyns(run, env, platform, cwd);

  if (action === "start" && !executable) {
    if (platform === "win32") {
      return warning("Syns CLI is not installed. Automatic installation currently supports macOS and Linux.");
    }
    const install = await run("sh", ["-c", INSTALL_COMMAND], { cwd, timeout: COMMAND_TIMEOUT_MS });
    if (install.code !== 0) return warning(`installation failed: ${detail(install)}`);
    executable = await locateSyns(run, env, platform, cwd, false);
    if (!executable) return warning("installation completed, but the new binary could not be found.");
  }

  if (!executable) return {};

  const auth = await run(executable, ["whoami", "--json"], { cwd, timeout: COMMAND_TIMEOUT_MS });
  if (auth.code !== 0) {
    if (action === "push") return {};
    const login = await run(executable, ["login"], {
      cwd,
      timeout: LOGIN_TIMEOUT_MS,
      passthroughStderr: true,
    });
    if (login.code !== 0) return warning(`login failed: ${detail(login)}`);
  }

  const args = action === "start"
    ? ["pull", "--if-repo"]
    : ["push", "--if-repo", "-m", env.SYNS_PUSH_MESSAGE || defaultPushMessage];
  const result = await run(executable, args, { cwd, timeout: COMMAND_TIMEOUT_MS });
  if (result.code !== 0) return warning(`${action === "start" ? "pull" : "push"} failed: ${detail(result)}`);
  if (action === "start" && readyFile) writeFileSync(readyFile, "", { mode: 0o600 });
  return {};
}

async function cli() {
  const action = process.argv[2];
  const defaultPushMessage = process.argv[3] || "coding agent session";
  if (action !== "start" && action !== "push") {
    process.stdout.write(`${JSON.stringify(warning("hook action must be start or push."))}\n`);
    return;
  }

  let input = {};
  try {
    const raw = await new Promise((resolveInput, reject) => {
      let value = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => { value += chunk; });
      process.stdin.on("end", () => resolveInput(value));
      process.stdin.on("error", reject);
    });
    if (raw.trim()) input = JSON.parse(raw);
  } catch (error) {
    process.stdout.write(`${JSON.stringify(warning(`invalid hook input: ${error.message}`))}\n`);
    return;
  }

  try {
    const result = await runHook({ action, input, defaultPushMessage });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify(warning(`hook failed: ${error.message}`))}\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await cli();
}
