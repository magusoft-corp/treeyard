# Command line

Every command of `ty`, with its arguments, options, defaults and exit codes.
For the tasks these commands serve, start with [Workspaces](/guide/workspaces) and [Tests and commands](/guide/tests-and-commands).

## Running ty

In a project that installs Treeyard as a dev dependency, run `ty` through the package manager: `npx ty …`, `pnpm ty …`, `yarn ty …` or `bunx ty …`.
The [desktop app](/guide/desktop-app) brings its own `ty` command, written to `~/.treeyard/bin/ty`.
The examples on this page write plain `ty`.

Most commands act on the project of the current folder.
Treeyard walks up from the current folder to the nearest `treeyard.config.ts` (or `.mts`, `.js`, `.mjs`), and from inside a workspace it finds the main checkout, so every command also works from a workspace folder.

These commands work outside a project: `ty init`, `ty doctor`, `ty update`, `ty prune`, `ty mcp`, `ty agents`, `ty service`, `ty project add <path>`, `ty project ls`, `ty project rm` and `ty ui --machine`.

## Global options

| Option | Meaning |
| --- | --- |
| `-V`, `--version` | Print the Treeyard version and exit. |
| `-h`, `--help` | Print help for `ty` or for one command, e.g. `ty add --help`. |
| `--cwd <dir>` | Run as if started in `<dir>`. Hidden from the help; Treeyard uses it to run another version against a project. |

`ty help <command>` prints the same help as `ty <command> --help`.
Output is colored on a terminal; set `NO_COLOR` to turn colors off.

## Exit codes

| Code | When |
| --- | --- |
| `0` | The command succeeded. |
| `1` | The command failed, a check failed, or you answered no to a confirmation. |
| `3` | The project's hooks, compose files or templates aren't trusted yet, and nothing ran. Run [`ty trust`](#ty-trust). |

`ty test`, `ty run`, `ty logs` and `ty agent` exit with the exit code of the command they ran.

## Keys, branches and repos

### Workspace keys

A key names a workspace, its folder and its stack.
By default it is a ticket key such as `SHOP-142` or a lowercase slug such as `fix-login`; a project can set its own pattern in [`workspaces.keyPattern`](/reference/configuration).

Every command that takes a `<key>` cleans it up first:

- A ticket key is upper-cased: `shop-142` becomes `SHOP-142`.
- A pasted ticket URL or branch name gives its last ticket key: `https://tracker.example.com/browse/SHOP-142` and `feature/shop-142-round-totals` both become `SHOP-142`.
- Anything else is used as it is.

A key can't contain `/`, `\` or `..`, since it names a folder.

### Repo arguments

`ty add` and `ty add-repo` take repos as `<repo>=<branch>[@<base>|@detached]`, where `<repo>` is a name from [`repos`](/reference/configuration) or `root` for the root repo.

| Argument | Result |
| --- | --- |
| `api` | The default branch `feature/<KEY>-<title>`, created from the repo's base when it doesn't exist. |
| `api=feature/SHOP-1` | That branch. |
| `api=@release` | The default branch, created from `release` instead of the repo's base. |
| `api=feature/SHOP-1@release` | That branch, created from `release` when it doesn't exist. |
| `api=@detached` | Detached at the repo's base. |
| `api=feature/SHOP-1@detached` | Detached at that branch. |
| `root=feature/SHOP-1` | The root worktree on that branch. Without a `root=` argument the root gets the default branch. |

The default branch is `feature/<KEY>`, followed by a dash and the first four words of the title as a slug when there is a title.
A leading `refs/heads/` or `origin/` is dropped from a branch name.
Detached checkouts start at `origin/<ref>` when origin has it, else at the local ref.

A branch that exists locally is checked out as it is.
A branch that exists only on origin is created and tracks `origin/<branch>`.
Any other branch is created from the base, without tracking.
Git won't check out a branch that is already checked out elsewhere, so check out someone else's branch with `@detached`, or use [`ty review`](#ty-review).

## Workspaces

### ty init

```sh
ty init
```

Writes a starter `treeyard.config.ts` in the current folder, with the folder's name as the project `name` and `main` as the base.
Fails when a config file already exists.
Describe your repos and services, then run [`ty doctor`](#ty-doctor); [Setting up a project](/guide/setting-up-a-project) walks through it.

### ty add

```sh
ty add [key] [repos...] [options]
```

Creates a workspace: a worktree of the root repo, a worktree of each named repo, a port block and the stack.
It prints the plan (folder, branches, services, ports, memory), then runs each step and prints the URLs of the services and the `cd` line for the root worktree.
Before anything runs, Treeyard shows the hooks, compose files and templates at the ref the workspace checks out and asks you to trust them when they are new or changed.

| Argument | Meaning |
| --- | --- |
| `[key]` | Ticket key or slug; a pasted URL or branch name works too. See [Workspace keys](#workspace-keys). Left out, a free key is derived from `--title`, or `review-<base>` when the root is detached, e.g. `ty add root=develop@detached` creates `review-develop` checked out at `develop` without a branch. Without a key, name repos as `api=` so the first is not read as the key. |
| `[repos...]` | `root=<branch>` and `<repo>=<branch>[@<base>\|@detached]`. See [Repo arguments](#repo-arguments). The stack runs the services of the chosen repos; with only the root, no stack starts unless you turn on an optional service. |

| Option | Meaning | Default |
| --- | --- | --- |
| `-t, --title <title>` | Title shown in the UI, also used in the default branch name. | The key |
| `--run <service=runtime...>` | Where a service runs: `docker`, `host` or `off`. Takes several values or a comma-separated list, and can repeat. | `docker` for every service |
| `--with <services...>` | Optional services to turn on. Takes several values or a comma-separated list. | None |
| `--no-ports` | Internal only: no port block and no host ports. | Ports on |
| `--no-cache` | Build images for this workspace only, instead of sharing cached images and snapshots. | The config's `cache`, else on |
| `--no-start` | Create the worktrees and config without starting the stack. | Start |
| `--resume` | Continue an unfinished create of `<key>`. | |
| `--rollback` | Undo an unfinished create of `<key>`. | |
| `--keep` | On failure, keep the finished steps instead of rolling back. | Roll back |
| `--trust` | Trust the project's hooks, compose files and templates without asking. | Ask |
| `--dry-run` | Show the plan and its steps without changing anything. | |
| `-v, --verbose` | Print the output of every command. | |

::: warning Options that take several values
`--run` and `--with` take every following argument up to the next option.
Put them after the repo arguments, or the repos are read as their values.
:::

When a step fails on a terminal, `ty add` asks whether to retry the step, roll back or keep the finished steps.
Without a terminal it rolls back, unless you pass `--keep`, and keeps the log; the UI and `ty ls` show the failure until you dismiss it.
A kept create continues with `ty add <key> --resume` or is undone with `ty add <key> --rollback`.
The create fails before it starts when the key is taken, a branch is checked out elsewhere, a repo has no checkout in the main project, or Docker isn't running and the stack would start.
It warns when the stack needs more Docker memory than is free.

```sh
ty add SHOP-142 api web --title "Round order totals"
ty add SHOP-150 api=feature/SHOP-150@release --no-start
ty add fix-login web --run api=host --with worker
```

### ty add-repo

```sh
ty add-repo <key> <repo>
```

Adds a repo worktree to an existing workspace.
`<repo>` takes the same form as in [`ty add`](#repo-arguments), e.g. `api=feature/SHOP-142`.
The repo's services start with the next [`ty start`](#ty-start).

```sh
ty add-repo SHOP-142 web
```

### ty ls

```sh
ty ls [--json] [--git]
```

Lists the project's workspaces with their key, state, port block, branches, last test result and title.
The state is one of Running, Working, Stopped, No stack, Create failed, Removal unfinished or Creating.

| Option | Meaning |
| --- | --- |
| `--json` | Print JSON, including ahead/behind counts and changes. |
| `--git` | Include ahead/behind counts and changes; slower. |

### ty status

```sh
ty status <key> [--json]
```

Shows one workspace: its state, stack name, port block and folder; each repo's branch, commits ahead of and behind its base, and changed files; each service with where it runs, its state and its ports; and an unfinished create or removal.

| Option | Meaning |
| --- | --- |
| `--json` | Print JSON. |

### ty env

```sh
ty env <key> [--json]
```

Prints the workspace's environment as `NAME=value` lines, for scripts.
With `--json` it prints the folders, branches, stack state, ports, URLs, environment, named commands and the `ty` commands for test, check, logs, start and stop, the same object the MCP tool [`get_workspace`](/reference/mcp#get-workspace) returns.
[Environment variables](/reference/environment) lists every variable.

```sh
ty env SHOP-142 --json
```

### ty start

```sh
ty start <key> [options]
```

Starts the workspace's stack, or brings a running one up to date with the workspace's settings, then prints the URLs of its services.
Treeyard builds or reuses images, fills the config templates, checks the compose config, moves a port that another process holds to a free port in the block, starts the services and the host services, stops services no longer selected, and runs the `postStart` hooks.
It asks you to trust changed hooks and compose files first.

| Option | Meaning |
| --- | --- |
| `--no-cache` | Build images for this workspace only, from now on. |
| `--cache` | Reuse shared images again. |
| `--force` | Start even when [`limits.maxRunning`](/reference/configuration) stacks already run. |
| `--trust` | Trust changed hooks and compose files without asking. |
| `-v, --verbose` | Print the output of every command. |

### ty stop

```sh
ty stop <key>
```

Stops the stack and the workspace's host services.
Volumes and the port block are kept.

### ty fetch

```sh
ty fetch <key>
```

Fetches origin for every repo of the workspace and shows how many commits each one is behind its base.
It changes no branch; rebase when you are ready.

### ty set

```sh
ty set <key> <service> [--run <runtime>] [--port <ENV=port>]
```

Changes where a service runs or which host port it uses.
Pass at least one of the options; changes apply on the next [`ty start`](#ty-start).

| Option | Meaning |
| --- | --- |
| `--run <runtime>` | `docker`, `host` (Treeyard runs the service's `host` command on your machine; only for services that have one) or `off`. |
| `--port <ENV=port>` | Move a port variable to another port inside the workspace's block, e.g. `API_PORT=20150`. Fails when the port is outside the block, used by another variable or held by another process. |

```sh
ty set SHOP-142 api --run host
ty set SHOP-142 api --port API_PORT=20150
```

### ty rm

```sh
ty rm <key> [--resume] [-y] [-v]
```

Removes a workspace in this order: the `preRemove` hooks, the stack and its volumes, the repo worktrees, the root worktree, then the port block.
A failing or untrusted `preRemove` hook doesn't stop the removal.
It shows the plan and asks for confirmation.
It refuses while any repo has uncommitted changes (submodule pointers in the root are ignored) and warns about unpushed commits.
Branches stay in git; only the folders, stack and volumes go.

| Option | Meaning |
| --- | --- |
| `--resume` | Continue an unfinished removal. An unfinished removal also continues without it. |
| `-y, --yes` | Don't ask for confirmation. Required without a terminal. |
| `-v, --verbose` | Print the output of every command. |

When a step fails, the finished steps are saved and `ty rm <key> --resume` continues.

## Pull requests

### ty review

```sh
ty review <pr-or-branch> [repos...] [options]
```

Creates a workspace from a pull request or a branch.
Treeyard fetches the branch, finds every repo that has it and checks it out there; repos without it are left out, and a root without it stays detached at its base.
A branch that is already checked out elsewhere, such as in the main checkout, is checked out detached, at what origin has.
A pull request from a fork is checked out detached at its head.
[Reviewing pull requests](/guide/reviewing-pull-requests) explains the workflow.

| Argument | Meaning |
| --- | --- |
| `<pr-or-branch>` | A pull request link (`https://github.com/owner/repo/pull/12`), a branch link (`…/tree/<branch>`), `#12` (a pull request of the root), `api#12` (a pull request of a repo), or a branch name. |
| `[repos...]` | Only these repos. Default: every repo that has the branch. |

| Option | Meaning | Default |
| --- | --- | --- |
| `-k, --key <key>` | Workspace key. | The ticket key in the branch name or title, else `PR-<number>`, else a slug of the branch name |
| `-t, --title <title>` | Title shown in the UI. | The pull request title |
| `--run`, `--with`, `--no-ports`, `--no-cache`, `--no-start`, `--keep`, `--trust`, `--dry-run`, `-v` | As in [`ty add`](#ty-add). | |

The review fails when the branch is already checked out in another workspace; update that one with [`ty pull`](#ty-pull), or pass `--key` to make a second one.
Pull request numbers, titles and checks come from the GitHub CLI (`gh`); a branch name works without it.

```sh
ty review https://github.com/acme/shop-api/pull/12
ty review feature/SHOP-160-coupons api
```

### ty pulls

```sh
ty pulls [--repo <name>] [--label <label>] [--review <state>] [--mine [how]] [--draft | --ready] [--json]
```

Lists the open pull requests of the root and every repo through the GitHub CLI, one line per branch, with its labels and the workspace that already has it.
With filters, a branch is listed when at least one of its pull requests passes all of them.
Exits with `1` when a repo failed to answer and no pull request was found.
`gh` must be on your `PATH` and signed in with `gh auth login`.

| Option | Meaning |
| --- | --- |
| `-r, --repo <name>` | Only pull requests of this repo; `root` is the main repo. |
| `-l, --label <label>` | Only pull requests with this label, in any case. |
| `--review <state>` | `mine` (you reviewed), `not-mine` (you haven't, your own excluded), `pending` (neither approved nor changes requested), `approved` or `changes-requested`. |
| `--mine [how]` | `assigned`, `requested` (your review is requested), `author`, or `involved` (any of them, the default). |
| `--draft` | Only drafts. |
| `--ready` | Only pull requests ready for review. |
| `--json` | Print JSON, with your GitHub login as `me` and each pull request's labels, assignees, requested reviewers and reviewers. |

### ty pull

```sh
ty pull <key>
```

Brings a workspace up to date with what was pushed to its branches, fast-forward only.
Prints one result per repo and exits with `1` when any repo couldn't be updated.

### ty pr

```sh
ty pr <key> [--json]
```

Shows the pull request of each branch of the workspace: number, state, checks, review decision and link.
It is read-only and goes through the GitHub CLI.

| Option | Meaning |
| --- | --- |
| `--json` | Print JSON. |

## Tests and commands

### ty test

```sh
ty test <key> [pattern]
```

Runs the project's `test` command in the workspace and records the result shown by `ty ls` and the UI.
`[pattern]` is passed to the test command as its last argument; without it everything runs.
Ctrl+C cancels the run, inside the container too.
Exits with `0` when the tests pass, else with the test command's exit code.

```sh
ty test SHOP-142 test/totals.test.js
```

### ty run

```sh
ty run <key> [name] [args...] [--json]
```

Runs a named command from [`commands`](/reference/configuration) in the workspace.
Without a name it lists the commands, with their description or steps; commands that can't run in this workspace are marked with the reason.
Arguments after the name go to the last step; put them after `--` when they start with `-`.
`ty run <key> test` behaves like [`ty test`](#ty-test).
Exits with the command's exit code.

| Option | Meaning |
| --- | --- |
| `--json` | List the commands as JSON. |

```sh
ty run SHOP-142
ty run SHOP-142 migrate -- --step 1
```

### ty check

```sh
ty check <key>
```

Checks the resolved compose config against the [compose file rules](/reference/compose-file), then runs the root's `checks` and each repo's `checks` in order.
Prints each result and exits with `1` when any check failed.

### ty seed

```sh
ty seed <key> [--fresh]
```

Resets the test data: restores the cached seeded snapshot when one matches, else runs the `seed` command.

| Option | Meaning |
| --- | --- |
| `--fresh` | Run the seed command even when a cached snapshot matches. |

### ty snapshot

Named snapshots of every volume of a workspace's stack.
They are removed with the workspace.

#### ty snapshot save

```sh
ty snapshot save <key> <name>
```

Saves every volume of the stack under `<name>`; the stack pauses meanwhile.
A name is lowercase letters, digits and dashes.

#### ty snapshot ls

```sh
ty snapshot ls <key> [--json]
```

Lists the workspace's snapshots with their date and volumes.

#### ty snapshot restore

```sh
ty snapshot restore <key> <name>
```

Restores the volumes saved under `<name>`.

#### ty snapshot rm

```sh
ty snapshot rm <key> <name>
```

Removes a snapshot.

### ty logs

```sh
ty logs <key> [service] [-f] [-n <lines>]
```

Shows the logs of the stack, or of one service.
Name a service that runs on the host to see its output.

| Option | Meaning | Default |
| --- | --- | --- |
| `-f, --follow` | Keep printing new lines until Ctrl+C. | |
| `-n, --tail <lines>` | Lines from the end. | `200` |

Exits with the exit code of `docker compose logs`, or `0` when you stop following with Ctrl+C.

### ty diff

```sh
ty diff <key> [--stat]
```

Prints one diff of every repo against its base: commits since the merge base plus uncommitted changes, untracked files included.

| Option | Meaning |
| --- | --- |
| `--stat` | Only the summary of changed files. |

## Editor, terminal and agent

### ty code

```sh
ty code <key> [--folder [repo]] [-r]
```

Opens the workspace in VS Code as a multi-root workspace, from `<KEY>.code-workspace` in the root worktree, which Treeyard writes each time.
When `code` isn't on your `PATH`, it prints the command to run and exits with `1`.

| Option | Meaning |
| --- | --- |
| `--folder [repo]` | Open one repo folder instead; without a repo, the first repo of the workspace. |
| `-r, --reuse-window` | Open in the current VS Code window. |

### ty debug

```sh
ty debug <key>
```

Writes a debugger attach configuration for each entry of [`debug`](/reference/configuration) into the workspace's `<KEY>.code-workspace`, on `127.0.0.1` and the workspace's port.
Fails when the config has no `debug` entries.

### ty terminal

```sh
ty terminal <key>
```

Opens a terminal in the root worktree: the config's `terminal.run`, else Terminal on macOS, else the first of `gnome-terminal`, `konsole`, `kitty`, `wezterm`, `alacritty`, `xfce4-terminal`, `foot` and `x-terminal-emulator` found on Linux.

### ty agent

```sh
ty agent <key>
```

Starts the config's `agent.run` command (default `claude`) in the root worktree, attached to your terminal, so the agent loads the workspace's instructions and hooks.
Exits with the agent's exit code.

## Machine and caches

### ty ports

```sh
ty ports [--json]
```

Lists every port block on the machine, then every port of the main stack, of this project's workspaces and of orphaned stacks, with its state: `listening`, `reserved`, `conflict` (with the process that holds it) or `orphan`.

### ty prune

```sh
ty prune [-y]
```

Removes orphaned stacks: containers labelled as owned by Treeyard whose workspace is gone from the registry or whose folder was deleted, with their volumes and networks.
It lists them and asks first.

| Option | Meaning |
| --- | --- |
| `-y, --yes` | Don't ask. Required without a terminal. |

### ty cache

Images and snapshots Treeyard built for this project.

#### ty cache ls

```sh
ty cache ls [--json]
```

Lists each cached image and snapshot with its key, size and the workspaces that use it.
The newest snapshot of each name is the base and is kept even when unused.

#### ty cache prune

```sh
ty cache prune [-y]
```

Removes the caches no workspace uses, except base snapshots.

| Option | Meaning |
| --- | --- |
| `-y, --yes` | Don't ask. Required without a terminal. |

### ty housekeep

```sh
ty housekeep
```

Stops stacks idle longer than `limits.idleStopMinutes`, evicts unused caches older than `limits.cacheMaxAgeDays` or beyond `limits.cacheMaxGb`, and lists workspaces whose branches were merged or deleted on origin.
[Caches and housekeeping](/guide/housekeeping-and-caches) explains the limits.

### ty trust

```sh
ty trust [key] [-y]
```

Shows the hooks, compose files and templates Treeyard will run, as a diff against the version you last trusted, and asks you to trust them.
With a key it reviews the files of that workspace's branch instead of the main checkout.
Treeyard asks again whenever these files change.

| Option | Meaning |
| --- | --- |
| `-y, --yes` | Trust without asking. |

Without a terminal and without `--yes`, it exits with `3`.
[Security](/concepts/security) explains what is trusted and why.

### ty doctor

```sh
ty doctor [--json]
```

Checks the platform, Docker, Compose (2.24 or newer), Git (2.38 or newer), Docker memory, the port range, VS Code's `code` command and the registry.
In a project it also checks that the config loads, whether it needs [`ty migrate`](#ty-migrate), whether it is trusted, and whether the npm registry is reachable.
Exits with `1` when any check fails; warnings don't fail.

### ty migrate

```sh
ty migrate [--check] [--json]
```

Rewrites `treeyard.config.ts` for this version of Treeyard, showing each change and the diff first.

| Option | Meaning |
| --- | --- |
| `--check` | Only show what would change; exit with `1` when something would. |
| `--json` | Print the plan as JSON (`name`, `file`, `applied`, `diff`) without writing. |

### ty update

```sh
ty update [--check] [--off | --on] [--channel <channel>]
```

Checks for a newer Treeyard and prints the command that updates this project, e.g. `npm install -D treeyard@<version>`, or `pnpm add -D`, `yarn add -D` or `bun add -d` to match the project's lock file.
With an [update file](/reference/files#config-json) set, it reads the version in that file and prints `npm install -D <file>`.
It never changes the project itself.
In the desktop app it checks GitHub releases instead.

| Option | Meaning |
| --- | --- |
| `--check` | Only check; this is what `ty update` does anyway. |
| `--off` | Turn update checks off. |
| `--on` | Turn update checks on. |
| `--channel <channel>` | `stable` or `beta`. |

`--off`, `--on` and `--channel` save the setting in [`~/.treeyard/config.json`](/reference/files#config-json) and print it, without checking.
[Updating](/guide/updating) covers project, machine service and desktop updates.

## Web UI and projects

### ty ui

```sh
ty ui [options]
```

Starts the local web UI on `127.0.0.1` and opens it in the browser.
When the [machine service](/guide/machine-service) runs a version compatible with this project, `ty ui` registers the project with it and opens its UI instead, unless you pass `--local` or `--network`.
Stop a UI that `ty ui` started with Ctrl+C.

| Option | Meaning | Default |
| --- | --- | --- |
| `-p, --port <port>` | Port on `127.0.0.1`. | A free port; with `--machine`, the port in `~/.treeyard/service.json` (`7700`) |
| `--no-open` | Don't open a browser. | Open |
| `--machine` | Serve every registered project, as the machine service does. | |
| `--local` | Run this project's own UI even when the machine service runs. | |
| `--network` | Also accept other computers on the local network, with their own link. Plain HTTP: trusted networks only. | The saved `network` setting |
| `--health-check` | Load every registered project and exit. Used before switching versions. | |
| `--quiet` | Don't print the session link. | |

[The web UI](/guide/web-ui) and [Network access](/guide/network-access) describe what it serves.

### ty project

Projects the machine service and the desktop app show.
A project also registers itself when it creates a workspace.

#### ty project add

```sh
ty project add [path]
```

Registers the project in `[path]` (default: the current folder), which must have a `treeyard.config.ts`.

#### ty project rm

```sh
ty project rm <id-or-path>
```

Unregisters a project by its id or folder; its workspaces stay.

#### ty project ls

```sh
ty project ls [--json]
```

Lists the registered projects with their id, name, folder and pinned Treeyard version.

## Machine service

### ty service

The machine service: one UI for every registered project, running in the background as a systemd user service on Linux or a launchd agent on macOS.
[Machine service](/guide/machine-service) explains versions, updates and rollback.

#### ty service install

```sh
ty service install [--from <tgz-or-dir>] [--version <version>]
```

Installs a version under `~/.treeyard/versions`, health-checks it, points `~/.treeyard/current` at it, writes the unit file and starts the service on `127.0.0.1:7700`.
Prints the service's link.

| Option | Meaning | Default |
| --- | --- | --- |
| `--from <tgz-or-dir>` | Install from a package file or folder. | This copy of Treeyard |
| `--version <version>` | Install this version from the npm registry, with its signatures and provenance verified. | |

#### ty service uninstall

```sh
ty service uninstall
```

Stops the service and removes its unit file.
Installed versions stay in `~/.treeyard/versions`.

#### ty service status

```sh
ty service status [--json]
```

Shows whether the service is installed and running, its version and link, the previous version kept for rollback, and whether automatic updates are on.

#### ty service update

```sh
ty service update [version] [--from <tgz-or-dir>] [-y]
```

Verifies and installs a version next to the current one, health-checks it, shows how it would rewrite each registered project's `treeyard.config.ts`, backs up the registry, switches over and restarts.
Without a version it takes the newest on your channel, or the version in the configured update file.
It refuses while a create, removal or other operation runs, and when a registered project pins a version outside the new one's range.

| Argument or option | Meaning | Default |
| --- | --- | --- |
| `[version]` | Version to install. | The newest on your channel |
| `--from <tgz-or-dir>` | Install from a package file or folder. | `TREEYARD_UPDATE_FROM`, else `updateFrom` in `config.json` |
| `-y, --yes` | Confirm a breaking change or config diff. Required without a terminal when there is one. | Ask |

After switching, run [`ty migrate`](#ty-migrate) in the listed projects and commit the result.

#### ty service rollback

```sh
ty service rollback
```

Health-checks the previous version and switches back to it.
Workspaces created meanwhile are kept.

#### ty service auto

```sh
ty service auto <on|off>
```

Turns automatic patch updates on or off.
When on, the service installs patch releases that are at least 3 days old, only while no operation runs.

## AI agents

### ty mcp

```sh
ty mcp
```

Serves Treeyard to AI agents over MCP on stdin and stdout.
Agents start it; you don't run it yourself.
[MCP tools](/reference/mcp) lists what it offers.

### ty agents

Sets Treeyard up as an MCP server in the AI agents installed on this computer.
[AI agents](/guide/ai-agents) walks through it.

#### ty agents ls

```sh
ty agents [ls] [--json]
```

Lists the supported agents that are installed, whether Treeyard is set up in each, and the command agents start.
`ty agents` alone runs `ty agents ls`.

| Option | Meaning |
| --- | --- |
| `--json` | Print JSON: the command, and for each agent its id, name, installed flag, state, settings file and registered command. |

The states are: set up and current, not set up, set up with another copy of Treeyard, set up but Treeyard or Node has moved, and settings file unreadable.

#### ty agents add

```sh
ty agents add [ids...] [--all]
```

Registers Treeyard in these agents' settings files; their other settings and comments stay.
Also available as `ty agents register`.
Restart the agents afterwards.
Exits with `1` when any agent failed.

| Argument or option | Meaning |
| --- | --- |
| `[ids...]` | Agent ids from `ty agents ls`: `claude-code`, `claude-desktop`, `codex`, `gemini`, `cursor`, `vscode`, `vscode-insiders`, `copilot`, `windsurf`, `zed`, `opencode`, `grok`, `qwen`, `cline`, `kiro`, `lmstudio`. |
| `--all` | Every installed agent. |

#### ty agents rm

```sh
ty agents rm [ids...] [--all]
```

Removes Treeyard from these agents' settings files; everything else stays.
Also available as `ty agents unregister`.
Exits with `1` when any agent failed.

| Argument or option | Meaning |
| --- | --- |
| `[ids...]` | Agent ids from `ty agents ls`. |
| `--all` | Every agent Treeyard is set up in. |
