# syns-qwen-code-extension

A [Qwen Code](https://github.com/QwenLM/qwen-code) extension for the [Syns](https://syns.dev) multi-agent development platform.

## What it does

| Qwen Code event | Action |
|:--|:--|
| `SessionStart` | Install/authenticate Syns if needed, then `syns pull --if-repo` |
| `Stop` | `syns push --if-repo -m "<message>"` |

`Stop` fires once when Qwen is ready to conclude a response. An empty Syns working tree produces no commit.

## Install

```bash
qwen extensions install https://github.com/synsdev/syns-qwen-code-extension
```

Restart Qwen Code after command-line installation. On the next startup, the extension:

1. installs the Syns CLI from `https://install.syns.dev/install.sh` when `syns` is missing (macOS and Linux),
2. locates a newly installed binary by absolute path, so no shell restart is needed,
3. checks `syns whoami` and, when needed, starts `syns login`, which opens the browser and waits for device authorization,
4. pulls the current repository and pushes when each response completes.

Qwen Code extensions run with the user's permissions. Review the extension before installing it.

## Behavior contract

- Outside a Syns repository, pull and push are silent successful no-ops through `--if-repo`.
- Commands run in the hook event's current working directory; automatic pushes use the message `qwen code session`.
- Failures are reported as non-blocking system messages; they do not block or retry the agent.
- A push never starts installation or login. If startup setup did not succeed, it skips silently.
- Automatic installation supports macOS and Linux; Windows users must install `syns` separately.
- The extension adds no tools, commands, skills, context, plan sharing, telemetry, or shared adapter layer.

## Development

```bash
node --test test/*.test.mjs
```

## License

MIT. See [LICENSE](./LICENSE).
