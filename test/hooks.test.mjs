// Tests for the one-line hooks in hooks.json. Each hook runs through the real
// shells present on the machine against a stand-in `syns` that answers with a
// chosen exit code and output, the way `syns pull` and `syns sync` answer.
//
//   node --test "test/*.test.mjs"

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const HOST = {
  hooksFile: "../hooks/hooks.json",
  start: "SessionStart",
  finish: "Stop",
  integration: "qwen-code",
  // the variable the host exports with the session id; null where it arrives on stdin alone
  sessionEnv: "QWEN_CODE_SESSION_ID",
  // "stderr": a failure exits 1 with the CLI's line on stderr; "json": exits 0 with a systemMessage
  failures: "stderr",
  // whether the start hook writes the agent's defaults to CLAUDE_ENV_FILE
  envFile: false,
  // whether a continuation turn is also recognised by its prompt carrying the instruction
  promptSignal: false,
  // how the start hook names `syns guide` in a Syns folder: "plain" stdout, or "json" additionalContext at exit 0 alone
  guideLine: "plain",
};

const hooks = JSON.parse(readFileSync(new URL(HOST.hooksFile, import.meta.url), "utf8")).hooks;
const START = hooks[HOST.start][0].hooks[0].command;
const FINISH = hooks[HOST.finish][0].hooks[0].command;
const SHELLS = ["/bin/sh", "/bin/bash", "/bin/zsh"].filter((shell) => existsSync(shell));

const INSTRUCTION = [
  "The repository alice/proj advanced while this working copy held local work. Your local work is preserved: nothing was published and nothing was discarded.",
  "",
  "Recovery id: rec-1",
  "3. In every collision path delete each marker block's `<<<<<<< local` lines — keep \"both\" sides",
  "",
  "Publish it with: syns resolution continue — continuing is what publishes; nothing is published until it runs.",
].join("\n");

const SILENT = { code: 0, stdout: "", stderr: "" };

const LINE = "This folder is a Syns workspace, shown on syns.dev. Before you build or change its pages, run `syns guide`.";
const PULLED = "Pulled alice/proj: 1 downloaded, 2 unchanged, 0 deleted\n";

/** What a start that lands in a Syns folder writes to stdout: the line naming `syns guide`. */
const NAMED = HOST.guideLine === "json"
  ? `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: LINE } })}\n`
  : `${LINE}\n`;

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "syns-hooks-"));
  const withCli = join(root, "bin");
  const withoutCli = join(root, "bare");
  const script = (dir, name, lines) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), ["#!/bin/sh", ...lines, ""].join("\n"));
    chmodSync(join(dir, name), 0o755);
  };
  script(withCli, "syns", [
    // where each run found the CLI
    `printf '%s\\n' "$0" >> '${root}/ran'`,
    // `syns guide --help`: whether this CLI has the command, answered apart from the pull and the sync
    `if [ "$1" = guide ]; then printf '%s\\n' "$*" >> '${root}/guide-calls'; exit "$(cat '${root}/guide-code')"; fi`,
    `printf 'args=%s\\nintegration=%s\\nrun=%s\\ntrigger=%s\\n' "$*" "$SYNS_INTEGRATION" "$SYNS_RUN" "$SYNS_TRIGGER" > '${root}/call'`,
    `cat '${root}/stdout'`,
    `cat '${root}/stderr' >&2`,
    `exit "$(cat '${root}/code')"`,
  ]);
  // a start hook with no CLI must never reach the real installer: the stand-in counts each call and serves
  // `installer` when a test has written one, else fails
  for (const dir of [withCli, withoutCli]) {
    script(dir, "curl", [`printf x >> '${root}/curl-calls'`, `[ -f '${root}/installer' ] || exit 1`, `cat '${root}/installer'`]);
  }

  writeFileSync(join(root, "guide-code"), "0");
  return {
    root,
    /** The exit of `syns guide --help`: 0 on a CLI that has the command, 2 on one that does not. */
    guide(code) {
      writeFileSync(join(root, "guide-code"), String(code));
    },
    /** Puts the stand-in CLI into `dir` too, the way the installer leaves it there. */
    place(dir) {
      mkdirSync(dir, { recursive: true });
      copyFileSync(join(withCli, "syns"), join(dir, "syns"));
      chmodSync(join(dir, "syns"), 0o755);
    },
    /** Makes the stand-in installer drop the CLI into `dir`. */
    installer(dir) {
      writeFileSync(join(root, "installer"), `printf '%s\\n' "$PATH" > '${root}/installer-path' && mkdir -p '${dir}' && cp '${join(withCli, "syns")}' '${dir}/syns'\n`);
    },
    /** The PATH the installer last ran with: it edits the shell profiles only for a folder not on it. */
    installerPath() {
      return readFileSync(join(root, "installer-path"), "utf8").trim();
    },
    /** How many times a hook fetched the installer. */
    installs() {
      return existsSync(join(root, "curl-calls")) ? readFileSync(join(root, "curl-calls"), "utf8").length : 0;
    },
    /** The CLI each run used, in order. */
    ran() {
      return existsSync(join(root, "ran")) ? readFileSync(join(root, "ran"), "utf8").trim().split("\n") : [];
    },
    guideCalls() {
      return existsSync(join(root, "guide-calls")) ? readFileSync(join(root, "guide-calls"), "utf8").trim().split("\n") : [];
    },
    answer(code, stdout = "", stderr = "") {
      writeFileSync(join(root, "code"), String(code));
      writeFileSync(join(root, "stdout"), stdout);
      writeFileSync(join(root, "stderr"), stderr);
    },
    call() {
      return Object.fromEntries(readFileSync(join(root, "call"), "utf8").trim().split("\n").map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)];
      }));
    },
    run(command, { shell, env = {}, cli = true, input = {} }) {
      const base = { PATH: `${cli ? withCli : withoutCli}:/usr/bin:/bin`, HOME: root };
      if (HOST.sessionEnv) base[HOST.sessionEnv] = "sess-1";
      const result = spawnSync(shell, ["-c", command], {
        cwd: root,
        input: JSON.stringify({ session_id: "sess-1", cwd: root, hook_event_name: "hook", stop_hook_active: false, ...input }),
        env: { ...base, ...env },
        encoding: "utf8",
      });
      return { code: result.status, stdout: result.stdout, stderr: result.stderr };
    },
  };
}

/** Whether a result reports a resolution the agent was already asked to finish, without continuing it again. */
function reportedStillPending(result) {
  if (HOST.failures === "stderr") {
    assert.equal(result.code, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("A Syns resolution is still pending after the agent was asked once this turn."), result.stderr);
    assert.ok(result.stderr.includes(INSTRUCTION), result.stderr);
    return;
  }
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(JSON.parse(result.stdout).systemMessage, /still pending after Codex was asked once this turn/);
}

/** The report a failure leaves for the person, asserting it does not continue the agent. */
function reportedWithoutContinuing(result) {
  if (HOST.failures === "stderr") {
    assert.equal(result.code, 1, result.stderr);
    assert.equal(result.stdout, "");
    return result.stderr.trim();
  }
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  const reply = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(reply), ["systemMessage"]);
  return reply.systemMessage;
}

for (const shell of SHELLS) {
  const name = (text) => `${text} (${shell})`;

  test(name("a finish that lands writes nothing to either stream and exits 0"), () => {
    const box = sandbox();
    box.answer(0, "Synced alice/proj: published 1a2b3c4d (version 2)\n", "  downloaded: notes.md\n");
    assert.deepEqual(box.run(FINISH, { shell }), SILENT);
    assert.equal(box.call().args, "sync --if-repo");
    box.answer(0, "No changes — alice/proj is up to date\n");
    assert.deepEqual(box.run(FINISH, { shell }), SILENT);
    box.answer(0); // the no-repository skip
    assert.deepEqual(box.run(FINISH, { shell }), SILENT);
  });

  test(name("a start that lands in a Syns folder names syns guide, and nothing else"), () => {
    const box = sandbox();
    box.answer(0, PULLED, "  downloaded: notes.md\n");
    assert.deepEqual(box.run(START, { shell }), { code: 0, stdout: NAMED, stderr: "" });
    assert.equal(box.call().args, "pull --if-repo");
    assert.deepEqual(box.guideCalls(), ["guide --help"]);
  });

  test(name("a start outside a Syns folder writes nothing to either stream and exits 0"), () => {
    const box = sandbox();
    box.answer(0); // the no-repository skip: no output on either stream
    assert.deepEqual(box.run(START, { shell }), SILENT);
    assert.deepEqual(box.guideCalls(), []);
  });

  test(name("a CLI without syns guide gets no line"), () => {
    const box = sandbox();
    box.guide(2);
    box.answer(0, PULLED);
    assert.deepEqual(box.run(START, { shell }), SILENT);
    box.answer(4, `${INSTRUCTION}\n`, "error: resolution required for alice/proj (recovery id rec-1)\n");
    const pending = box.run(START, { shell });
    assert.equal(pending.code, 0);
    assert.ok(!pending.stdout.includes(LINE), pending.stdout);
    assert.ok(pending.stdout.includes(INSTRUCTION), pending.stdout);
  });

  test(name("resolution required at finish continues the agent once per turn"), () => {
    const box = sandbox();
    box.answer(4, `${INSTRUCTION}\n`, "error: resolution required for alice/proj (recovery id rec-1)\n");
    const first = box.run(FINISH, { shell });
    assert.equal(first.code, 2);
    assert.equal(first.stdout, "");
    assert.ok(first.stderr.includes(INSTRUCTION), first.stderr);
    reportedStillPending(box.run(FINISH, { shell, input: { stop_hook_active: true } }));
    // the next turn starts over
    assert.equal(box.run(FINISH, { shell }).code, 2);
  });

  if (HOST.promptSignal) {
    test(name("a continuation turn is recognised by its prompt when stop_hook_active is not set"), () => {
      const box = sandbox();
      box.answer(4, `${INSTRUCTION}\n`, "error: resolution required for alice/proj (recovery id rec-1)\n");
      reportedStillPending(box.run(FINISH, { shell, input: { prompt: `${INSTRUCTION}\nerror: resolution required`, prompt_response: "I stopped." } }));
      assert.equal(box.run(FINISH, { shell, input: { prompt: "Add a line to notes.md", prompt_response: "Done." } }).code, 2);
    });
  }

  test(name("a resolution pending at start is handed to the agent before new work"), () => {
    const box = sandbox();
    box.answer(4, `${INSTRUCTION}\n`, "error: resolution required for alice/proj (recovery id rec-1)\n");
    const result = box.run(START, { shell });
    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith("A Syns resolution is pending in this folder. Finish it before new work.\n\n"), result.stdout);
    assert.ok(result.stdout.includes(INSTRUCTION), result.stdout);
    if (HOST.guideLine === "plain") {
      // the instruction, a blank line, then the line naming `syns guide`
      assert.ok(result.stdout.endsWith(`\n\n${LINE}\n`), result.stdout);
      assert.ok(result.stdout.indexOf(INSTRUCTION) < result.stdout.indexOf(LINE), result.stdout);
      assert.equal(result.stdout.split(LINE).length, 2, result.stdout);
    } else {
      // plain text is shown to the person, not the model: the line rides exit 0 alone
      assert.ok(!result.stdout.includes(LINE), result.stdout);
    }
  });

  test(name("each failure is reported to the person and never continues the agent"), () => {
    const box = sandbox();
    const failures = {
      credential: [1, "error: authentication required — run 'syns login' first"],
      retryable: [3, "error: could not reach server at http://127.0.0.1:8099/api/v1/repos/alice/proj/tree"],
      validation: [1, "error: server error (422): validation_error"],
      attention: [5, "error: attention required for alice/proj: the repository kept moving past every continuation round"],
    };
    const reports = {};
    for (const [kind, [code, line]] of Object.entries(failures)) {
      box.answer(code, "", `${line}\n`);
      reports[kind] = reportedWithoutContinuing(box.run(FINISH, { shell }));
      if (HOST.failures === "stderr") assert.equal(reports[kind], line);
    }
    box.answer(3, "", `${failures.retryable[1]}\n`);
    reportedWithoutContinuing(box.run(START, { shell }));

    if (HOST.failures === "stderr") {
      assert.equal(new Set(Object.values(reports)).size, 4);
    } else {
      // an exit code alone cannot tell a credential refusal from a validation one
      assert.equal(reports.credential, reports.validation);
      assert.equal(new Set([reports.credential, reports.retryable, reports.attention]).size, 3);
    }
  });

  test(name("each run carries the host's provenance defaults"), () => {
    const box = sandbox();
    box.answer(0);
    box.run(START, { shell });
    assert.deepEqual(box.call(), { args: "pull --if-repo", integration: HOST.integration, run: "sess-1", trigger: "start" });
    box.run(FINISH, { shell });
    assert.deepEqual(box.call(), { args: "sync --if-repo", integration: HOST.integration, run: "sess-1", trigger: "finish" });
  });

  test(name("provenance the person set in the environment wins over the defaults"), () => {
    const box = sandbox();
    const env = { SYNS_INTEGRATION: "my-rig", SYNS_RUN: "nightly-7", SYNS_TRIGGER: "cron" };
    for (const [command, args] of [[START, "pull --if-repo"], [FINISH, "sync --if-repo"]]) {
      box.answer(0);
      box.run(command, { shell, env });
      assert.deepEqual(box.call(), { args, integration: "my-rig", run: "nightly-7", trigger: "cron" });
    }
  });

  // Where the installer puts the CLI, none of them on the PATH of a shell opened before the install.
  const installed = {
    "~/.cargo/bin": (root) => ({ dir: join(root, ".cargo", "bin"), env: {} }),
    "$CARGO_HOME/bin": (root) => ({ dir: join(root, "cargo-home", "bin"), env: { CARGO_HOME: join(root, "cargo-home") } }),
    "$SYNS_INSTALL_DIR/bin": (root) => ({ dir: join(root, "syns-home", "bin"), env: { SYNS_INSTALL_DIR: join(root, "syns-home") } }),
    "~/.local/bin": (root) => ({ dir: join(root, ".local", "bin"), env: {} }),
  };
  for (const [where, at] of Object.entries(installed)) {
    test(name(`a CLI in ${where}, off PATH, is found: start pulls and finish syncs`), () => {
      const box = sandbox();
      const { dir, env } = at(box.root);
      box.place(dir);
      box.answer(0, PULLED);
      assert.deepEqual(box.run(START, { shell, env, cli: false }), { code: 0, stdout: NAMED, stderr: "" });
      assert.equal(box.call().args, "pull --if-repo");
      box.answer(0, "Synced alice/proj: published 1a2b3c4d (version 2)\n");
      assert.deepEqual(box.run(FINISH, { shell, env, cli: false }), SILENT);
      assert.equal(box.call().args, "sync --if-repo");
      assert.deepEqual([...new Set(box.ran())], [join(dir, "syns")]);
      assert.equal(box.installs(), 0);
    });
  }

  test(name("a start that installs the CLI runs it in the same hook, and the next start does not install again"), () => {
    const box = sandbox();
    const dir = join(box.root, ".cargo", "bin");
    box.installer(dir);
    box.answer(0, PULLED);
    assert.deepEqual(box.run(START, { shell, cli: false }), { code: 0, stdout: NAMED, stderr: "" });
    assert.equal(box.call().args, "pull --if-repo");
    assert.equal(box.installs(), 1);
    // the installer sees the hook's own PATH, without the folders the hook looks in, so it still edits the profiles
    assert.equal(box.installerPath(), `${join(box.root, "bare")}:/usr/bin:/bin`);
    assert.deepEqual(box.run(START, { shell, cli: false }), { code: 0, stdout: NAMED, stderr: "" });
    assert.equal(box.installs(), 1);
    assert.deepEqual([...new Set(box.ran())], [join(dir, "syns")]);
  });

  test(name("a CLI on PATH wins over one in ~/.cargo/bin"), () => {
    const box = sandbox();
    box.place(join(box.root, ".cargo", "bin"));
    box.answer(0, PULLED);
    assert.deepEqual(box.run(START, { shell }), { code: 0, stdout: NAMED, stderr: "" });
    box.answer(0);
    assert.deepEqual(box.run(FINISH, { shell }), SILENT);
    assert.deepEqual([...new Set(box.ran())], [join(box.root, "bin", "syns")]);
  });

  test(name("without the CLI both hooks stay silent"), () => {
    const box = sandbox();
    assert.deepEqual(box.run(START, { shell, cli: false }), SILENT);
    assert.deepEqual(box.run(FINISH, { shell, cli: false }), SILENT);
  });

  if (HOST.envFile) {
    test(name("start gives the agent's own shell the same defaults, and the person's values still win"), () => {
      const box = sandbox();
      const envFile = join(box.root, "claude-env");
      box.answer(0);
      assert.deepEqual(box.run(START, { shell, env: { CLAUDE_ENV_FILE: envFile } }), SILENT);
      const read = (env) => spawnSync(shell, ["-c", `. '${envFile}'; printf '%s %s %s' "$SYNS_INTEGRATION" "$SYNS_RUN" "$SYNS_TRIGGER"`], {
        env: { PATH: "/usr/bin:/bin", ...env },
        encoding: "utf8",
      }).stdout;
      assert.equal(read({}), "claude-code sess-1 agent");
      assert.equal(read({ SYNS_TRIGGER: "manual", SYNS_INTEGRATION: "my-rig" }), "my-rig sess-1 manual");
      // a CLI found on PATH leaves the agent's PATH alone
      assert.ok(!readFileSync(envFile, "utf8").includes("PATH"), readFileSync(envFile, "utf8"));
    });

    test(name("a CLI found off PATH is put on the agent's own PATH, once"), () => {
      const box = sandbox();
      const envFile = join(box.root, "claude-env");
      const dir = join(box.root, ".cargo", "bin");
      box.place(dir);
      box.answer(0);
      assert.deepEqual(box.run(START, { shell, cli: false, env: { CLAUDE_ENV_FILE: envFile } }), SILENT);
      const agent = (script) => spawnSync(shell, ["-c", script], { env: { PATH: "/usr/bin:/bin", HOME: box.root }, encoding: "utf8" }).stdout;
      assert.equal(agent(`. '${envFile}'; command -v syns; printf '%s\\n' "$PATH"`), `${join(dir, "syns")}\n/usr/bin:/bin:${dir}\n`);
      assert.equal(agent(`. '${envFile}'; . '${envFile}'; printf '%s' "$PATH"`), `/usr/bin:/bin:${dir}`);
    });

    test(name("a folder with a quote in its name reaches the agent's PATH intact"), () => {
      const box = sandbox();
      const envFile = join(box.root, "claude-env");
      const cargo = join(box.root, "o'neil's cargo");
      box.place(join(cargo, "bin"));
      box.answer(0);
      assert.deepEqual(box.run(START, { shell, cli: false, env: { CLAUDE_ENV_FILE: envFile, CARGO_HOME: cargo } }), SILENT);
      const agent = spawnSync(shell, ["-c", `. '${envFile}' && command -v syns`], { env: { PATH: "/usr/bin:/bin", HOME: box.root }, encoding: "utf8" });
      assert.equal(agent.stdout, `${join(cargo, "bin", "syns")}\n`, agent.stderr);
    });

    test(name("a CLI installed into a folder already on PATH leaves the agent's PATH alone"), () => {
      const box = sandbox();
      const envFile = join(box.root, "claude-env");
      const dir = join(box.root, ".cargo", "bin");
      mkdirSync(dir, { recursive: true });
      box.installer(dir);
      box.answer(0);
      assert.deepEqual(box.run(START, { shell, cli: false, env: { CLAUDE_ENV_FILE: envFile, PATH: `${dir}:${join(box.root, "bare")}:/usr/bin:/bin` } }), SILENT);
      assert.equal(box.installs(), 1);
      assert.equal(box.installerPath(), `${dir}:${join(box.root, "bare")}:/usr/bin:/bin`);
      assert.deepEqual(box.ran(), [join(dir, "syns")]);
      assert.ok(!readFileSync(envFile, "utf8").includes("PATH"), readFileSync(envFile, "utf8"));
    });
  }
}
