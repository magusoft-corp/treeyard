# The web UI

The web UI shows every workspace of a project, its stack, tests, logs and changes, and does everything the CLI does with a click.
It runs on your own machine, talks only to a local `ty ui` server, and calls the same core as the CLI, so both always behave the same.

![The Treeyard web UI with four workspaces of the example shop project](../images/hero.png)

## Start it

```sh
npx ty ui
```

`ty ui` starts a local server, prints a link and opens it in your browser:

```text
Treeyard UI for shop: http://127.0.0.1:38211/?t=4f1c…
Press Ctrl+C to stop.
```

| Flag | What it does |
| --- | --- |
| `-p, --port <port>` | Port on 127.0.0.1. Default: a free port, or 7700 with `--machine`. |
| `--no-open` | Print the link but don't open a browser. |
| `--local` | Always run this project's own UI, even when the machine service runs. |
| `--network` | Also accept other computers on the local network for this run. See [Network access](/guide/network-access). |
| `--machine` | Serve every registered project, as the [machine service](/guide/machine-service) does. |
| `--quiet` | Don't print the session link. |

The full list is in the [CLI reference](/reference/cli#ty-ui).

### Which UI opens

When the [machine service](/guide/machine-service) runs and its version fits the version your project pins, `ty ui` doesn't start a second server.
It registers the project with the service, prints the service's link for that project and opens it:

```text
The machine service (1.4.2) serves shop: http://127.0.0.1:7700/?t=…&project=3a9f0c12de
```

When the project pins a version outside the service's range, `ty ui` says so and runs the project's own copy instead.
`--local` and `--network` always run the project's own copy.

The [desktop app](/guide/desktop-app) shows the same UI in its own window, for every registered project.

### The session token

Every UI link carries a random session token (`?t=…`).
When you open the link, the server moves the token out of the address, and the page keeps it in that browser tab only and sends it with every request.
The token is never stored in a cookie.

A reload keeps working, but a new tab or window opened without the link shows "This session is locked".
Open the link that `ty ui` printed again.
Each run of `ty ui` in a project makes a new token.
The machine service keeps its token in `~/.treeyard/service.json` and the desktop app in `~/.treeyard/desktop.json`, so their links stay the same across restarts.

::: tip
`ty ui` binds 127.0.0.1 only, unless [network access](/guide/network-access) is on, and refuses requests with an unknown `Host` or `Origin` header.
See [Security](/concepts/security) for the details.
:::

## Layout

The UI has three columns: the sidebar, a list, and the details of what you selected.
On a narrow window the sidebar folds behind the ☰ button and the details open over the list, with a back arrow.

### Sidebar

From top to bottom:

- **Project switcher.**
  The project's name; click it to switch between registered projects.
  In the machine service and the desktop app it also has **Add or set up a project…**; see [Add a project](#add-a-project).
  A project that pins a Treeyard version outside the running one is marked "version mismatch": you can look at it, but changes are off.
- **Search or run…** opens the [command menu](#command-menu).
- **Shortcuts** lists the [keyboard shortcuts](#keyboard-shortcuts).
- **Workspaces**, **Pull requests**, **Ports** and **Project settings**, then under **Stacks**: **Main stack**, **Orphaned**, **Caches**, **Updates**, **AI agents** and **Network**.
  Counters show the number of workspaces, open pull requests, port blocks in use, orphaned stacks, cache size and a new version.
- **Docker memory**: memory used out of Docker's limit, "Room for about N more stacks" (from `limits.memoryPerStack`) and "N of M stacks running" (from `limits.maxRunning`).
- **Run doctor** runs the same checks as `ty doctor`.
- The status line: Treeyard's version and how it runs (project install, machine service or desktop app), or a warning when Docker isn't running or the config doesn't load.

### Workspaces list

Workspaces are grouped by the state of their stack:

| Group | Meaning |
| --- | --- |
| Running | The stack is up. |
| Working | Treeyard is busy with it (a create, start, test run or similar), in this process or another one. |
| Stopped | No container of the stack runs; data and ports are kept. |
| No stack | The workspace has no services to run, for example a root-only workspace. |
| Unfinished | Creating it stopped at a failed step. |
| Removal unfinished | Removing it stopped at a failed step. |

Each row shows the key, a colored chip per repo, the title and a check or cross for the last test run.
The **＋ C** button opens the [New workspace dialog](#new-workspace).

Above the list, **Needs attention** collects what you should act on:

- Docker isn't running.
- The project's config doesn't load (with **Reload**) or the version doesn't match.
- The project's hooks or compose files are new or changed and need a review (**Review**).
- Workspaces whose branches were merged or deleted on origin (**Remove…**).
- AI agents found on this computer that could use Treeyard (**Set up** or **Not now**; offered once).
- Creates or removals that didn't finish (**Show**).

### Workspace details

The header of a selected workspace has **Start** or **Stop**, **Run tests** (or **Cancel run** while something runs), **VS Code**, and a **⋯** menu with:

- **Open in VS Code…**, **Open agent here** and **Open terminal here**
- **Copy environment as JSON** (the output of `ty env <KEY> --json`) and **Copy folder path**
- **Re-seed test data**
- **Add a repo…**
- **Remove workspace…**

The right-hand panel shows:

- **Status**: state, last test, and when the idle stack will be stopped (see [Housekeeping](/guide/housekeeping-and-caches)).
- **Stack**: the compose project name, the port block, memory, disk, whether images are reused, and **Write attach config** when the config has `debug` entries.
- **Branches**: each repo's branch, how far it is ahead of and behind its base, "base moved" when the base has new commits, and the number of changed files.
  **Pull** fast-forwards each branch to what was pushed; **Fetch** fetches origin and says how far each base moved.
- **Links**: one link per web port of the stack, the ticket in your tracker (from `tracker`), and when the workspace was created.

Right after you create a workspace, a "ready" note offers **Open in VS Code**, **Run tests** and **Copy environment**.

A workspace with a stack has six tabs.
A root-only workspace has only Services, Commands (when the project defines any) and Changes.

#### Services

A table of the stack's services, grouped as **App**, **Infrastructure** (collapsed; click **Show**) and **Optional** (collapsed while all are off).
For each app or optional service, **Docker** and **Off** choose where it runs, plus **Host** when the service has a `host` command; infrastructure always runs in Docker.
A service that runs on the host shows the command Treeyard runs for it, with **Copy**.

Host ports are editable in place: type a port inside the workspace's block and press Enter, or Escape to undo.
A running stack restarts what uses the port; a stopped one uses it on the next start.
**Open** opens a running web service.
The CLI equivalent is `ty set <KEY> <service> --run docker|host|off` or `--port ENV=port`; see [Services and ports](/guide/services-and-ports).

#### Tests

![The Tests tab of a workspace with a failing test](../images/tests.png)

Type a pattern and press Enter or **Run tests**; with an empty pattern the button reads **Run all tests**.
**Run all checks** runs `ty check` (lint, type checks and tests of every repo).
**Re-seed** resets the test data.
The output streams into the terminal pane; after a reload it shows the last run again.

Below, **Snapshots** lists the "after seed" data with **Reset to seed**, and your named snapshots with **Restore** and **Remove**.
Type a name and click **Save snapshot** to copy every volume of the stack; the stack pauses while it copies.
See [Tests and commands](/guide/tests-and-commands).

#### Commands

The project's named commands from `commands` in `treeyard.config.ts`, with the steps each runs.
Type arguments, click **Run**, and the output appears below; **Cancel run** stops it.
A command that can't run in this workspace says why.

#### Logs

Pick a **Service** to stream its logs; uncheck **Follow** to see only the latest lines.
Host services that Treeyard started appear here too.

#### Caches

**Reuse caches for this stack** turns shared images and snapshots on or off for this workspace from its next start, the same as `--no-cache`.
The table shows each image and snapshot, where it comes from, the key it runs now and what its next start would use: "same", or a new key with the reason ("Dockerfile, inputs or base image changed: builds again").
See [Caches and housekeeping](/guide/housekeeping-and-caches).

#### Changes

![The Changes tab with the files changed in each repo](../images/changes.png)

The changed files of the root and of each repo, the number of unpushed commits, and the pull request of each branch with its state, checks and review.
**Diff against base, all repos** opens one diff of every repo against its base, uncommitted changes included.
Treeyard never commits, pushes or opens pull requests; that stays with you.

## New workspace

Open the dialog with **C**, the **＋** button, **New workspace** in the command menu, or **Create workspace…** in the Pull requests view.

![The New workspace dialog](../images/new-workspace.png)

The fields, top to bottom:

- **From** (optional): paste a pull request link (it is looked up as soon as you paste it) or type a branch name and press Enter or **Find**.
  Treeyard looks for the branch in every repo, fills in the title and key, ticks the repos that have the branch and checks it out there.
  It warns when the branch is already checked out in another workspace and offers to open it.
  See [Reviewing pull requests](/guide/reviewing-pull-requests).
- **Title** (optional): used in the branch name.
- **Key** (optional): a ticket key such as `SHOP-142` or a short lowercase slug.
  A pasted ticket URL or branch name is reduced to its key.
  Left empty, Treeyard picks one: the title as a slug, or `review-<base>` for a workspace detached at a base, with `-2`, `-3`… when it is taken.
  The field shows the key it will use; under it you see the folder and stack name, or why the key is refused.
- **Repos and branches**: one row per repo.
  The root is always included; tick the repos the task touches.
  Each row has the branch name (default `feature/<KEY>-<title>`) and a base: "from main" (a new or existing branch), or "detached at main", "detached at develop"… for each offered base.
  Detached checks out that base as it is, without a branch, so the branch field is not needed; clearing the branch field does the same.
  Use it to review or try the current `develop` without creating a branch.

![A review workspace without a key or a branch](../images/review-workspace.png)

  A repo without a checkout in the main project is greyed out, with the `git submodule update --init` command to fix it.
- **Run** (click **Change** to open): for each service that has a `host` command, Docker, "Host (prints command)" or Off; each optional service Off or On; **Ports**: "Port block" or "Internal only"; **Caches**: "Reuse" or "Build everything".
  The summary next to **Run** shows the current choice, for example "port block · reuse caches".

### Preview and CLI equivalent

While you type, the dialog plans the workspace without changing anything and shows:

- the repos it includes, or that a root-only workspace starts no stack;
- the port block and the services of the stack, and which run on your machine;
- whether images are reused or built for this workspace;
- how much Docker memory the stack needs and how much is free;
- "Can't create yet:" and the first problem, when something blocks it.
  When the files the new workspace would check out aren't trusted yet, **Review…** opens the review.

Under the preview, **CLI** shows the equivalent `ty add` command, for example:

```sh
npx ty add SHOP-142 --title "Round order totals" root=feature/SHOP-142-round-order-totals api=feature/SHOP-142-round-order-totals
```

**Create workspace** stays disabled until the plan has no problems.

### Progress, retry and roll back

After **Create workspace**, the form gives way to a progress bar ("Step 3 of 9", "about 20 s left") and the list of steps, each ticked as it finishes.
**Cancel and roll back** stops the create and undoes the steps that ran.

When a step fails, the dialog shows the error and the log file, and keeps the finished steps until you choose:

- **Retry this step** continues from the failed step (`ty add <KEY> --resume`).
- **Roll back** removes what was made so far: the stack and volumes, worktrees, new branches without commits, and the port block (`ty add <KEY> --rollback`).

When the create failed before the workspace was recorded, there is nothing to keep, and **Back to the form** returns to the fields.

If you close the dialog instead, the workspace stays in the **Unfinished** group with **Retry from that step** and **Roll back**.
A removal that stops halfway stays in **Removal unfinished** with **Continue removal** (`ty rm <KEY> --resume`).

## Add a project

**Add or set up a project…** in the project switcher (or **Add project…** when there are none) opens a folder browser: go up with **↑**, open a folder by clicking it, or type a path.
Folders marked **git** are repositories and **treeyard** already have a config.
Choose the main checkout of a repository and press **Use this folder**.

![The Add project folder browser](../images/add-project.png)

- A folder with a `treeyard.config.ts` is added as it is, after a warning that its config is code that runs on this computer (the same as [`ty project add`](/guide/machine-service#projects)).
- Any other folder gets a setup form, filled in from what Treeyard reads in it without running anything: the name from the folder, the base branch from `origin`, the submodules as repos, and the compose files with their services and published ports.
  Adjust the port variables and offsets, the link of each service, which repo turns it on (or opt-in per workspace), and the memory, then press **Create config and add project**.
  Treeyard writes `treeyard.config.ts`, checks that it loads, and registers the project; commit the file like any other.

![Setting up a new project](../images/setup-project.png)

Browsing folders and setting up projects work only in Treeyard on the host, not in a [network session](/guide/network-access).

## Views

### Project settings

Edits the common properties of `treeyard.config.ts`: name, base branch, ticket link and caches; the workspaces folder and key pattern; repos with their path, base and the services they turn on; compose files and services with their ports, link, memory and optional label; the agent and terminal commands; and the limits.

![Project settings](../images/project-settings.png)

**Save** changes only what you edited and keeps the rest of the file as written, comments included; commands, checks, hooks and anything else stay in the file.
Before writing, Treeyard checks that the edited config loads and passes the same rules as `ty doctor`; it refuses to save when the file changed since you opened it, when a value you edited is computed in code, or when you rename a project that still has workspaces.
A config whose default export isn't an object literal is shown read only.
Saving changes a committed file, so the next workspace asks you to [trust](/concepts/how-it-works#trust) it again; existing workspaces keep the config of their own branch.

### Pull requests

Lists the open pull requests of the root and every repo, one entry per branch, so a change across three repos is one entry.
Select one to see a table with each repo's pull request, target branch, checks, review and author, then its description, changed files and diff.
**Create workspace…** opens the New workspace dialog with the branch filled in; when a workspace already has the branch, **Open workspace** goes there.
**From link…** opens the dialog with an empty From field, and **Reload** fetches the list again.
Filters above the list narrow it by repo, label, your review, whose it is (assigned to you, your review requested, opened by you) and draft; they are remembered per project, and **Clear** removes them.

The list comes from the GitHub CLI.
Without `gh`, or before `gh auth login`, the view says so; a pasted link or a branch name in the From field still works.

### Ports

![The Ports view: each workspace's block and every published port](../images/ports.png)

The list shows every 100-port block in use on this machine, with its workspace, including other projects' blocks, and the main stack's fixed ports.
The details, **All ports**, list each port with its service, owner and state: Listening, Reserved, "In use by another process" or Orphaned.
When another program holds a workspace's port, a note names the process and offers **Start SHOP-142 on a free port** (with the workspace key); Treeyard never stops a process it didn't start.
**Scan again** checks every port again.
The CLI equivalent is `ty ports`; see [Services and ports](/guide/services-and-ports).

### Main stack

The services, ports and state of your main checkout's own stack, which you still run with `docker compose`.
Treeyard only reads it, to show its ports and keep workspace ports away from them.
When it finds nothing, set `compose.mainProject` in `treeyard.config.ts` to the compose project name your main stack uses.

### Orphaned

Stacks labelled as Treeyard's whose workspace is gone: not in the registry, or its folder was deleted.
Each one says whether it still runs and which ports it holds, with **Remove stack and its data**.
The CLI equivalent is [`ty prune`](/guide/housekeeping-and-caches#orphaned-stacks).

### Caches

The images and seeded snapshots of this project, their key, size, the workspaces that use them and when they were made.
**Remove** deletes one unused cache, and **Remove unused (N GB)** all of them; the newest snapshot of each name is marked "base, kept".
The list pane shows whether `cache` in `treeyard.config.ts` turns reuse on for new stacks.
See [Caches and housekeeping](/guide/housekeeping-and-caches).

### Updates

The list pane shows the install mode and the update settings:

- **Check for updates**: on or off.
- **Channel**: Stable or Beta.
- **Install patch releases automatically**: machine service only.

The details show the running version, **Check now**, and what to do when a newer version exists.
That differs per install mode:

- **Project:** the command that updates the dev dependency, with **Copy**, and **Preview the config change**.
- **Machine service:** **Prepare 1.5.0**, then **Switch to 1.5.0**, and **Roll back to 1.4.1** while a previous version is installed.
- **Desktop app:** **Download 1.5.0**.

A breaking version keeps **Copy** (project) and **Prepare** (machine service) off until you tick that you have read the breaking change.
**Prepare** also stays off while an operation runs.
See [Updating](/guide/updating).

### AI agents

The AI agents found on this computer, whether each can use Treeyard, and **Set up**, **Update** or **Remove** per agent, with **Set up all**.
Below, **Manual setup** shows the MCP settings for any other agent, with **Copy**.
See [AI agents](/guide/ai-agents).

### Network

The switches for **Network access** and **Forward stack ports**, the links other computers open, the host names Treeyard accepts, and **New link…**.
See [Network access](/guide/network-access).

In a network session, opened from another computer, the status line says "network session".
The AI agents view is hidden there, and actions that run on the host's desktop, such as **VS Code** and **Open terminal here**, are off.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `C` | New workspace |
| `E` | Open the selected workspace in VS Code |
| `T` | Run tests in the selected workspace (its stack must be running) |
| `J` / `K` | Next / previous workspace |
| `P` | Ports |
| `R` | Pull requests |
| `⌘K` / `Ctrl K` | Command menu |
| `Esc` | Close a dialog or menu |
| `?` | The list of shortcuts |

Single-key shortcuts don't fire while you type in a field or while a dialog is open.
In the workspace tabs, the arrow keys, Home and End move between tabs.

### Command menu

`⌘K` (macOS) or `Ctrl K` opens the command menu.
Type to filter, use the arrow keys to move and Enter to run.

With a workspace selected, it starts with actions for that workspace: start or stop the stack, run tests, open in VS Code, re-seed, run each named command, copy the environment, add a repo and remove the workspace.
Then come general actions (new workspace, go to Ports, Pull requests or Caches, review a pull request or branch, check for updates, run doctor, keyboard shortcuts, review hooks and compose files, remove orphaned stacks), and a "Go to workspace" entry for every workspace.

## Deep links

The address bar always shows where you are, so a reload keeps it and you can bookmark or share a place in the UI:

| Address | Opens |
| --- | --- |
| `/?view=ports` | A view: `pulls`, `ports`, `main`, `orphans`, `caches`, `updates`, `agents` or `network` |
| `/?ws=SHOP-142` | A workspace, on its Services tab |
| `/?ws=SHOP-142&tab=tests` | A workspace tab: `services`, `tests`, `commands`, `logs`, `caches` or `changes` |
| `/?new=1` | The New workspace dialog |
| `/?project=<id>` | A project of the machine service; `ty project ls` prints the ids |

These parameters work on the session link too, so the link opens straight where you want:

```text
http://127.0.0.1:7700/?t=<token>&project=3a9f0c12de&ws=SHOP-142&tab=logs
```

A new tab still needs the token, so share a deep link only together with the session link, and only with yourself.
