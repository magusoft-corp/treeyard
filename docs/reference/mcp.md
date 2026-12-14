# MCP tools

Treeyard is an MCP server, so an AI agent can create a workspace for its task, run the tests there and remove it again.
This page lists how agents start the server, every tool with its parameters and result, and how errors and trust work.
To set agents up, see [AI agents](/guide/ai-agents).

## Starting the server

Agents start the server themselves with `ty mcp`; you don't run it by hand.
[`ty agents add`](/reference/cli#ty-agents-add) writes the entry that tells each agent how to start it.

```sh
ty mcp
```

- The transport is stdio: JSON-RPC 2.0, one message per line on stdin and stdout.
- stdout carries only the protocol; anything else Treeyard prints goes to stderr.
- The server stops when its input closes.
- Supported protocol versions are `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`.
  When the agent asks for another version, the server answers with `2025-11-25`.
- The server reports itself as `treeyard` (title `Treeyard`) with the Treeyard version, offers only tools (`listChanged: false`), and sends short usage instructions with `initialize`.

### Methods

| Method | Answer |
| --- | --- |
| `initialize` | Protocol version, capabilities, server info and instructions. |
| `ping` | An empty result. |
| `tools/list` | Every tool below with its title, description, input schema and annotations. |
| `tools/call` | Runs one tool. |
| `notifications/cancelled` | Cancels a running call with that `requestId`. |

Other notifications are ignored, and any other request gets error `-32601` (method not found).
A batch (a JSON array) gets one array of answers.
Tool calls run at the same time, so `ping` and cancellation are answered during a long call.

## Agent settings entry

Every agent gets an entry named `treeyard` in its own MCP settings file.
The command depends on how Treeyard is installed:

| Installed as | `command` | `args` |
| --- | --- | --- |
| [Desktop app](/guide/desktop-app) | `~/.treeyard/bin/ty` | `["mcp"]` |
| [Machine service](/guide/machine-service) | The Node.js that ran `ty agents add` | `["~/.treeyard/current/node_modules/treeyard/dist/cli.js", "mcp"]` |
| Project dev dependency | The Node.js that ran `ty agents add` | `["<project>/node_modules/treeyard/dist/cli.js", "mcp"]`, with symlinks resolved |

Paths are written in full, never with `~`.
The desktop app's command wins when it exists; otherwise the machine service's `current` version, so agents follow its updates; otherwise the copy that ran `ty agents add`.

This is the entry in Claude Code's `~/.claude.json` with the machine service installed:

```json
{
  "mcpServers": {
    "treeyard": {
      "type": "stdio",
      "command": "/usr/bin/node",
      "args": ["/home/you/.treeyard/current/node_modules/treeyard/dist/cli.js", "mcp"],
      "env": {}
    }
  }
}
```

Codex keeps it in TOML:

```toml
[mcp_servers.treeyard]
command = "/home/you/.treeyard/bin/ty"
args = ["mcp"]
```

::: details Settings file and entry shape of every agent
| Agent (id) | Settings file | Entry |
| --- | --- | --- |
| Claude Code (`claude-code`, and `claude-code@<folder>` per other profile) | `~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json`; `<folder>/.claude.json` for a profile | `mcpServers.treeyard` with `type: "stdio"`, `command`, `args`, `env: {}` |
| Claude Desktop (`claude-desktop`) | `Claude/claude_desktop_config.json` in the app settings folder | `mcpServers.treeyard` with `command`, `args` |
| Codex (`codex`) | `~/.codex/config.toml`, or `$CODEX_HOME/config.toml` | `[mcp_servers.treeyard]` with `command`, `args` |
| Gemini CLI (`gemini`) | `~/.gemini/settings.json` (under `$GEMINI_CLI_HOME` when set) | `mcpServers.treeyard` with `command`, `args` |
| Cursor (`cursor`) | `~/.cursor/mcp.json` | `mcpServers.treeyard` with `type: "stdio"`, `command`, `args` |
| VS Code (`vscode`) | `Code/User/mcp.json` in the app settings folder | `servers.treeyard` with `type: "stdio"`, `command`, `args` |
| VS Code Insiders (`vscode-insiders`) | `Code - Insiders/User/mcp.json` in the app settings folder | `servers.treeyard` with `type: "stdio"`, `command`, `args` |
| GitHub Copilot CLI (`copilot`) | `~/.copilot/mcp-config.json`, or under `$COPILOT_HOME` | `mcpServers.treeyard` with `type: "local"`, `command`, `args`, `tools: ["*"]` |
| Windsurf (`windsurf`) | `~/.codeium/windsurf/mcp_config.json` | `mcpServers.treeyard` with `command`, `args` |
| Zed (`zed`) | `~/.config/zed/settings.json` (Linux: under `$XDG_CONFIG_HOME`) | `context_servers.treeyard` with `command`, `args` |
| opencode (`opencode`) | `~/.config/opencode/opencode.json`, or `opencode.jsonc` when only that exists | `mcp.treeyard` with `type: "local"`, `command: [command, ...args]`, `enabled: true` |
| Grok CLI (`grok`) | `~/.grok/user-settings.json` | An element of `mcp.servers` with `id: "treeyard"`, `label`, `enabled`, `transport: "stdio"`, `command`, `args`, `env` |
| Qwen Code (`qwen`) | `~/.qwen/settings.json`, or under `$QWEN_HOME` | `mcpServers.treeyard` with `command`, `args` |
| Cline (`cline`) | `~/.cline/data/settings/cline_mcp_settings.json`, or under `$CLINE_DIR` | `mcpServers.treeyard` with `type: "stdio"`, `command`, `args`, `disabled: false`, `autoApprove: []` |
| Kiro (`kiro`) | `~/.kiro/settings/mcp.json` | `mcpServers.treeyard` with `command`, `args`, `disabled: false` |
| LM Studio (`lmstudio`) | `~/.lmstudio/mcp.json` | `mcpServers.treeyard` with `command`, `args` |

The app settings folder is `~/Library/Application Support` on macOS and `~/.config` (or `$XDG_CONFIG_HOME`) on Linux.
:::

Treeyard changes only its own entry and keeps every other key, comment and the layout of the file.
Fields you add to the entry yourself, such as `env` values or timeouts, stay when Treeyard updates it.
[Files and settings](/reference/files#agent-settings-files) describes the backup it makes.

For an agent Treeyard doesn't know, add the same `command` and `args` to its MCP settings; `ty agents ls --json` prints them.

## Which project a tool acts on

Every tool except `list_projects` takes an optional `project` parameter and resolves the project in this order:

1. `project`, a folder path: the project's main checkout or any of its workspaces.
2. The folder the agent started `ty mcp` in, when it is inside a project with a `treeyard.config.ts`, including any of its workspaces.
3. The only registered project, when exactly one is registered.

Otherwise the tool fails and lists the registered projects to choose from.
[`list_projects`](#list-projects) shows what is available.

A `key` is cleaned up as on the command line: a ticket key is upper-cased, and a pasted ticket URL or branch name gives its ticket key.
See [Workspace keys](/reference/cli#workspace-keys).

## Results and errors

A tool returns its result as JSON in one text content block, with `isError: false`.

A tool that fails returns `isError: true` and the error message as text, so the agent can read and act on it.
When `create_workspace` or `remove_workspace` fails, the message ends with the last lines of the step log.
Protocol errors use JSON-RPC error codes:

| Code | When |
| --- | --- |
| `-32700` | A line isn't valid JSON. |
| `-32600` | A message isn't a JSON-RPC request, or a batch is empty. |
| `-32601` | Unknown method. |
| `-32602` | Unknown tool name. |

Tools that run commands return at most the last 200 lines of output in `output`, with `truncated: true` when lines were dropped.

### Trust

Treeyard never trusts a project's hooks, compose files or templates on an agent's behalf.
`create_workspace` refuses when they aren't trusted and asks the developer to run [`ty trust`](/reference/cli#ty-trust) in the project.
Tools that run project code, such as `start_stack`, `run_tests` or `run_command`, fail the same way when a workspace's branch changed those files since they were trusted.
[Security](/concepts/security) explains why.

### Cancellation

When the agent sends `notifications/cancelled` for a running call, Treeyard stops it.
`create_workspace` stops before its next step and keeps what it finished, as a failed create; `run_tests`, `run_checks` and `run_command` stop the command, inside the container too; `get_logs` stops reading.

## Tools

| Tool | Changes something | Annotations |
| --- | --- | --- |
| [`list_projects`](#list-projects) | No | read-only |
| [`list_workspaces`](#list-workspaces) | No | read-only |
| [`get_workspace`](#get-workspace) | No | read-only |
| [`plan_workspace`](#plan-workspace) | No | read-only |
| [`create_workspace`](#create-workspace) | Yes | not destructive |
| [`start_stack`](#start-stack) | Yes | not destructive, idempotent |
| [`stop_stack`](#stop-stack) | Yes | not destructive, idempotent |
| [`run_tests`](#run-tests) | Yes | not destructive |
| [`run_checks`](#run-checks) | Yes | not destructive |
| [`run_command`](#run-command) | Yes | not destructive |
| [`get_logs`](#get-logs) | No | read-only |
| [`get_diff`](#get-diff) | No | read-only |
| [`remove_workspace`](#remove-workspace) | Yes | destructive |

Every tool is marked as closed-world (`openWorldHint: false`).

### list_projects

Lists the Treeyard projects registered on this machine and the project of the current folder.
It takes no parameters.

Returns:

| Field | Value |
| --- | --- |
| `current` | `{ name, root }` of the project of the folder the agent runs in, or `null`. |
| `registered` | The registered projects: `id`, `root`, `name` and `addedAt`. |

### list_workspaces

Lists the workspaces of a project: key, title, stack state, branches and folder.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns `{ project, workspaces }`, where `workspaces` has the same objects as [`ty ls --json`](/reference/cli#ty-ls), without ahead/behind counts and changes.
Each has the `key`, `title`, `path`, `state` (`running`, `busy`, `stopped`, `none`, `creating`, `failed` or `removing`), `stack`, port `block`, `root` and `repos` with their branches, `services` with their ports, and `lastTest`.

### get_workspace

Returns everything an agent needs to work in one workspace.
Edit the task's files under its `root` folder.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key, e.g. `SHOP-142`. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns the same object as [`ty env <key> --json`](/reference/cli#ty-env):

| Field | Value |
| --- | --- |
| `key`, `title` | The workspace's key and title. |
| `root` | Absolute path of the root worktree. |
| `repos` | Repo name → absolute path of its worktree. |
| `branches` | Repo name (and `root`) → branch, or `(detached)`. |
| `stack`, `state` | Compose project name and stack state. |
| `ports` | Port variable → port. |
| `urls` | Service name → `http://127.0.0.1:<port>` for services with an `http` port. |
| `env` | The [workspace variables](/reference/environment#workspace-variables), without `COMPOSE_FILE`. |
| `run` | The named commands: `name`, `description`, `steps`, `available`, `reason` when not available, and the `ty run` command line. |
| `commands` | The `ty` command lines for `test`, `check`, `logs`, `start` and `stop`. |

### plan_workspace

A dry run of [`create_workspace`](#create-workspace): the folder, branches, services and ports it would use, and anything that blocks it.
It changes nothing.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `title` | string | No | Short title, used in the default branch name. |
| `repos` | array of repo choices | No | Repos to include. |
| `root` | repo choice without `name` | No | Branch choice for the root repo. |
| `optional` | array of strings | No | Optional compose services to turn on. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

A repo choice is an object:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string | Yes (not for `root`) | Repo name from `repos` in the config. |
| `branch` | string | No | Branch to check out or create. Default: `feature/<key>-<title>`. |
| `base` | string | No | Base branch for a new branch. Default: the repo's `base`. |
| `detached` | boolean | No | Check out detached, to review a branch that is already checked out elsewhere. |

These follow the same rules as [repo arguments](/reference/cli#repo-arguments) of `ty add`.

Returns the plan:

| Field | Value |
| --- | --- |
| `key`, `title` | The cleaned-up key and the title. |
| `folder` | Folder the root worktree would get. |
| `stack` | Compose project name. |
| `slot`, `block` | Port slot and block (`lo`, `hi`), or `null` without ports. |
| `root`, `repos` | Each repo's `name`, `path`, `branch`, `base`, `detached`, a `describe` text and an `error` when the branch can't be used. |
| `services`, `hostServices` | Services that would run in Docker and on the host. |
| `steps` | The create steps, in order. |
| `problems` | Everything that blocks the create; empty when it can go ahead. |
| `trusted` | Whether the hooks, compose files and templates at the ref the root checks out are trusted. |
| `memoryNeeded` | Docker memory the stack needs, in GB. |

### create_workspace

Creates a workspace for a task: a worktree of the root repo and of each chosen repo, on new branches, with its own stack on its own port block.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `title` | string | No | Short title, used in the default branch name. |
| `repos` | array of repo choices | No | Repos to include; see [`plan_workspace`](#plan-workspace). |
| `root` | repo choice without `name` | No | Branch choice for the root repo. |
| `optional` | array of strings | No | Optional compose services to turn on. |
| `start` | boolean | No | Start the stack. Default `true`. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Every service runs in Docker, the workspace gets a port block, and caches follow the project's `cache` setting.
To choose otherwise, use [`ty add`](/reference/cli#ty-add) or [`ty set`](/reference/cli#ty-set).

It fails without changing anything when the project isn't trusted or the plan has problems.
On success it returns the same object as [`get_workspace`](#get-workspace).

::: warning A failed create is kept
When a step fails, the tool returns the error and the finished steps stay: the workspace shows as Create failed.
Continue it with `ty add <key> --resume` or undo it with `ty add <key> --rollback`, or use Retry or Roll back in the [web UI](/guide/web-ui).
:::

### start_stack

Starts the workspace's Docker Compose stack and host services, or restarts them.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns `{ started, output, truncated }`, where `started` lists the services that started.
Like [`ty start`](/reference/cli#ty-start), it refuses when [`limits.maxRunning`](/reference/configuration) stacks already run.

### stop_stack

Stops the workspace's stack and host services; its volumes and port block stay.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns `{ stopped: true, output, truncated }`.

### run_tests

Runs the project's `test` command in the workspace, against its own stack, and records the result as [`ty test`](/reference/cli#ty-test) does.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `pattern` | string | No | Test file or name pattern, passed to the test command as its last argument. Empty runs everything. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns `{ ok, code, summary, output, truncated }`: whether the tests passed, the exit code, a one-line summary such as the number of passed and failed tests, and the end of the output.

### run_checks

Runs the compose check and every configured check of the root and the workspace's repos, in order, as [`ty check`](/reference/cli#ty-check) does.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns `{ ok, results, output, truncated }`, where each result has the `repo`, the check `name`, `ok` and its duration in `ms`.

### run_command

Runs one of the project's named [`commands`](/reference/configuration) in the workspace, such as `migrate` or `seed`, as [`ty run`](/reference/cli#ty-run) does.
`get_workspace` lists them under `run`.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `name` | string | Yes | Command name. |
| `args` | array of strings | No | Extra arguments, passed to the command's last step. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns `{ ok, code, output, truncated }`, plus `summary` for the `test` command.

### get_logs

Returns the latest log lines of the stack, or of one service.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `service` | string | No | Service name. Default: every service. A service that runs on the host returns its process output. |
| `lines` | integer, 1 to 2000 | No | How many lines. Default `200`. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns `{ output }`.

### get_diff

Returns the changes of the workspace against each repo's base, as [`ty diff`](/reference/cli#ty-diff) does: commits since the merge base plus uncommitted changes, untracked files included.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `stat` | boolean | No | Only a summary of changed files. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

Returns one entry per repo: `{ repo, base, patch }`.

### remove_workspace

Removes the workspace: its stack and volumes, its worktrees and its port block, as [`ty rm`](/reference/cli#ty-rm) does without asking.
Its description tells the agent to remove only a workspace the developer asked it to remove or that it created for the task.

| Parameter | Type | Required | Meaning |
| --- | --- | --- | --- |
| `key` | string | Yes | Workspace key. |
| `project` | string | No | See [Which project a tool acts on](#which-project-a-tool-acts-on). |

It refuses while any repo has uncommitted changes and lists them.
An unfinished removal continues where it stopped.
Branches stay in git.

Returns `{ removed, unpushed, note }`, where `unpushed` lists the repos with commits that were never pushed and how many.

## Example session

A typical task, as an agent runs it:

1. `get_workspace` or `list_workspaces`, to see whether the task already has a workspace.
2. `plan_workspace` with the key, title and repos, to check for problems.
3. `create_workspace`, then edit files under the returned `root`.
4. `run_tests` with a pattern while working, `run_checks` before finishing, `get_logs` when something fails.
5. `get_diff` to review the change, then `remove_workspace` when the developer agrees.
