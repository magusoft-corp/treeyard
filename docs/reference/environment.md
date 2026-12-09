# Environment variables

The variables every workspace gets, where each one is available, how `{{VAR}}` is filled in, and the environment variables that configure Treeyard itself.
For how ports are assigned, see [Services and ports](/guide/services-and-ports).

## Workspace variables

Treeyard computes one environment per workspace from its key, folders, port block and images.
`ty env <KEY>` prints it, and `ty env <KEY> --json` returns it under `env`.

| Variable | Value | Example |
| --- | --- | --- |
| `TY_KEY` | Workspace key. | `SHOP-142` |
| `TY_PROJECT` | Project `name` from the config. | `shop` |
| `TY_STACK` | Compose project name of the stack: `ty-<name>-<key>`, lower-cased, with characters other than letters, digits, `_` and `-` turned into `-`. | `ty-shop-shop-142` |
| `TY_ROOT` | Absolute path of the root worktree. | `/home/you/src/treeyard/shop/SHOP-142` |
| `TY_MAIN_ROOT` | Absolute path of the main checkout. | `/home/you/src/shop` |
| `TY_REPO_<NAME>` | Absolute path of each repo worktree in the workspace. `<NAME>` is the repo name upper-cased, with characters other than letters and digits turned into `_`. | `TY_REPO_API=/home/you/src/treeyard/shop/SHOP-142/services/api` |
| `TY_PORT_LO`, `TY_PORT_HI` | First and last port of the workspace's block. | `20100`, `20199` |
| Port variables | One per entry of `compose.services.*.ports`: the block's first port plus the offset, or the port it was moved to. | `API_PORT=20101` |
| Image variables | One per entry of `images`, named by its `env`: the image tag the workspace uses. | `API_IMAGE=treeyard/shop-api:4f1c9a0b2e7d1c3a` |
| `TY_NO_CACHE` | `1` when caches are off for this workspace, else empty. | `1` |
| `COMPOSE_PROJECT_NAME` | Same as `TY_STACK`, so `docker compose` finds the stack. | `ty-shop-shop-142` |
| `COMPOSE_FILE` | The project's compose files as absolute paths in the root worktree, then Treeyard's override file, joined with `:`. Only when the config has `compose`. | `…/SHOP-142/docker-compose.treeyard.yml:/home/you/.treeyard/stacks/ty-shop-shop-142/treeyard.override.yml` |

Some values depend on the workspace:

- `TY_REPO_<NAME>` exists only for repos that are part of the workspace.
- An internal-only workspace (`--no-ports`) has no `TY_PORT_LO` or `TY_PORT_HI`, and every port variable is `0`.
- A port moved with `ty set --port` or because another process held it keeps its new value until it is moved again.
- Before an image is built, its variable holds `treeyard/<name>-<image>:unbuilt`.
  With caches off, the tag carries the lower-cased workspace key: `treeyard/<name>-<image>:<key>-<hash>`.

## Where variables are available

| Place | What it sees |
| --- | --- |
| Compose files | Every workspace variable plus the environment Treeyard runs in, for `${VAR}` interpolation. |
| Templates in `files` | Every workspace variable, as `{{VAR}}`. Nothing from your shell. |
| `run` arguments of commands, checks, hooks and tests | Every workspace variable plus the step's own `env`, as `{{VAR}}`. |
| Commands, checks, hooks and tests that run on the host | Your environment plus every workspace variable plus the step's `env`, as process environment. |
| Commands, checks, hooks and tests that run in a `service` | Only the container's own environment from the compose file, plus the step's `env`. |
| Services that run on the host | Your environment plus every workspace variable plus the service's `host.env`. |
| `host.run` arguments and `host.env` values | Every workspace variable, as `{{VAR}}`. |
| `terminal.run` arguments | Every workspace variable, as `{{VAR}}`. |
| `ty env`, `get_workspace` | Every workspace variable except `COMPOSE_FILE`. |

::: warning Commands in a container
A step with `service` runs through `docker compose exec`, so the workspace variables don't reach the process inside the container.
Pass what it needs through the compose file's `environment:` (for example `TY_KEY: ${TY_KEY}`), through the step's `env`, or as `{{VAR}}` in its arguments.
:::

The step's `env` values are passed as they are; `{{VAR}}` is not filled in there.
`debug[].port` names a port variable rather than using `{{VAR}}`, and `tracker` uses `{key}` with single braces.

## `{{VAR}}` substitution {#var-substitution}

Templates, `run` arguments, `host.run` arguments, `host.env` values and `terminal.run` arguments use `{{VAR}}`, because Treeyard runs commands as argument lists and no shell expands `$VAR`.

- A name starts with a letter or `_`, followed by letters, digits or `_`.
- Spaces inside the braces are allowed: `{{ API_PORT }}` works.
- An unknown name is an error that names the file or setting and every unknown variable; nothing is written or run.
- There is no escaping and no default value.

```text
# config/local.env.tpl
API_URL=http://127.0.0.1:{{API_PORT}}
REDIS_URL=redis://127.0.0.1:{{CACHE_PORT}}
```

```ts
commands: {
  visits: { repo: 'web', run: ['curl', 'http://127.0.0.1:{{WEB_PORT}}/api/visits'] },
},
```

Compose files use Docker Compose's own `${VAR}` syntax instead; see [Compose file rules](/reference/compose-file).

## Variables that configure Treeyard

These variables change how Treeyard itself behaves.

| Variable | Effect |
| --- | --- |
| `TREEYARD_HOME` | Folder for Treeyard's state instead of `~/.treeyard`. The machine service's unit file sets it to the folder that was in use when you ran `ty service install`. See [Files and settings](/reference/files). |
| `TREEYARD_UPDATE_FROM` | A package file (from `npm pack`) to take updates from instead of the npm registry. Wins over [`updateFrom`](/reference/files#config-json) in `config.json`. Ignored by the desktop app. |
| `NO_COLOR` | Turns off colored output of `ty`. |

The desktop app and its `ty` command set these for themselves:

| Variable | Effect |
| --- | --- |
| `TREEYARD_DESKTOP` | Set to `1` by the desktop app and its `ty` command. Commands shown to you read `ty …` instead of `npx ty …`, update checks ask GitHub releases, and `TREEYARD_UPDATE_FROM` and `updateFrom` are ignored. |
| `TREEYARD_TY` | Path of the desktop app's `ty` command (`~/.treeyard/bin/ty`). When it exists, `ty agents add` registers it as the command agents start. |

For trying the desktop app's over-the-air update:

| Variable | Effect |
| --- | --- |
| `TREEYARD_UPDATE_FEED` | URL of a folder with `latest-linux.yml` or `latest-mac.yml` and the files they name, as `electron-builder` writes them. A packaged desktop app started with it takes its updates from there instead of GitHub releases. |

For tests and sandboxes:

| Variable | Effect |
| --- | --- |
| `TREEYARD_SERVICE_DIR` | Folder for the machine service's unit file instead of `~/.config/systemd/user` or `~/Library/LaunchAgents`. When set, Treeyard doesn't call systemd or launchd. |
| `TREEYARD_AGENTS_HOME` | A stand-in home folder for AI agent settings files; the agent variables below are then ignored, so real agent settings stay untouched. |

Treeyard also reads these variables, which belong to other tools:

| Variable | Used for |
| --- | --- |
| `HOME` | Where agent settings files live. |
| `PATH` | Finding `docker`, `git`, `gh`, `code`, terminals and installed agents. The machine service's unit file keeps the `PATH` of `ty service install`. |
| `XDG_CONFIG_HOME` | Where Claude Desktop, VS Code and Zed keep their settings on Linux, and opencode on both systems. |
| `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `QWEN_HOME`, `COPILOT_HOME`, `CLINE_DIR` | Where Claude Code, Codex, Gemini CLI, Qwen Code, GitHub Copilot CLI and Cline keep their settings. |
| `SHELL` | The desktop app reads your login shell's `PATH` at start, so it finds Homebrew, nvm and `~/.local/bin`. |
| `APPIMAGE` | Set by the AppImage runtime; the desktop app's `ty` command uses it to find the app. |
