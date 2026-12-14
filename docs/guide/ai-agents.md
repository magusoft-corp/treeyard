# AI agents

Treeyard is an MCP server, so AI agents such as Claude Code, Codex and Cursor can give each task its own workspace and stack without touching your checkout or your main stack.
This page shows how to set agents up and what they can and cannot do; the tools themselves are listed in the [MCP reference](/reference/mcp).

## What agents get

Through MCP, an agent can:

- list the registered projects and the workspaces of a project;
- plan a workspace (a dry run) and create one, with its own worktrees, branches, stack and port block;
- read a workspace's folders, branches, ports, URLs, environment variables and named commands;
- start and stop its stack;
- run its tests, its checks and the project's named commands, inside its own stack and against its own database;
- read its logs and its diff against each base;
- remove a workspace.

Everything runs on your computer; the MCP server talks to the agent over standard input and output (`ty mcp`), not over the network.

## Set agents up

```sh
npx ty agents              # which agents are installed and whether they can use Treeyard
npx ty agents add --all    # register Treeyard in every installed agent
```

Restart each agent afterwards so it loads the new server.

`ty agents` (the same as `ty agents ls`) prints one line per installed agent with its id, name and state:

| State | Meaning |
| --- | --- |
| Can use Treeyard | Set up with the copy of Treeyard you are running now. |
| Not set up | Installed, but without Treeyard. |
| Set up with another copy of Treeyard | Points at a different Treeyard, for example another project's. `ty agents add` switches it to this one. |
| Set up, but Treeyard or Node has moved since | The program it starts no longer exists; `ty agents add` updates it. |
| Can't read its settings | Its settings file doesn't parse; fix or remove the file, then try again. |

It ends with the command agents start and, when some agent still needs it, the command to set it up.
`ty agents ls --json` prints the same as JSON, including each agent's settings file.

To set up or remove only some agents, name them by id:

```sh
npx ty agents add claude-code codex
npx ty agents rm cursor
npx ty agents rm --all     # every agent Treeyard is set up in
```

`add` and `rm` also answer to `register` and `unregister`.
See the [CLI reference](/reference/cli#ty-agents) for every option.

## Supported agents

| Id | Agent | Settings file (Linux) |
| --- | --- | --- |
| `claude-code` | Claude Code | `~/.claude.json` |
| `claude-desktop` | Claude Desktop | `~/.config/Claude/claude_desktop_config.json` |
| `codex` | Codex | `~/.codex/config.toml` |
| `gemini` | Gemini CLI | `~/.gemini/settings.json` |
| `cursor` | Cursor | `~/.cursor/mcp.json` |
| `vscode` | VS Code | `~/.config/Code/User/mcp.json` |
| `vscode-insiders` | VS Code Insiders | `~/.config/Code - Insiders/User/mcp.json` |
| `copilot` | GitHub Copilot CLI | `~/.copilot/mcp-config.json` |
| `windsurf` | Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| `zed` | Zed | `~/.config/zed/settings.json` |
| `opencode` | opencode | `~/.config/opencode/opencode.json` (or `opencode.jsonc`) |
| `grok` | Grok CLI | `~/.grok/user-settings.json` |
| `qwen` | Qwen Code | `~/.qwen/settings.json` |
| `cline` | Cline | `~/.cline/data/settings/cline_mcp_settings.json` |
| `kiro` | Kiro | `~/.kiro/settings/mcp.json` |
| `lmstudio` | LM Studio | `~/.lmstudio/mcp.json` |

On macOS, Claude Desktop and VS Code keep their settings under `~/Library/Application Support/` instead of `~/.config/`; Zed uses `~/.config/zed` on both.
Treeyard follows the variables that move these folders: `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `QWEN_HOME`, `COPILOT_HOME`, `CLINE_DIR` and `XDG_CONFIG_HOME`.

Claude Code with several profiles, each started with its own `CLAUDE_CONFIG_DIR` (from direnv, a shell alias or another app), shows one row per profile, such as `claude-code@~/.claude-config/work`.
Treeyard finds a profile when `ty` runs with that variable set and, on Linux, when a running process of yours has it set, and remembers it in `agents.json`.
Set each profile up once; an agent started in a profile without Treeyard has no Treeyard tools.

An agent counts as installed when its settings folder exists or its program is on your `PATH`.

### Any other agent

Most agents that support MCP accept the usual `mcpServers` entry.
The AI agents view shows it with the exact paths of your machine, and `ty agents ls --json` prints the command; it looks like this:

```json
{
  "mcpServers": {
    "treeyard": {
      "command": "/usr/bin/node",
      "args": ["/home/you/.treeyard/current/node_modules/treeyard/dist/cli.js", "mcp"]
    }
  }
}
```

## The AI agents view

![The AI agents view with Claude Code and Codex set up](../images/agents.png)

In the web UI, **AI agents** in the sidebar does the same as `ty agents`:

- **Agents on this computer** lists each installed agent with its state and settings file, and **Set up**, **Update** or **Remove**.
  **Set up all** sets up every agent that needs it.
- **Manual setup** shows the MCP settings for any other agent, with **Copy**.
- **What agents can do** sums up the tools and limits.

When the UI finds an installed agent that isn't set up and that it hasn't offered before, **Needs attention** offers "Use Treeyard from …" with **Set up** and **Not now**.
Each agent is offered once; your answer is kept in `~/.treeyard/agents.json`.

The view isn't available in a [network session](/guide/network-access): agents are set up on the host only.

## How an agent picks the project

Every tool except `list_projects` takes an optional `project`: the folder of the project's main checkout or of any of its workspaces.
Without it, a tool uses:

1. the project of the agent's current folder, when that folder (or a folder above it) has a `treeyard.config.ts`;
2. otherwise the only registered project, when exactly one is registered.

Otherwise the tool fails and lists the registered projects, and the agent passes `project`.
Projects register when they create a workspace, with `ty project add` or **Add project…** in the UI, or when `ty ui` hands over to the machine service; see [Machine service](/guide/machine-service#projects).
`list_projects` returns the project of the current folder and every registered one.

## Limits

- **Trust stays with you.**
  An agent can't trust a project's hooks and compose files.
  In a project you haven't reviewed, or after they changed, `create_workspace` stops and asks the agent to have you run `ty trust`.
- **Removal is careful.**
  `remove_workspace` refuses while a repo has uncommitted changes, keeps every branch in git, and reports unpushed commits.
  Its description tells agents to remove only workspaces you asked them to remove or that they created for the task.
- **Git stays with you.**
  Agents edit files in the workspace's folders; Treeyard itself never commits, pushes or opens pull requests.
- **Not a sandbox.**
  A workspace separates an agent's data and ports from other tasks, not its privileges on your machine.
  See [Security](/concepts/security).

## Settings files and backups

Treeyard changes only its own `treeyard` entry in each agent's settings file:

- every other key, comment and the file's layout stay as they were;
- fields you added to the `treeyard` entry yourself (environment variables, timeouts) are kept;
- the file is written atomically (a temporary file, then a rename) and keeps its permissions; a symlinked file is written through the link;
- before the first change, the original is copied once to `<file>.treeyard-backup`;
- a file that doesn't parse is never written; the error says which line is wrong.

Codex's `config.toml` gets a `[mcp_servers.treeyard]` table.
When Treeyard's entry is written inline in a way it can't change safely, it tells you to change it by hand.

## Which copy of Treeyard agents run

The command written into an agent's settings is the first that applies:

1. **The desktop app's `ty`**, when you set agents up from the [desktop app](/guide/desktop-app) or its `ty` command: agents start `~/.treeyard/bin/ty mcp`.
2. **The machine service's current version**, when the [machine service](/guide/machine-service) is installed: agents start `~/.treeyard/current/…/dist/cli.js mcp`, so they follow its updates and rollbacks.
3. **The copy you ran `ty agents add` from**, for example the project's `node_modules/treeyard`.

The last two run with the Node.js that set them up; the desktop app's `ty` runs inside the app and needs no Node.js.
When Node is upgraded or that copy moves, the agent's entry points at a file that no longer exists.
The next start of `ty ui`, the machine service or the desktop app points every agent Treeyard set up at the current location; `ty agents add` does the same by hand.

## A sample session

You ask the agent to fix a bug from ticket SHOP-142.
A typical sequence of tool calls:

```text
plan_workspace    { key: "SHOP-142", title: "Round order totals", repos: [{ name: "api" }] }
                  → folder, branches feature/SHOP-142-round-order-totals, ports 20100–20199, no problems
create_workspace  { key: "SHOP-142", title: "Round order totals", repos: [{ name: "api" }] }
                  → root folder, repo folders, ports, URLs, environment, named commands
                  (the agent edits files under the returned root folder)
run_tests         { key: "SHOP-142", pattern: "checkout/totals.spec.ts" }
                  → ok: false, summary, the last 200 lines of output
get_logs          { key: "SHOP-142", service: "api", lines: 100 }
                  (the agent fixes the code)
run_checks        { key: "SHOP-142" }
                  → every check passed
get_diff          { key: "SHOP-142" }
                  → one diff per repo against its base
```

The agent then tells you the branch is ready.
You review the diff, commit and push; when the task is done, you or the agent call `remove_workspace`.

## Without MCP

An agent or script without MCP support can use the CLI.
`ty env <KEY> --json` prints everything about a workspace in one JSON object:

```sh
npx ty env SHOP-142 --json
```

| Field | Content |
| --- | --- |
| `key`, `title` | The workspace |
| `root` | The root worktree; edit files here |
| `repos` | The folder of each repo worktree |
| `branches` | The branch of the root and each repo |
| `stack`, `state` | The compose project name and its state |
| `ports` | Each port variable and its port |
| `urls` | The URL of each web service |
| `env` | The workspace's environment variables |
| `run` | The project's named commands, with whether each can run here |
| `commands` | Ready-made `test`, `check`, `logs`, `start` and `stop` commands for this workspace |

Then use `ty test`, `ty check`, `ty run`, `ty logs` and `ty rm` as a person would; see [Tests and commands](/guide/tests-and-commands) and the [CLI reference](/reference/cli).
Commands that would ask a question fail without a terminal and tell you which flag confirms, such as `--yes`.

## Start an agent inside a workspace

Separately from MCP, **Open agent here** in a workspace's **⋯** menu, or `ty agent <KEY>`, starts an agent in the workspace's root worktree, so that branch's agent instructions, skills and hooks load.
It runs `claude` unless `agent.run` in `treeyard.config.ts` names another command; see the [configuration reference](/reference/configuration).
