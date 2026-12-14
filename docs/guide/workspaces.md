# Workspaces

A workspace is one task: a worktree of the root repo, worktrees of the repos the task touches, and its own Docker Compose stack on its own block of ports.
This page covers creating, inspecting, updating and removing workspaces, from the command line and from the web UI.

![The Treeyard web UI with four workspaces of the example shop project](../images/hero.png)

## Create a workspace

`ty add` takes a key and, optionally, one argument per repo:

```sh
ty add <KEY> [root=<branch>] [<repo>=<branch>[@<base>|@detached]]... [options]
```

```sh
ty add SHOP-142                                     # root only, no stack
ty add SHOP-142 api web --title "Round order totals"
ty add SHOP-142 api=@develop                        # new branch from develop
ty add SHOP-142 root=feature/totals api=feature/totals
ty add SHOP-142 api web=@detached                   # web at its base, no branch
ty add fix-login api=fix/login@release/2.4
```

Treeyard shows the plan first: the folder, each repo with its branch and how it gets it, the stack with its port block and the memory it needs.
Then it runs the steps one by one and prints the service URLs and the folder when the workspace is ready.

A workspace with only the root has no stack: nothing starts until you [add a repo](#add-a-repo-later).
The stack's services come from the repos you choose, so `ty add SHOP-142 api` starts the services the `api` repo turns on and the infrastructure they depend on.

### Repo arguments

Each argument names a repo from `repos` in [`treeyard.config.ts`](/reference/configuration), or `root`:

| Argument | Meaning |
| --- | --- |
| `api` | Include `api` on the default branch name |
| `api=<branch>` | Include `api` on that branch |
| `api=@<base>` | Default branch name, created from `<base>` when it is new |
| `api=<branch>@<base>` | That branch, created from `<base>` when it is new |
| `api=@detached` | Detached HEAD at the repo's base, no branch |
| `api=<branch>@detached` | Detached HEAD at that branch, as `origin` has it (the local branch when `origin` doesn't have it) |
| `root=…` | The same forms for the root repo, which is always part of the workspace |

A leading `refs/heads/` or `origin/` in a branch name is dropped.
A repo can only join a workspace when it has its own checkout in the main project: an initialised submodule or a nested repo.
For a submodule that isn't initialised, run `git submodule update --init <path>` in the main checkout first.

### Options

| Option | Effect |
| --- | --- |
| `-t`, `--title <title>` | Title shown in the UI and used in the default branch name |
| `--run <service>=docker\|host\|off` | Where a service runs; separate several pairs with commas. See [Services and ports](/guide/services-and-ports#run-a-service-on-the-host) |
| `--with <services>` | Turn on optional services, comma-separated |
| `--no-ports` | Internal only: no port block and no host ports |
| `--no-cache` | Build images for this workspace only and skip shared snapshots |
| `--no-start` | Create the worktrees and files without starting the stack |
| `--dry-run` | Show the plan and the steps without changing anything |
| `--keep` | On failure, keep the finished steps instead of rolling back |
| `--trust` | Trust the project's hooks, compose files and templates without asking |
| `--resume` | Continue an unfinished create |
| `--rollback` | Undo an unfinished create |
| `-v`, `--verbose` | Print the output of every command |

`--run` and `--with` take several values, so put the repo arguments before them.
The full list, with every other command, is in the [command reference](/reference/cli#ty-add).

### Keys

A key is a ticket key such as `SHOP-142` or a lowercase slug such as `fix-login`.
It names the workspace folder, the compose project and, by default, the branch.

- A ticket key in any case is upper-cased: `shop-142` becomes `SHOP-142`.
- A pasted ticket URL or branch name works: Treeyard takes the last ticket key in it, so `https://tracker.example.com/browse/SHOP-142` and `feature/SHOP-142-totals` both become `SHOP-142`.
- By default a key must match `^(?:[A-Z][A-Z0-9]*-\d+|[a-z0-9][a-z0-9-]{0,40})$`; set `workspaces.keyPattern` in the config to change that.
- A key can't contain `/`, `\` or `..`, and it can't be used twice in a project.

The workspace lives in `<workspaces dir>/<KEY>/`, which defaults to `../treeyard/<project name>/<KEY>` next to the main checkout (`workspaces.dir` in the config).
Its stack is the compose project `ty-<project name>-<key>`, lower-cased.

### Branch names and bases

Without a branch in the argument, every repo gets the same branch name:

- `feature/<KEY>` without a title, for example `feature/SHOP-142`;
- `feature/<KEY>-<slug>` with a title, where the slug is the first four words of the title in lowercase, for example `feature/SHOP-142-round-order-totals`.

A new branch starts from the repo's base: `@<base>` in the argument, else `base` of that repo in the config, else the project's `base`, else `main`.
The root's base is the project's `base`, else `main`.

### How a branch is resolved

While creating, Treeyard first fetches `origin` for every chosen repo, then decides for each one:

1. A local branch of that name exists: the worktree checks it out as it is.
2. Only `origin/<branch>` exists: Treeyard creates the local branch, tracking `origin`.
3. Neither exists: Treeyard creates a new branch from the base, using `origin/<base>` when it exists and the local base otherwise.

A repo without an `origin` remote uses its local branches.
The plan shown before creating uses the refs as they are, without fetching, so a branch pushed since your last fetch shows up as new there.

Git checks a branch out in only one folder at a time.
When the branch is already checked out, in the main checkout or in another workspace, the plan says so and asks you to choose detached instead, for example `api=feature/totals@detached`.

### Before anything runs

The plan refuses to start, and lists the reasons, when:

- the key is invalid or already used, or its folder already exists;
- another stack, an orphaned stack or leftover volumes already use the stack name;
- a branch name is invalid, a base doesn't exist or a branch is checked out elsewhere;
- a repo has no checkout in the main project;
- Docker isn't running and the stack should start (pass `--no-start` to create without it);
- the hooks, compose files and templates at the commit the root will check out haven't been trusted yet.

Trust is asked once and again whenever those files change.
In a terminal Treeyard shows the files and asks; without a terminal it stops, and you run `ty trust` or pass `--trust`.
See [Security](/concepts/security) for what trust covers.

When the services declare more memory than Docker has free, Treeyard warns but still creates the workspace.

::: tip Check first
`ty add … --dry-run` prints the plan and every step it would run, without reserving ports or touching git.
:::

### What creating does

The steps, in order, skipping those the workspace doesn't need:

1. Reserve the port block in the registry (or register an internal-only workspace).
2. Fetch `origin`.
3. Create the root worktree.
4. Add each repo worktree.
5. Fill config templates and copy local files (`files` in the config).
6. Check the resolved compose config.
7. Build or reuse service images.
8. Restore cached snapshots whose inputs match.
9. Start the services.
10. Seed the test data, unless it was restored.
11. Save snapshots of the seeded data for reuse.
12. Run `postCreate` hooks.

Steps 7 to 12 run only when the stack starts during creation.
Starting counts against the running-stack limit (`limits.maxRunning`, 3 by default), so stop another stack first when the limit is reached.
[Tests and commands](/guide/tests-and-commands#seed-data) explains seeding and snapshots.

## When creating fails

Every step is recorded in a journal with what it created, so a failed create can continue or be undone.

In a terminal, Treeyard asks:

```
[r]etry this step, roll [b]ack, or [k]eep as is?
```

Without a terminal it rolls back, so nothing is left behind, unless you passed `--keep`.
The log stays, and the UI and `ty ls` show the failed create until you dismiss it or create the key again.
With `--keep`, or after choosing keep, the workspace stays in the state Create failed, and you decide later:

```sh
ty add SHOP-142 --resume     # continue from the failed step
ty add SHOP-142 --rollback   # undo the finished steps
```

Rolling back removes the stack and its volumes, the worktrees, the images built only for this workspace and the port block.
It deletes a branch only when Treeyard created it and it has no new commits; a branch with commits is kept.
It refuses to remove a worktree with uncommitted changes or with commits on a detached HEAD that no branch or remote has.

The log of each run is in `~/.treeyard/logs/<project>/<KEY>/`; the error message gives its path.

## Add a repo later

```sh
ty add-repo SHOP-142 web
ty add-repo SHOP-142 web=feature/totals@develop
ty add-repo SHOP-142 web=@detached
```

The argument takes the same forms as in `ty add`, and the branch resolves the same way.
The default branch name uses the workspace's title, as at creation.
The new repo's services join the stack on its next start: run `ty start SHOP-142`.

## See your workspaces

```sh
ty ls                 # one line per workspace
ty ls --json          # everything, including ahead/behind and changes
ty status SHOP-142    # one workspace in detail
```

`ty ls` shows the key, state, port block, branches, last test result and title.
The states are:

| State | Meaning |
| --- | --- |
| Running | At least one service of the stack runs |
| Stopped | The stack exists but nothing runs |
| No stack | Root only, or no service is selected |
| Working | An operation (creating, start, test, removal…) is running |
| Create failed | Creating stopped; resume or roll it back (the web UI calls it Create unfinished) |
| Removal unfinished | Removing stopped; continue with `ty rm --resume` |

`ty status` adds, for each repo, how far its branch is ahead and behind its base, "base moved" when the base has new commits, and the number of changed files.
It lists each service with where it runs, its state and its ports, and an unfinished operation with the step that failed.

`ty env <KEY>` prints the workspace's environment variables; `ty env <KEY> --json` gives paths, branches, ports, URLs and commands for scripts and agents.
See [Environment variables](/reference/environment).

## Start and stop the stack

```sh
ty start SHOP-142
ty stop SHOP-142
```

`ty start` checks trust, the compose config and free ports, starts the services and waits until they are healthy, then runs `postStart` hooks and prints the service URLs.
It also starts services that run on the host and stops services that are no longer selected.

| Option | Effect |
| --- | --- |
| `--no-cache` | Build images for this workspace only, from now on |
| `--cache` | Reuse shared images again |
| `--force` | Start even when `limits.maxRunning` stacks already run |
| `--trust` | Trust changed hooks and compose files without asking |
| `-v`, `--verbose` | Print compose output |

`ty stop` stops the containers and any host processes.
The data in the volumes and the port block are kept, so the next start continues where you left off.
Stacks idle for `limits.idleStopMinutes` (120 by default) are stopped by housekeeping; see [Caches and housekeeping](/guide/housekeeping-and-caches).

## Keep branches current

```sh
ty fetch SHOP-142
```

`ty fetch` fetches `origin` in every repo of the workspace and shows, per repo, whether it is up to date with its base or how many commits behind it is.
Treeyard never rebases or merges your branches; rebase when you are ready.

When someone else pushes to the branches you work on, `ty pull <KEY>` fast-forwards them; see [Reviewing pull requests](/guide/reviewing-pull-requests#update-after-the-author-pushes).

## Diff and pull requests

```sh
ty diff SHOP-142          # one diff of every repo against its base
ty diff SHOP-142 --stat   # only the file summary
ty pr SHOP-142            # pull request of each branch
```

`ty diff` compares each repo with the merge base of its base branch and includes uncommitted and untracked files.
Submodule pointers in the root are left out, because repo worktrees on feature branches always show up there.

`ty pr` reads the pull request of each branch through the GitHub CLI (`gh`) and shows its number, state, checks and review decision.
It only reads: commits, pushes and pull requests stay with you.
Without `gh` it says so and shows no pull requests.

## Open the workspace

### VS Code

```sh
ty code SHOP-142               # the multi-root workspace
ty code SHOP-142 --folder      # only the first repo's folder
ty code SHOP-142 --folder web  # only the web folder
ty code SHOP-142 -r            # reuse the current window
```

Treeyard writes `<KEY>.code-workspace` into the root worktree, with the root and each repo as folders and the [debugger attach configs](/guide/services-and-ports#debug-a-service), then opens it.
Opening the root worktree means agent instructions and launch configs come from this branch.
When `code` isn't on your `PATH`, Treeyard prints the command to run after you install it.

### Terminal

```sh
ty terminal SHOP-142
```

This opens a terminal in the root worktree.
Treeyard uses `terminal.run` from the config when set (<code v-pre>{{TY_ROOT}}</code> is the root worktree); otherwise Terminal on macOS, and on Linux the first it finds of GNOME Terminal, Konsole, kitty, WezTerm, Alacritty, Xfce Terminal, foot and `x-terminal-emulator`.

### An AI agent

```sh
ty agent SHOP-142
```

This starts the command in `agent.run` (default `claude`) in the root worktree, in your terminal, so the branch's agent instructions, skills and hooks load.
To let agents create and use their own workspaces, see [AI agents](/guide/ai-agents).

## Remove a workspace

```sh
ty rm SHOP-142
ty rm SHOP-142 --yes      # don't ask
```

Treeyard first shows what it will remove:

- a note when its branches were merged or deleted on `origin`;
- the folder and the stack's volumes;
- the steps, in order:
  1. run `preRemove` hooks;
  2. stop the stack and remove its volumes, its named snapshots and the images built only for it;
  3. remove each repo worktree;
  4. remove the root worktree;
  5. free the port block.

Then it asks for confirmation; without a terminal, pass `--yes`.

### Safety checks

Removal refuses, before any step runs, when a worktree holds work that would be lost:

- uncommitted changes, including untracked files;
- commits on a detached HEAD that no branch or remote has;
- work in submodules someone initialised inside the root worktree.

Submodule pointers in the root and the files Treeyard wrote itself (templates, copied files, the `.code-workspace` file) don't count as changes.
Commit, stash or discard the changes and run `ty rm` again.

Unpushed commits on a branch only give a warning, such as `api is 2 ahead`: the branches stay in git, only the folders go.
Treeyard never deletes a branch when removing a workspace, and never commits, pushes or forces anything.

A failing `preRemove` hook is logged and removal continues; hooks that aren't trusted are skipped.

### When removal stops

When a step fails, the finished steps are saved and the workspace shows Removal unfinished.
Fix the cause and continue:

```sh
ty rm SHOP-142 --resume
```

Running `ty rm SHOP-142` again also continues an unfinished removal.
A workspace whose creation failed can be removed with `ty rm` as well.

## In the web UI

Everything above is also in [the web UI](/guide/web-ui) (`ty ui`), which calls the same core as the CLI.

![The New workspace dialog](../images/new-workspace.png)

- **New workspace** (`C`) opens a dialog with the title, the ticket key, and one row per repo with its branch and base.
  The base list offers the configured base and common long-lived branches, plus a detached choice.
  The Run section sets where services run, optional services, a port block or internal only, and caches.
  The dialog shows the plan and the equivalent `ty add` command before anything runs, then each step while it creates.
  On failure it offers Retry this step and Roll back; Cancel and roll back stops a running create.
- **The workspace page** has Start or Stop, Run tests and VS Code in its header, and the branches with Pull and Fetch in its side panel.
- **The ⋯ menu** has Open in VS Code, Open agent here, Open terminal here, Copy environment as JSON, Copy folder path, Re-seed test data, Add a repo and Remove workspace.
  Open agent here shows the command to run in a terminal instead of starting it.
- **The Changes tab** lists the changed files of each repo with its pull request, and Diff against base, all repos.
- **Remove workspace** shows the same checks and steps as `ty rm` and follows each step; an unfinished create or removal shows a banner with Retry from that step, Roll back or Continue removal.

![The Changes tab with the files changed in each repo](../images/changes.png)
