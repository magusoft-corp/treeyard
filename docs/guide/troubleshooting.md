# Troubleshooting

This page starts with `ty doctor`, then lists the errors Treeyard prints most often, what causes each one and how to fix it.
The messages are quoted as Treeyard prints them, with your own names and paths in place of the examples.

## ty doctor

`ty doctor` checks the machine and, inside a project, its config:

```sh
ty doctor
ty doctor --json
```

Each line starts with `✓` (passes), `!` (a warning that doesn't stop Treeyard) or `✕` (a failure), and a warning or failure prints its fix underneath.
The command exits with 1 when any check fails.

| Check | Fails or warns when | Fix |
| --- | --- | --- |
| Platform | Warns on anything but Linux x64 and macOS arm64 | These systems aren't supported yet; see [Installation](/guide/installation#requirements) |
| Docker | `docker info` fails: Docker isn't installed, isn't running, or you can't reach its socket | Start Docker Desktop, OrbStack or Colima |
| Compose | `docker compose` is missing or older than v2.24 | Install Docker Compose v2.24 or newer |
| Git | Git is missing or older than 2.38 | Install Git 2.38 or newer |
| Docker memory | Docker's memory limit is less than twice the memory of one stack ([`limits.memoryPerStack`](/reference/configuration#limits), 2 GB by default) | Give Docker more memory in Docker Desktop, OrbStack or Colima |
| Port range | Never; it shows the range of port blocks, `20100–32699` | |
| VS Code | Warns when `code` isn't on your `PATH` | Install the `code` command; Treeyard shows the command to copy meanwhile |
| Registry | `~/.treeyard/registry.json` can't be read | Check that the file is valid JSON and readable by you |
| Config | `treeyard.config.ts` doesn't load or breaks a rule | Fix the file; existing stacks keep running |
| Config format | Warns when the file uses keys this version rewrites | Run `ty migrate` |
| Trust | The project's hooks, compose files and templates haven't been trusted, or changed | Run `ty trust` |
| npm registry | Warns when `npm ping` fails | Update checks are skipped; nothing else changes |

The last four lines appear only inside a project.
The web UI shows the same checks.

## Creating a workspace

### Can't create yet

Before `ty add` changes anything, it checks the plan and stops with every problem at once:

```text
error Can’t create yet:
  api: feature/SHOP-142 is checked out in the main checkout, and Git won’t check a branch out twice. Choose “detached”.
  web: services/web has no checkout in the main project; run `git submodule update --init services/web` there first
```

| Problem | Fix |
| --- | --- |
| `Use a ticket key like ABC-123 or a lowercase slug` | Use a key such as `SHOP-142` or `fix-login`, or change [`workspaces.keyPattern`](/reference/configuration#workspaces) |
| `<KEY> already has a workspace` | Pick another key, or remove the old workspace |
| `<folder> already exists; remove or rename it first` | A folder with that name is in the workspaces folder; move it away |
| `<repo>: <path> has no checkout in the main project; …` | Run the `git submodule update --init <path>` it shows, in the main checkout |
| `Unknown repo "<name>"; repos in treeyard.config.ts: …` | Use a repo name from the config |
| `Base “<base>” doesn't exist in <folder>` | Fetch the base branch, or pass another base with `<repo>=<branch>@<base>` |
| `Docker isn’t running (…)` | Start Docker, or create with `--no-start` |
| `An orphaned stack still uses <stack>; remove it first (ty prune)` | A stack of an earlier workspace with this key is left; run [`ty prune`](/reference/cli#ty-prune) |
| `Volumes of an earlier <stack> stack still exist (…)` | Remove them with the `docker volume rm` command it shows |
| `The stack name <stack> is already used by <KEY> in <folder>; pick another key` | Another project with the same `name` has a workspace with this key; pick another key |
| `Review the hooks, compose files and templates on <ref> before Treeyard runs them` | See [The project isn't trusted](#the-project-isn-t-trusted) |

### A branch is already checked out elsewhere

Git checks out a branch in one folder at a time.
When the branch you ask for is checked out in the main checkout or in another workspace, check it out detached instead:

```sh
ty add SHOP-142 api=feature/SHOP-142@detached
```

`ty review` does this by itself for a colleague's branch; see [Reviewing pull requests](/guide/reviewing-pull-requests#branches-that-are-checked-out-elsewhere).

### A step failed

When a step fails after creating has started, Treeyard prints the step, the error and the log file:

```text
Start api, web failed. docker compose up failed: …
Log: ~/.treeyard/logs/shop/SHOP-142/create.log
[r]etry this step, roll [b]ack, or [k]eep as is?
```

- **Retry** runs the failed step again, after you fixed the cause.
- **Roll back** undoes the finished steps: stack and volumes, worktrees, images built only for this workspace and the port block.
  It deletes a branch only when Treeyard created it and it has no commits.
- **Keep** leaves the workspace in the state Create failed.

Without a terminal, Treeyard rolls back unless you passed `--keep`.
The log stays: the UI's Needs attention list shows the failed step with a Log button, and `ty ls` prints the log's path.
Continue or undo a kept or interrupted create later:

```sh
ty add SHOP-142 --resume
ty add SHOP-142 --rollback
```

The web UI shows the same steps with **Retry this step** and **Roll back**.
While a workspace is unfinished, other commands answer `<KEY> hasn’t finished creating; resume or roll it back first`.
When another process is still working on it, they answer `<KEY> is busy (…); wait for it to finish`.

## The project isn't trusted

Treeyard runs the project's hooks, compose files and templates only after you have reviewed them, and again after they change:

```text
error This project’s hooks, compose files and templates haven’t been trusted yet. Review them with `npx ty trust` (or in `ty ui`).
```

Run the command it shows in a terminal, read the files and answer `y`.
Without a terminal, `ty add` and `ty start` print `Not trusted yet. Run … trust in a terminal, or pass --trust.`; pass `--trust` only for files you have read.
A trust error exits with code 3, so scripts can tell it from other failures.

A workspace whose branch changes `treeyard.config.ts` needs its own review:

```text
error SHOP-142's branch changes treeyard.config.ts, which hasn’t been trusted yet. Review it with `npx ty trust SHOP-142` (or in `ty ui`).
```

AI agents can't trust a project; they ask you to run `ty trust`.
A network session can't either; trust in Treeyard on the machine itself.
See [Security](/concepts/security).

## The compose config isn't safe to run

Every create, start and `ty check` checks the resolved compose config first, and nothing starts when a rule fails:

```text
The compose config isn't safe to run:
  web: port 8080:8080 binds every interface; use "127.0.0.1:${PORT}:8080"
  db: container_name "shop-db" is fixed; remove it so each workspace gets its own container
```

Each line names the service or volume, the rule it breaks and the fix.
[Compose file rules](/reference/compose-file) lists every message.
Run `ty check <KEY>` after changing the compose file to check it without starting anything new.

## Config errors

When `treeyard.config.ts` doesn't load, commands print every problem as `<key>: <message>`, for example:

```text
compose.services.api.ports.API_PORT: expected an offset from 1 to 99, got 120
```

Existing stacks keep running meanwhile.
A file written for an older version loads with a `Config format` warning in `ty doctor`; `ty migrate` shows the change and rewrites it.
See [Configuration file](/reference/configuration).

## Generated files

| Message | Fix |
| --- | --- |
| `<target> must be git-ignored (and not tracked) before Treeyard writes it; add it to .gitignore` | Add the target of [`files`](/reference/configuration#files) to `.gitignore` in its repo, and untrack it if it is committed |
| `<template> uses unknown variables: …` | Use only [workspace variables](/reference/environment) in `{{…}}` |
| `<path> doesn't exist in the main checkout, so it can't be copied` | Create the file in the main checkout, or remove the `copy` entry |

## Ports

### A port is taken

Before every start, Treeyard tries each port of the workspace.
When another process holds one, it moves that port to the next free one in the block, rewrites the generated files and starts; the log says which process holds it:

```text
port 20101 (API_PORT) is in use by node (pid 4242), not started by Treeyard; moving API_PORT to 20102
```

Treeyard never stops a process it didn't start.
`ty ports` and the Ports view show every port, and a conflict as `in use by <process> (pid <n>)`.

When no port is left in the block, start fails with `Port <port> is taken and the block has no free port left`; stop the other process.
A service that runs on the host fails with `<service> can't start on the host: port <port> is in use`.
Move a port by hand with `ty set <KEY> <service> --port API_PORT=20150`; see [Services and ports](/guide/services-and-ports).

### Too many stacks

```text
error 3 stacks are already running (limit 3: …). Stop one first, or pass --force
```

Stop a stack with `ty stop <KEY>`, pass `--force` to `ty start`, or raise [`limits.maxRunning`](/reference/configuration#limits).

## Removing a workspace

`ty rm` refuses a workspace with uncommitted changes and lists them; commit, stash or discard them first.
Changed submodule pointers in the root don't count.
It also refuses a worktree with commits on a detached HEAD that no branch or remote has: create a branch for them first.

When a removal step fails, the finished steps are saved:

```text
The finished steps are saved; npx ty rm SHOP-142 --resume continues here.
```

Fix the cause and run that command.
Without a terminal, `ty rm` needs `--yes`.

A stack whose workspace folder was deleted by hand stays running; `ty prune` removes such orphaned stacks, and only stacks labelled as Treeyard's.

## Pull requests and the GitHub CLI

Pull request lists, titles and checks come from the GitHub CLI.

| Message | Fix |
| --- | --- |
| `gh isn’t on your PATH; install the GitHub CLI and run gh auth login` | Install `gh` and sign in |
| `<repo>: <gh error>` in `ty pulls` or the Pull requests view | Usually `gh` isn't signed in or can't see that repo; run `gh auth login` |
| `The GitHub CLI (gh) isn’t installed, so Treeyard can’t look for the same branch in other repos` | Install `gh`; until then a branch name still works, and a link or `#12` checks out that one pull request |
| `<repo>: can’t fetch pull request #<n> from origin (…)` | Check that `origin` points at the repo of the pull request and that you can fetch from it |

See [Reviewing pull requests](/guide/reviewing-pull-requests#the-github-cli).

## The web UI

| Message | Cause and fix |
| --- | --- |
| `This session is locked; open the link that ty ui printed` | The page has no valid session token; open the link from `ty ui` again |
| `Wrong session token; start it again with ty ui` | The link is from an earlier run; start `ty ui` again |
| `Can’t reach ty ui.` | The `ty ui` process stopped; start it again |

### Version mismatch with the machine service

A project that pins a `treeyard` version outside the machine service's release line (the same major version, and the same minor version while Treeyard is 0.x) can't be changed from the service.
The project switcher marks it `version mismatch`, and actions answer:

```text
shop pins treeyard 0.1.4, outside this machine service's 0.2.0; upgrade the project or the service
```

`ty ui` in that project then runs the project's own copy and says so:

```text
! The machine service runs 0.2.0, outside this project’s 0.1.4; using this project’s own copy. Upgrade the project or the service to share one UI.
```

Upgrade the project's dev dependency, or update the service; see [Machine service](/guide/machine-service#the-version-range-rule).

An older Treeyard can't read a registry that a newer one wrote:

```text
The registry was written by a newer Treeyard (format 2); upgrade this project's treeyard
```

Existing stacks keep running; upgrade the project's `treeyard` to manage its workspaces again.

## Network access

| Message | Cause and fix |
| --- | --- |
| `Unknown host` | The other computer used a name Treeyard doesn't answer to. It answers to the machine's IPv4 addresses, its host name and `<host name>.local`; add other names, such as a DNS alias or a Tailscale name, to `networkHosts` in `~/.treeyard/config.json` |
| `Wrong or old network link; copy it again from Network in Treeyard on the host` | The network token was replaced with **New link…**; copy the new link |
| `This session is locked; open the network link from Network in Treeyard on the host` | Open the network link again |
| `Not available in a network session; do this in Treeyard on the machine itself` | Trust, settings, updates, agent setup and opening editors or terminals work only on the host |

Service links in a network session open on the host only, unless you forward stack ports in the Network view.
See [Network access](/guide/network-access).

## The desktop app

### The AppImage doesn't start

An AppImage needs FUSE 2.
On Ubuntu, install it with `sudo apt install libfuse2t64`, or `sudo apt install libfuse2` before 24.04.
Where AppArmor restricts user namespaces, as on Ubuntu 24.04 and newer, the AppImage starts without its browser sandbox; the `.deb` installs an AppArmor profile and keeps it.
See [Desktop app](/guide/desktop-app#appimage).

### macOS says the app can't be opened

A build that Apple hasn't notarized is blocked the first time.
Allow it under System Settings → Privacy & Security, or run once:

```sh
xattr -dr com.apple.quarantine /Applications/Treeyard.app
```

### Treeyard can't start

When the app fails while starting, it shows the error in a dialog titled `Treeyard can’t start` and quits.
Starting it again while it runs only brings the open window to the front.

### The ty command

| Message | Cause and fix |
| --- | --- |
| `Treeyard is no longer at <path>. Start Treeyard once to repair the ty command.` | The app moved or was reinstalled; start it once |
| `<path> already exists and isn’t a link made by Treeyard. Remove it and try again.` | **Install ty command** never replaces a file it didn't make; remove `~/.local/bin/ty` and try again |
| `ty: command not found` after installing it | `~/.local/bin` isn't on your `PATH`; add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile and open a new terminal |

## Where logs and state live

Everything Treeyard keeps is under `~/.treeyard`, or the folder in `TREEYARD_HOME`.

| Path | What it holds |
| --- | --- |
| `logs/<project>/<KEY>/create.log`, `start.log`, `add-repo.log`, `remove.log` | The log of each create, start, added repo and removal |
| `logs/<project>/<KEY>/last-test.log` | The output of the last `ty test` |
| `logs/<project>/<KEY>/<service>.host.log` | The output of a service that runs on the host |
| `logs/update-<version>.log` | The machine service's update to that version |
| `journal/<project>--<KEY>.json` | The steps of an unfinished create or removal |
| `registry.json` | Every workspace on the machine and its port block |
| `trust.json`, `trust/` | What you trusted, per project |
| `config.json` | Update, channel and network settings |

`ty logs <KEY> [service]` shows a stack's service logs.
The machine service logs to the systemd journal on Linux (`journalctl --user -u treeyard`) and to `~/.treeyard/logs/service.log` on macOS.
[Files and settings](/reference/files) lists every file.

## Start over

To clean up a machine, remove what Treeyard created before you delete its state, so nothing is left without a record:

```sh
ty rm <KEY>          # for each workspace, in each project
ty prune             # stacks whose workspace is gone
ty cache prune       # images and snapshots no workspace uses
ty service uninstall # when the machine service is installed
```

Then delete `~/.treeyard`.
Deleting it while workspaces exist loses their records and port blocks: their worktrees stay on disk and their stacks become orphaned, which `ty prune` then removes.
To review a project's files again from scratch, run `ty trust` after a change, or delete `~/.treeyard/trust.json` to forget every trust decision.
