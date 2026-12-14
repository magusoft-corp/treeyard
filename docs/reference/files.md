# Files and settings

Every file Treeyard keeps on your machine, what is in it and who writes it.
Most of it lives in `~/.treeyard`; the rest is in your projects, their workspaces and the settings files of your AI agents.

## The Treeyard folder

Treeyard keeps its state in `~/.treeyard`.
Set [`TREEYARD_HOME`](/reference/environment#variables-that-configure-treeyard) to use another folder; every path on this page then moves with it.
The folder is shared by every project, every copy of Treeyard and the desktop app on the machine, which is how two projects never take the same ports.

Treeyard creates the folder readable only by you (mode `0700`), and `ty service install` sets that mode again.
Files with tokens are also readable only by you (mode `0600`).
JSON files are written atomically: to a temporary file first, then renamed into place.

```text
~/.treeyard/
├── registry.json          workspaces and port blocks of every project
├── projects.json          projects the machine service and the desktop app show
├── config.json            settings
├── trust.json             trusted versions of each project's files
├── trust/                 the trusted file contents, for diffs
├── journal/               unfinished creates and removals
├── logs/                  step logs, test output, host service output
├── stacks/                generated compose override files
├── network.json           network link token
├── service.json           machine service port and token
├── desktop.json           desktop app port and token
├── agents.json            agents Treeyard set up or offered
├── update-check.json      cached result of the last update check
├── update-history.json    machine service installs, updates and rollbacks
├── update-prepared.json   a machine service update that is staged
├── versions/              installed machine service versions
├── current                link to the version the machine service runs
└── bin/ty                 the desktop app's ty command
```

### registry.json

Every workspace on the machine, of every project, with its port slot.
Treeyard reads and writes it under the lock file `registry.lock`, so two processes never take the same port block.

```json
{
  "format": 1,
  "workspaces": [
    {
      "project": "shop",
      "projectRoot": "/home/you/src/shop",
      "key": "SHOP-142",
      "title": "Round order totals",
      "path": "/home/you/src/treeyard/shop/SHOP-142",
      "slot": 1,
      "status": "ready",
      "root": { "name": "root", "branch": "feature/SHOP-142-round-order-totals", "base": "main", "detached": false },
      "repos": [{ "name": "api", "path": "services/api", "branch": "feature/SHOP-142-round-order-totals", "base": "main", "detached": false }],
      "runtimes": {},
      "optional": [],
      "cache": true,
      "portOverrides": {},
      "generated": ["config/local.env"],
      "images": { "api": "treeyard/shop-api:4f1c9a0b2e7d1c3a" },
      "createdAt": "2026-12-01T09:12:44.000Z",
      "lastActivity": "2026-12-01T10:03:10.000Z"
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `format` | Format of the file. A Treeyard that finds a newer format refuses to use it and asks you to upgrade. |
| `project`, `projectRoot` | Project `name` and the folder of its main checkout. |
| `key`, `title`, `path` | Workspace key, title and the folder of its root worktree. |
| `slot` | Port slot; the block is `20000 + slot × 100` to `+ 99`. `null` for an internal-only workspace. |
| `status` | `creating`, `ready`, `failed` or `removing`. |
| `root`, `repos` | Each worktree's repo name, path, branch (or `null` when detached), base and the ref a detached worktree checks out. |
| `runtimes` | Services set to `host` or `off`; others run in Docker. |
| `optional` | Optional services turned on. |
| `cache` | Whether the workspace shares cached images and snapshots. |
| `portOverrides` | Ports moved away from their default offset. |
| `generated` | Files Treeyard wrote into the workspace from [`files`](/reference/configuration). |
| `images` | Image tag each image of the config uses. |
| `lastTest` | Pattern, result, summary and time of the last test run. |
| `snapshots` | Snapshot key each snapshot uses, and whether the data was restored from it. |
| `hosts` | Processes Treeyard started for services that run on the host: pid, start time, log file and command. |
| `createdAt`, `lastActivity` | When the workspace was created and last used; idle stacks are stopped after [`limits.idleStopMinutes`](/reference/configuration). |

A [machine service update](/guide/machine-service) copies the file to `registry.json.before-<version>.bak` before it switches versions.

::: warning
Don't edit the registry by hand while Treeyard runs.
Remove workspaces with [`ty rm`](/reference/cli#ty-rm), and stacks whose workspace is gone with [`ty prune`](/reference/cli#ty-prune).
:::

### projects.json

The projects the [machine service](/guide/machine-service) and the [desktop app](/guide/desktop-app) show, written under `projects.lock`.
A project is added by [`ty project add`](/reference/cli#ty-project-add) and whenever it creates a workspace.

| Field | Meaning |
| --- | --- |
| `id` | The first 10 hex digits of the SHA-256 of the project folder. |
| `root` | The project folder. |
| `name` | Project `name` from its config. |
| `addedAt` | When it was registered. |

Entries whose folder no longer exists are skipped.

### config.json

Machine-wide settings.
A missing file or key takes its default.

| Key | Type | Default | Meaning | Set with |
| --- | --- | --- | --- | --- |
| `updateCheck` | boolean | `true` | Check for newer versions of Treeyard. | [`ty update --on`, `--off`](/reference/cli#ty-update), the Updates view |
| `channel` | `"stable"` or `"beta"` | `"stable"` | Which releases update checks offer; `beta` includes pre-releases. | `ty update --channel`, the Updates view |
| `autoUpdate` | boolean | off | The machine service installs patch releases at least 3 days old by itself. | [`ty service auto`](/reference/cli#ty-service-auto), the Updates view |
| `updateFrom` | string | none | A package file (from `npm pack`) to take updates from instead of the npm registry. `TREEYARD_UPDATE_FROM` wins over it; the desktop app ignores it. | By hand |
| `network` | boolean | off | Accept connections from other computers on the network. | The Network view |
| `networkPorts` | boolean | off | With `network`, also forward the host ports of running stacks to the network. | The Network view |
| `networkHosts` | array of strings | `[]` | Extra host names other computers may use for this one, such as a DNS alias or a Tailscale name. | By hand |

```json
{
  "updateCheck": true,
  "channel": "stable",
  "autoUpdate": true,
  "network": true,
  "networkHosts": ["build-box.tailnet.example"]
}
```

[Updating](/guide/updating) and [Network access](/guide/network-access) explain these settings.

### trust.json and trust/

What you trusted with [`ty trust`](/reference/cli#ty-trust), per project folder:

| Field | Meaning |
| --- | --- |
| `hashes` | Hashes of the trusted versions of the config, compose files and templates; the last 50 are kept. |
| `configs` | Hashes of trusted `treeyard.config.ts` texts, so a branch's config is loaded only when its exact text was trusted; the last 50 are kept. |
| `last` | The version trusted last, which the next review diffs against. |

`trust/<hash>.json` holds the contents of each trusted version, so Treeyard can show what changed since.
[Security](/concepts/security) explains what trust covers.

### journal/

`journal/<project>--<key>.json` records a create or removal while it runs: each step, its status and what it created, the process that runs it and the input to rebuild the plan.
It is how [`ty add --resume`](/reference/cli#ty-add), `--rollback` and [`ty rm --resume`](/reference/cli#ty-rm) know where to continue, and how a machine service update waits until nothing runs.
The file is removed when the operation finishes or is rolled back.

### logs/

| File | Contents |
| --- | --- |
| `logs/<project>/<key>/create.log` | Every command of the create and its rollback, with a time stamp per line. |
| `logs/<project>/<key>/start.log` | Every start of the stack. |
| `logs/<project>/<key>/add-repo.log` | Repos added with [`ty add-repo`](/reference/cli#ty-add-repo). |
| `logs/<project>/<key>/remove.log` | The removal. |
| `logs/<project>/<key>/last-test.log` | The output of the last finished test run, up to 2000 lines, shown by the UI's Tests tab. |
| `logs/<project>/<key>/<service>.host.log` | Output of a service that runs on the host, shown by [`ty logs`](/reference/cli#ty-logs). |
| `logs/service.log` | Output of the machine service on macOS. On Linux it goes to the systemd user journal (`journalctl --user -u treeyard`). |

A workspace's log folder is removed with the workspace, and when you roll its create back.
A create that `ty add` rolled back on its own, without a terminal (an agent or a script), keeps its folder with `create.log` and `rolled-back.json` (the failed step, its error and when).
The UI and `ty ls` show it until you dismiss it or create that key again.
When a step fails, Treeyard prints the path of its log.

### stacks/

`stacks/<stack>/treeyard.override.yml` is the compose file Treeyard generates for each stack and adds after the project's compose files.
`COMPOSE_FILE` points at it; see [Environment variables](/reference/environment#workspace-variables).
It is removed with the workspace.

### network.json

The token of the network link, `{ "token": "…" }`, readable only by you.
It outlives restarts, so a bookmarked link keeps working, until New link in the Network view replaces it and signs out every other computer.
See [Network access](/guide/network-access).

### service.json

The machine service's port and session token, readable only by you:

```json
{ "port": 7700, "token": "…" }
```

Treeyard creates it the first time the machine service or `ty ui --machine` needs it, with port `7700`.
`ty ui` reads it to open the service's UI with the token, and `ty ui --machine` serves on that port unless you pass `--port`.

### desktop.json

The desktop app's port and session token, readable only by you:

```json
{ "port": 7701, "token": "…" }
```

The app serves on `127.0.0.1` at that port, or on a free port when another program holds it.
An invalid entry is replaced by the default port or a new token.

### agents.json

Which agents Treeyard set up, so it keeps them pointing at the server when Treeyard or Node moves, and which agents the AI agents view already offered once:

```json
{ "registered": ["claude-code", "codex"], "suggested": ["claude-code", "codex", "cursor"], "claudeDirs": ["~/.claude-config/work"] }
```

`claudeDirs` lists the Claude Code profile folders (`CLAUDE_CONFIG_DIR`) Treeyard has seen; each is offered as its own agent.

### Update files

| File | Contents |
| --- | --- |
| `update-check.json` | The newest version found, the channel and when; reused for 12 hours. |
| `update-history.json` | The last 30 machine service installs, updates and rollbacks: version, time and result. `ty service rollback` takes the previous version from it. |
| `update-prepared.json` | A machine service version that was verified and installed but not switched to yet; removed after the switch. |

### versions/ and current

`versions/<version>/` is one installed version of the machine service, with Treeyard in `node_modules/treeyard`.
Each holds `.treeyard-origin.json`, which says whether it came from the npm registry with verified signatures and provenance (`registry`) or from a package file or folder (`local`).
`current` is a symbolic link to the version the machine service runs; switching versions changes the link and restarts the service.
Installed versions stay after `ty service uninstall`; remove folders you no longer need by hand, but never the one `current` points to.

While a version installs, it is unpacked into a temporary `versions-stage-*` folder in `~/.treeyard`.

### bin/ty

The `ty` command of the [desktop app](/guide/desktop-app), a small shell script that runs the CLI and the MCP server from inside the app.
Every start of the packaged app writes it again (mode `0755`), because an AppImage is mounted at a new path on each start.
**Treeyard → Install ty command** links `~/.local/bin/ty` to it.

### Lock files

`registry.lock`, `projects.lock` and `<file>.lock` next to `config.json`, `trust.json`, `update-history.json` and `agents.json` exist only while a process writes.
A lock left behind by a process that ended is taken over automatically, so you never need to delete one.

## Outside the Treeyard folder

### Machine service unit file

`ty service install` writes the unit file that starts the machine service, and `ty service uninstall` removes it.

| System | File |
| --- | --- |
| Linux | `~/.config/systemd/user/treeyard.service`, a systemd user service |
| macOS | `~/Library/LaunchAgents/dev.treeyard.service.plist`, a launchd agent |

It runs `~/.treeyard/current/node_modules/treeyard/dist/cli.js ui --machine --no-open --quiet` with the Node.js that installed it, and sets `TREEYARD_HOME` and the `PATH` of that moment.
After you change Node.js or need a new `PATH`, run `ty service install` again.

### The ty link

**Treeyard → Install ty command** in the desktop app creates `~/.local/bin/ty` as a link to `~/.treeyard/bin/ty`.
It refuses to replace a file there that isn't a link.

### Agent settings files

[`ty agents add`](/reference/cli#ty-agents-add) and the AI agents view write a `treeyard` entry into each agent's own settings file; [MCP tools](/reference/mcp#agent-settings-entry) lists the files and entries.

- Only the `treeyard` entry changes; every other key, comment and the layout stay.
- Before it first changes a file, Treeyard copies it to `<file>.treeyard-backup`, once.
- It writes through a temporary file in the same folder and keeps the file's permissions; a settings file that is a symbolic link is written at its target.
- A file it can't parse is never written; `ty agents ls` shows the error.

## In projects and workspaces

### treeyard.config.ts

[`ty init`](/reference/cli#ty-init) writes a starter `treeyard.config.ts` in the current folder.
[`ty migrate`](/reference/cli#ty-migrate) rewrites it for a newer version of Treeyard, after showing the diff.
Treeyard never changes it otherwise; commit it with your project.
[Configuration file](/reference/configuration) describes it.

### The workspaces folder

Each workspace is a folder named after its key in the project's workspaces folder: by default `../treeyard/<name>` next to the main checkout, or [`workspaces.dir`](/reference/configuration).

```text
~/src/
├── shop/                       main checkout
└── treeyard/
    └── shop/
        └── SHOP-142/           root worktree
            ├── services/api/   repo worktree
            ├── services/web/   empty: not part of this workspace
            ├── config/local.env           written from a template
            └── SHOP-142.code-workspace    VS Code workspace file
```

Removing a workspace removes its folder, after the stack and the repo worktrees.

### Generated files

Each entry of [`files`](/reference/configuration) is written into the workspace when it is created:

- A `template` is filled in with the [workspace variables](/reference/environment#var-substitution) and written readable only by you (mode `0600`).
- A `copy` is copied from the main checkout.
- An entry inside a repo that isn't part of the workspace is skipped.

The target must be ignored by git and not tracked, or the create fails, so these files never end up in a commit.
Treeyard records them in the registry, writes them again on every start (so a moved port reaches them), removes them on rollback, and ignores them when it checks for uncommitted changes.

### The VS Code workspace file

`<KEY>.code-workspace` in the root worktree opens the workspace in VS Code as a multi-root workspace: the root and each repo, with `git.detectSubmodules` turned off.
[`ty debug`](/reference/cli#ty-debug) adds a debugger attach configuration for each entry of [`debug`](/reference/configuration).
Treeyard writes it again each time you open the workspace with [`ty code`](/reference/cli#ty-code) or from the UI, so changes you make to it are lost.
It isn't counted as an uncommitted change, and `ty diff` leaves it out.

## Docker objects

Treeyard's caches and stacks live in Docker, not in files:

- Each stack is the compose project `ty-<name>-<key>`, and its containers and volumes carry the label `dev.treeyard.owned=true` with the project and key.
- Shared images are tagged `treeyard/<name>-<image>:<hash>`.
- Seeded snapshots are Docker volumes labelled `dev.treeyard.kind=snapshot`.

[`ty cache ls`](/reference/cli#ty-cache-ls) and [`ty prune`](/reference/cli#ty-prune) list and remove them; [Caches and housekeeping](/guide/housekeeping-and-caches) explains when Treeyard removes them by itself.
