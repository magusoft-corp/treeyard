# How it works

This page explains what Treeyard does on disk, in Git and in Docker when you create, start and remove a workspace.
You don't need it to use Treeyard, but it helps when something goes wrong or when you design a project's config.

## One core, three front ends

The `ty` command, the web UI and the MCP server for AI agents are thin layers over one core library.
They call the same functions to plan, create, start, test and remove workspaces, so they apply the same checks and write the same records.

```
 ty (CLI)      ty ui (web UI, machine service, desktop app)      ty mcp (AI agents)
     \                         |                                   /
      +------------------------+----------------------------------+
                               |
                     core: Project, registry, journal,
                     git, compose, ports, trust, caches
                               |
                 ~/.treeyard   +   git   +   docker compose
```

The core keeps no state in memory that other processes need.
Everything shared lives in files under `~/.treeyard` (or `TREEYARD_HOME`), written atomically and, where two processes could race, under a file lock.
A workspace you create in the CLI therefore shows up in the UI at once, and an agent sees the ports the UI reserved.

Commands find the project by walking up from the current folder to the nearest `treeyard.config.ts`.
From inside a workspace, or inside a repo worktree of a workspace, they resolve the main checkout through Git, so every command works from wherever you are.

## Layout on disk

A workspace is a folder under the workspaces directory, by default `../treeyard/<name>/` next to the main checkout ([`workspaces.dir`](/reference/configuration#workspaces)).

```
~/code/shop/                          main checkout (your normal clone)
├── treeyard.config.ts
├── docker-compose.treeyard.yml
└── services/
    ├── api/                          submodule, initialised
    └── web/                          submodule, initialised

~/code/treeyard/shop/                 workspaces directory
└── SHOP-142/                         worktree of the root repo, branch feature/SHOP-142-…
    ├── treeyard.config.ts            this branch's own copy
    ├── docker-compose.treeyard.yml
    ├── SHOP-142.code-workspace       written by ty code / ty debug
    ├── config/local.env              written by `files` (git-ignored)
    └── services/
        ├── api/                      worktree of ~/code/shop/services/api
        └── web/                      empty folder: not part of this workspace

~/.treeyard/                          machine-wide state
├── registry.json                     every workspace and its port block
├── registry.lock
├── journal/shop--SHOP-142.json       steps of a create or removal in progress
├── logs/shop/SHOP-142/               create.log, start.log, <service>.host.log, last-test.log
├── stacks/ty-shop-shop-142/          treeyard.override.yml
├── trust.json, trust/                what you trusted, and the trusted texts
└── projects.json, config.json, …
```

[Files and folders](/reference/files) lists everything Treeyard writes.

Each workspace also has a Docker Compose stack named `ty-<name>-<key>`, with its own containers, network and volumes.
Treeyard runs Compose with the root worktree as project directory, so relative paths in the compose file point into the workspace.
See [Compose file rules](/reference/compose-file#how-treeyard-runs-the-stack).

## Nested worktrees

The root repo of a workspace is a normal `git worktree` of the main checkout.
Git leaves the submodule folders in a new worktree empty.

For each repo you choose, Treeyard runs `git worktree add` from that repo's own checkout in the main project:

```sh
git -C ~/code/shop/services/api worktree add --no-track -b feature/SHOP-142-round-totals \
  ~/code/treeyard/shop/SHOP-142/services/api origin/main
```

The repo worktree shares the objects of the main checkout's repo, so nothing is cloned and creating a workspace takes seconds.
Repos you didn't choose stay empty folders, and the services they turn on don't start.
You can add a repo later with [`ty add-repo`](/reference/cli#ty-add-repo).

This layout has a few consequences that Treeyard handles for you:

- **Branches.**
  A new branch is called `feature/<KEY>` plus a slug of up to four words of the title, and starts from the repo's base branch (from `origin` after a fetch, when the repo has one).
  When a branch of that name already exists, locally or on `origin`, Treeyard checks it out instead of making a new one.
  Git won't check one branch out in two worktrees, so a branch that is already checked out elsewhere needs a detached worktree instead.
- **Submodule pointers.**
  The root worktree sees each repo worktree on a feature branch as a moved submodule pointer.
  Treeyard ignores submodule pointers when it checks for uncommitted changes, and never commits them.
- **Removal.**
  Git refuses to remove a root worktree whose submodule folders are missing, so Treeyard puts the empty folders back first.
  If someone ran `git submodule update --init` inside the root worktree, Git refuses too; Treeyard then checks those submodules for uncommitted changes, unpushed commits and stashes, and deletes the folder only when nothing would be lost.
- **Git version.**
  Nested worktrees need Git 2.38 or newer; [`ty doctor`](/reference/cli#ty-doctor) checks it.

The [nested worktrees spike](/contributing/spike-nested-worktrees) records how Git behaves with this layout, and CI runs it on every supported platform.

## Ports

Every workspace gets its own block of 100 host ports:

```
block of slot n = 20000 + n × 100  …  20000 + n × 100 + 99        n = 1 … 126

slot 1 → 20100–20199     slot 2 → 20200–20299     …     slot 126 → 32600–32699
```

All blocks lie below 32768, so they stay out of Linux's ephemeral port range, where the system picks ports for outgoing connections.

Each entry of [`compose.services.<name>.ports`](/reference/configuration#ports) maps an environment variable to an offset from 1 to 99 in the block.
With `API_PORT: 1`, the workspace on slot 1 gets `API_PORT=20101`.
The compose file publishes `127.0.0.1:${API_PORT}:3000`, so the same file works for every workspace.

### The registry and its lock

Blocks are recorded in `~/.treeyard/registry.json`, which every project on the machine shares.
A new workspace takes the first slot that no workspace uses and that no orphaned Treeyard container still publishes ports in.

Every change to the registry is a read, modify and write under the lock file `registry.lock`:

- The lock file holds the owner's process id, a random token and the process's start time.
  It is written aside and hard-linked into place, so it appears complete or not at all.
- A lock whose owner has died, or whose process id now belongs to another program, is taken over safely; a live lock is never removed.
- A process that can't get the lock within 15 seconds gives up with the id of the process that holds it.

So two `ty add` commands, a `ty add` and the UI, or two projects never get the same ports.
CI runs 10 rounds of 30 processes reserving blocks at once to prove it.

### Port conflicts

Before each start, Treeyard tries to bind each port the stack publishes on `127.0.0.1`.
When another process holds one, Treeyard:

1. shows which process holds it (`ss` on Linux, `lsof` on macOS), and never stops it,
2. moves that variable to the next free port in the same block, skipping the offsets other variables use,
3. writes the `files` templates again with the new port, and starts.

A port taken between the check and Docker's bind is handled the same way, up to three attempts.
The move is saved with the workspace, so the port stays the same on later starts; [`ty set KEY <service> --port ENV=port`](/reference/cli#ty-set) moves one by hand.

A workspace created with `--no-ports` has no block at all: its services publish nothing on the host, and its port variables are `0`.

## Creating and removing safely

Creating a workspace touches Git, the file system, Docker and the registry, and any of them can fail halfway.
Treeyard therefore runs a create or a removal as a list of steps and records each step in a journal, `~/.treeyard/journal/<name>--<KEY>.json`.

A create runs these steps, leaving out the ones the config or the flags don't need:

| Step | What it does |
| --- | --- |
| `reserve` | Records the workspace and its port block in the registry |
| `fetch` | Fetches `origin` in the root and each chosen repo |
| `root` | Adds the root worktree |
| `repo:<name>` | Adds each chosen repo's worktree |
| `files` | Fills templates and copies local secrets ([`files`](/reference/configuration#files)) |
| `check` | Checks the resolved compose config ([rules](/reference/compose-file)) |
| `images` | Builds or reuses images ([`images`](/reference/configuration#images)) |
| `restore` | Restores cached snapshots whose inputs match |
| `start` | Starts the services |
| `seed` | Runs the `seed` command, unless every snapshot was restored |
| `snapshot` | Saves snapshots of the seeded data for reuse |
| `postCreate` | Runs the `postCreate` hooks |

Before a step creates anything, the journal records what it is about to create: the worktree path, the branch it makes, the commit it starts from.
After the step, the journal marks it done.

When a step fails, the finished steps stay as they are and you choose:

- **Retry** the step (`ty add KEY --resume`, or Retry in the UI).
- **Roll back** (`ty add KEY --rollback`, or Roll back in the UI): the finished steps are undone in reverse order.
- **Keep** the workspace as it is and decide later.

Without a terminal, `ty add` rolls back by itself so nothing is left behind, unless you pass `--keep`.
An interrupted create, for example after a crash or a reboot, continues with `ty add KEY --resume` from the first step that isn't done.

A rollback is careful about your work:
it removes a worktree only when it has no uncommitted changes and no commits that only exist on a detached HEAD, and it deletes a branch only when Treeyard created it and it has no new commits.

A removal also runs as journaled steps:

1. `preRemove` hooks (a failure is logged and the removal continues),
2. `docker compose down --volumes` for the stack,
3. each repo worktree,
4. the root worktree,
5. the port block.

Treeyard refuses to start a removal while any worktree has uncommitted changes, so a stack's volumes are never removed for a removal that would stop later.
It warns about unpushed commits and keeps every branch.
An interrupted removal continues with [`ty rm KEY --resume`](/reference/cli#ty-rm).

Treeyard never commits, pushes or forces anything in Git.

Only one operation runs on a workspace at a time.
Within one process Treeyard keeps a list of busy workspaces; across processes, the journal records the process id and start time of the process that runs a step, and other processes refuse to change the workspace while that process is alive.

## Images

Building an image for every workspace would be slow, and sharing your main stack's image would mix branches.
Images declared in [`images`](/reference/configuration#images) are built once per content hash instead.

The hash is a SHA-256 over:

- the Dockerfile,
- each file in `inputs`, such as the package manifest and the lock file,
- the digest of each base image in a `FROM` line (Treeyard pulls a base image it doesn't have),
- the platform, for example `linux/amd64` or `linux/arm64`.

The tag is `treeyard/<name>-<image>:<first 16 hex characters of the hash>`, for example `treeyard/shop-api:4f1c9a0b2d3e5f60`.
A workspace whose hash matches an existing image reuses it; otherwise Treeyard builds it, with labels that mark it as Treeyard's.
The tag goes into the workspace environment as the image's `env` variable, and the compose file uses it as `image: ${API_IMAGE}`.

Your main stack's tags are never used or changed.
With caches off (`cache: false`, or `--no-cache` on `ty add` and `ty start`), a workspace builds its own image without Docker's build cache, tagged `<key>-<hash>`, and removes it with the workspace.

## Trust

The config, the compose files and the templates come from the repo, and they decide which commands Treeyard runs on your machine.
A branch you check out, or a pull request you review, can change them.
Treeyard therefore runs nothing from them until you have seen and accepted that exact content.

The trusted set of a project is:

- `treeyard.config.ts`, with its commands and hooks,
- every file in `compose.files`,
- every template in `files`.

Treeyard hashes these files together.
When the hash is new, it shows the files the first time, or a diff against the last version you trusted, and asks you to trust them, in the terminal or in the UI.
[`ty trust`](/reference/cli#ty-trust) does the same at any time, and `--trust` on `ty add`, `ty review` and `ty start` accepts without asking.
What you trusted is kept per project in `~/.treeyard/trust.json`, with a copy of each trusted text under `~/.treeyard/trust/` for later diffs.

A few rules follow from this:

- **New workspaces** are reviewed at the commit they will check out, before anything is created.
- **A branch's own config** is TypeScript, and loading it runs it.
  Treeyard loads a workspace's `treeyard.config.ts` only when its text equals the main checkout's or was trusted.
  Until then, lists and status views use the main checkout's config, and anything that would run a command asks you to trust it first.
- **The main checkout's config** is loaded as your own code, like a script in `package.json`.
- **Agents and other computers can't trust.**
  The MCP server and [network sessions](/concepts/security#network-mode) refuse to trust on your behalf; they ask you to run `ty trust`.
- **Untrusted `preRemove` hooks** are skipped, so you can always remove a workspace.

See [Security](/concepts/security#trust-prompts) for what trust does and doesn't protect against.

## Snapshots and seeding

Seeding test data can take minutes.
[`snapshots`](/reference/configuration#snapshots) lets new stacks with the same inputs start from data that was already seeded.

The snapshot key is a hash of:

- the image ID of the service that owns the data,
- the contents of `inputs`, such as migrations, seeders and index mappings (folders are read recursively),
- the steps of the command that seeds (`after`, default `seed`),
- the platform.

On create, Treeyard looks for a shared snapshot volume with that key, `treeyard-snap-<name>-<snapshot>-<key>`:

- **Found:** before the stack starts, its contents are copied into the stack's own fresh volume, and seeding is skipped.
- **Not found:** the stack starts empty, the seed command runs, and Treeyard stops the service, copies the seeded volume into a new shared snapshot and starts the service again.

Copies run in a small helper container (`alpine:3.20`) without network, and keep file owners and modes.
Each stack gets its own copy; no database is shared live between stacks.
A branch that changes an input gets a different key, so it is seeded fresh and saves its own snapshot.

[`ty seed KEY`](/reference/cli#ty-seed) resets a running stack to its snapshot, or seeds it when none matches; `--fresh` always runs the seed command.
[`ty snapshot save`](/reference/cli#ty-snapshot) keeps named copies of every volume of one stack, removed with the workspace.
With caches off, a stack neither restores nor saves shared snapshots.

The Caches tab of a workspace shows the image and snapshot keys the stack runs now and the ones its next start would use, so a changed input shows before it rebuilds or reseeds.

## Services on the host

A service with a [`host`](/reference/configuration#host) command can run on your machine instead of in Docker, for example to use a debugger or a fast file watcher.
Choose it per workspace with `--run api=host`, `ty set` or the Services tab.

On start, Treeyard:

1. starts the services the host service `depends_on` in Docker,
2. checks that the service's ports are free,
3. starts the command in the repo's worktree, with the workspace environment plus `host.env`, detached in its own process group,
4. appends its output to `~/.treeyard/logs/<name>/<KEY>/<service>.host.log`, which `ty logs` and the Logs tab show,
5. waits until it accepts connections on its `http` port (or its first port), for up to 60 seconds, and fails early with the end of the log when the process exits.

Treeyard records each process's id and start time.
Before it signals a process, it checks that the process with that id still has the same start time, so it never stops a program that reused the id.
Stopping sends `SIGTERM` to the process group, then `SIGKILL` after 10 seconds.

## Housekeeping

Every five minutes, while `ty ui`, the machine service or the desktop app runs, Treeyard:

- stops stacks that have been idle longer than [`limits.idleStopMinutes`](/reference/configuration#limits) (default 120); starting a stack, running a test or a command and reading its environment count as activity,
- lists workspaces whose branches were merged or deleted on the remote, so the UI can suggest removing them,
- evicts unused cached images and snapshots older than `cacheMaxAgeDays`, then the oldest unused ones while the total is above `cacheMaxGb`; the newest snapshot of each name always stays.

[`ty housekeep`](/reference/cli#ty-housekeep) runs the same once.
`ty start` refuses to run more than `limits.maxRunning` stacks at once (default 3) unless you pass `--force`.

Treeyard finds its own containers, volumes and images by the `dev.treeyard.*` labels it adds.
A labelled stack whose workspace is gone from the registry, or whose folder was deleted, is an orphan; the Ports view shows it and [`ty prune`](/reference/cli#ty-prune) removes it.
See [Housekeeping and caches](/guide/housekeeping-and-caches).
