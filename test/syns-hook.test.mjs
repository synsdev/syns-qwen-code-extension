import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { runHook } from "../scripts/syns-hook.mjs";

function harness(results, options = {}) {
  const calls = [];
  const queue = [...results];
  const run = async (command, args, runOptions) => {
    calls.push({ command, args, ...runOptions });
    return queue.shift() ?? { code: 0, stdout: "", stderr: "" };
  };
  return {
    calls,
    invoke: (action, input = { cwd: "/work/repo", session_id: randomUUID() }) => runHook({
      action,
      input,
      env: options.env ?? { HOME: "/home/alice" },
      platform: options.platform ?? "darwin",
      run,
      defaultPushMessage: "qwen code session",
    }),
  };
}

const ok = { code: 0, stdout: "", stderr: "" };
const missing = { code: 127, stdout: "", stderr: "not found" };

test("pulls with an installed authenticated CLI", async () => {
  const h = harness([ok, ok, ok]);
  assert.deepEqual(await h.invoke("start"), {});
  assert.deepEqual(h.calls.map(({ command, args }) => [command, args]), [
    ["syns", ["--help"]],
    ["syns", ["whoami", "--json"]],
    ["syns", ["pull", "--if-repo"]],
  ]);
});

test("installs, locates, logs in, and pulls in one start hook", async () => {
  const failedProbes = Array(5).fill(missing);
  const h = harness([
    ...failedProbes,
    ok,
    ok,
    { code: 1, stdout: "", stderr: "not authenticated" },
    ok,
    ok,
  ]);
  assert.deepEqual(await h.invoke("start"), {});
  assert.deepEqual(h.calls.slice(-5).map(({ command, args }) => [command, args]), [
    ["sh", ["-c", "curl -fsSL https://install.syns.dev/install.sh | sh"]],
    ["/home/alice/.cargo/bin/syns", ["--help"]],
    ["/home/alice/.cargo/bin/syns", ["whoami", "--json"]],
    ["/home/alice/.cargo/bin/syns", ["login"]],
    ["/home/alice/.cargo/bin/syns", ["pull", "--if-repo"]],
  ]);
});

test("pushes with the configured message after setup succeeds", async () => {
  const h = harness([ok, ok, ok, ok, ok, ok], { env: { HOME: "/home/alice", SYNS_PUSH_MESSAGE: "custom" } });
  const input = { cwd: "/work/repo", session_id: randomUUID() };
  assert.deepEqual(await h.invoke("start", input), {});
  assert.deepEqual(await h.invoke("push", input), {});
  assert.deepEqual(h.calls.at(-1).args, ["push", "--if-repo", "-m", "custom"]);
});

test("push skips silently when startup setup did not complete", async () => {
  const h = harness([ok, ok]);
  assert.deepEqual(await h.invoke("push"), {});
  assert.equal(h.calls.length, 0);
});

test("reports failures as non-blocking hook JSON", async () => {
  const h = harness([ok, ok, { code: 3, stdout: "", stderr: "network unavailable" }]);
  assert.deepEqual(await h.invoke("start"), {
    systemMessage: "[syns] pull failed: network unavailable",
    suppressOutput: true,
  });
});
