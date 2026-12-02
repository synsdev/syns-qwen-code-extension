# syns-qwen-code-extension

A [Qwen Code](https://github.com/QwenLM/qwen-code) extension for the [Syns](https://syns.dev) multi-agent development platform.

## What it does

| Qwen Code event | Action |
|:--|:--|
| `SessionStart` | Installs `syns` if it is missing, then `syns pull --if-repo` |
| `Stop` | `syns sync --if-repo` — brings in the repository head and publishes everything written in the folder |

`Stop` fires once when Qwen is ready to conclude a response. A response that changed nothing publishes nothing.

Each hook is one command line in `hooks/hooks.json`, with no script behind it. It runs the command a person would run, and only turns the CLI's exit code into Qwen Code's hook answer:

| `syns` exits | `SessionStart` | `Stop` |
|:--|:--|:--|
| `0`: synced, no changes, or not a Syns folder | in a Syns folder, one line naming `syns guide`, added to the session context by current Qwen Code (older releases drop it); elsewhere nothing | nothing |
| `4`: resolution required | the CLI's instruction, then the line naming `syns guide`, added to the session context by current Qwen Code (older releases drop it) | exit `2`: Qwen is sent back with the CLI's instruction |
| anything else: a credential or permission failure, an unreachable server, a validation failure, attention required | a warning with the CLI's own line | a warning with the CLI's own line; Qwen is not continued |

Nothing publishes past a moved head until the agent runs `syns resolution continue`. `Stop` sends Qwen back once per turn. If Qwen stops again in the same turn with the resolution unfinished, the hook warns you instead, and your next prompt starts over. Qwen Code 0.23.3 reports every stop as one a hook already sent back, so on that release the hook only warns; Qwen Code's main branch reports it correctly.

## Install

```bash
qwen extensions install https://github.com/synsdev/syns-qwen-code-extension --consent
```

Restart Qwen Code after command-line installation, and sign in once with `syns login`. The extension does not sign in for you. Until you do, each response warns that authentication is required.

`--consent` accepts Qwen Code's install question up front, so the line also runs where no one can answer it, such as an agent's shell. Qwen Code extensions run with the user's permissions. Review the extension before installing it.

## Provenance

Every publication records who published it. The hooks set `SYNS_INTEGRATION=qwen-code`, `SYNS_RUN` (the session id) and `SYNS_TRIGGER` (`start` or `finish`). Each is only a default: a value you set in your environment always wins. `SYNS_TASK`, if you set it, is sent alongside.

## Requirements

- Syns CLI 0.3.0 or newer (`syns upgrade`).
- macOS and Linux. The hook lines are POSIX shell.
- The hooks find `syns` on your `PATH`, else where the installer puts it: `$SYNS_INSTALL_DIR/bin`, `$CARGO_HOME/bin` (or `~/.cargo/bin`), then `~/.local/bin`. So a session started from a shell opened before the install still pulls and syncs. Qwen Code gives hooks no way to change the agent's own `PATH`: there, `syns` works once Qwen Code starts from a shell opened after the install.

## Behavior contract

- Outside a Syns repository both hooks are silent successful no-ops.
- A successful pull or sync prints nothing but, in a Syns folder, one line naming `syns guide` (session start only, and only where the CLI has that command).
- Only a resolution continues the agent; every other failure is a warning.
- Commands run in the hook event's working directory.
- `SYNS_PUSH_MESSAGE` is no longer read: `syns sync` takes no commit message.
- The extension adds no tools, commands, skills, context files, telemetry or adapter layer.

## Development

```bash
node --test "test/*.test.mjs"
```

The tests run each hook line through every POSIX shell on the machine against a stand-in `syns`.

## License

MIT. See [LICENSE](./LICENSE).
