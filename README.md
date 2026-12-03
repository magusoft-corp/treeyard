# Treeyard

Treeyard gives each development task its own checkout and its own Docker Compose stack, created and removed in one step.
A workspace is a git worktree of your root repo plus worktrees of the repos or submodules the task touches, with an isolated stack on its own block of ports.
You drive it from the `ty` command or from a local web UI (`ty ui`).

It works with any project that runs its local stack with Docker Compose: a single repo, or a root repo with submodules or nested repos.
Each project describes itself in a committed `treeyard.config.ts`; Treeyard knows nothing else about your project.

- **Start a task without touching the current one.** Your main checkout and main stack keep running.
- **Run a branch's tests against its own database.** Every workspace has its own containers and volumes.
- **Work on several tasks at once,** including AI agents in their own workspaces, without shared ports or data.
- **Leave nothing behind.** Removing a workspace removes its stack, volumes, worktrees and port block, in that order.

## Requirements

- Linux on x64, or macOS on Apple silicon (arm64). Linux on arm64 and macOS on Intel aren't supported yet.
- Node.js 22.12 or newer.
- Git 2.38 or newer.
- Docker with Compose v2.24 or newer (Docker Desktop, OrbStack or Colima all work).

Run `npx ty doctor` to check a machine.

## Install

Add Treeyard to the project as a dev dependency, so everyone runs the same version:

```sh
npm install -D treeyard      # or: pnpm add -D treeyard / yarn add -D treeyard
npx ty init                  # writes a starter treeyard.config.ts
npx ty doctor
```

Commit `treeyard.config.ts`, your Treeyard compose file and the updated `package.json` and lock file.
Every command below works as `npx ty …`, `pnpm ty …` or `yarn ty …`.

Each release is also on GitHub, as `@magusoft-corp/treeyard` in GitHub Packages and as a package file on the [releases page](https://github.com/magusoft-corp/treeyard/releases) with a build provenance attestation.
GitHub Packages needs a token with `read:packages`, even for public packages:

```sh
echo "@magusoft-corp:registry=https://npm.pkg.github.com" >> .npmrc
npm install -D treeyard@npm:@magusoft-corp/treeyard    # keeps the name treeyard, so imports and ty stay the same
```

Check a downloaded package file with `gh attestation verify treeyard-<version>.tgz --repo magusoft-corp/treeyard`.

## Quick start

```sh
npx ty add SHOP-142 api=@main web --title "Round order totals"   # create
npx ty ls                                                         # list
npx ty test SHOP-142 checkout/totals.spec.ts                      # run tests in its stack
npx ty env SHOP-142 --json                                        # paths, ports, URLs for scripts and agents
npx ty rm SHOP-142                                                # remove everything
npx ty ui                                                         # the web UI
```

`ty add` creates `../treeyard/<project>/SHOP-142/` as a worktree of the root repo on a new branch `feature/SHOP-142-round-order-totals`.
Inside it, `services/api` and `services/web` become worktrees of their main checkouts (nothing is cloned), and the stack `ty-<project>-shop-142` starts on ports `20100–20199`.

## Configuration

`treeyard.config.ts` sits in the root of the main checkout.
Workspaces use the config of their own branch, so a branch can change its stack.

```ts
import { defineConfig } from 'treeyard';

export default defineConfig({
  name: 'shop',                       // used in stack names: ty-shop-<key>
  base: 'main',                       // base branch of the root repo

  repos: {                            // repos a workspace can include: submodules or nested repos
    api: {
      path: 'services/api',           // path inside the root repo
      base: 'main',
      services: ['api'],              // compose services this repo turns on
      checks: {                       // run in order by `ty check`
        lint: { service: 'api', run: ['npm', 'run', 'lint'] },
        test: 'test',                 // a check can name a command
      },
    },
    web: { path: 'services/web', services: ['web'] },
  },

  compose: {
    files: ['docker-compose.treeyard.yml'],   // relative to the root worktree, merged in order
    services: {
      api: {
        ports: { API_PORT: 1 },               // env var → offset in the workspace's 100-port block
        http: 'API_PORT',                     // linked in the UI and in `ty env`
        memory: 0.5,                          // GB, for the "will it fit" check
        host: {                               // allows "run on host"; Treeyard starts and watches the process
          run: ['npm', 'start'],
          repo: 'api',
          env: { PORT: '{{API_PORT}}', DATABASE_URL: 'postgres://dev:dev@127.0.0.1:{{DB_PORT}}/app' },
        },
      },
      web: { ports: { WEB_PORT: 30 }, http: 'WEB_PORT' },
      db: { ports: { DB_PORT: 6 } },          // infrastructure: starts when a service needs it
      worker: { optional: 'Background worker' },        // opt-in per workspace
    },
    readOnlyMounts: ['../shared-fixtures'],   // host paths outside the workspace services may mount read-only
    mainProject: 'shop',                      // compose project of your main stack, shown read-only
  },

  images: {                                   // built once per hash and shared by workspaces
    api: {
      dockerfile: 'services/api/Dockerfile',
      inputs: ['services/api/package.json', 'services/api/package-lock.json'],
      env: 'API_IMAGE',                       // use `image: ${API_IMAGE}` in the compose file
    },
  },

  files: [                                    // git-ignored files written into each workspace
    { template: 'config/local.env.tpl', target: 'config/local.env' },   // {{API_PORT}}, {{TY_KEY}}, …
    { copy: true, target: '.env.local' },                                // copied from the main checkout
  ],

  commands: {                                 // `ty run KEY <name> [args…]`, the Commands tab and `ty env --json`
    test: { service: 'api', run: ['npm', 'test', '--'], description: 'API tests' },   // also `ty test KEY <pattern>`
    seed: { service: 'api', run: ['npm', 'run', 'seed'], description: 'Seed test data' },  // runs on create and `ty seed`
    migrate: { service: 'api', run: ['npm', 'run', 'migrate'], description: 'Run migrations' },
    e2e: { repo: 'web', run: ['npx', 'playwright', 'test', '--base-url', 'http://127.0.0.1:{{WEB_PORT}}'] },
    fresh: { steps: ['migrate', 'seed'], description: 'Migrate, then seed' },   // steps run in order
  },
  checks: {},                                 // root-level checks, before repo checks
  hooks: {
    postCreate: [{ repo: 'web', run: ['npm', 'ci'] }],   // an inline command or a command name
    postStart: [],
    preRemove: [],
  },

  snapshots: {                                // seeded data reused by stacks with the same inputs
    db: { service: 'db', volume: 'db-data', inputs: ['services/api/migrations', 'services/api/seeds'] },
  },
  debug: [                                    // attach configs in the workspace's VS Code file
    { name: 'Attach to api', type: 'node', port: 'API_DEBUG_PORT' },
  ],
  terminal: { run: ['kitty', '--directory', '{{TY_ROOT}}'] },   // "Open terminal here"; default: the system terminal

  limits: { memoryPerStack: 2, maxRunning: 3, idleStopMinutes: 120, cacheMaxAgeDays: 30, cacheMaxGb: 20 },
  cache: true,                                // set false to build images per workspace
  workspaces: { dir: '../treeyard/shop', keyPattern: '^[A-Z]+-\\d+$' },
  agent: { run: ['claude'] },                 // "Open agent here"
  tracker: 'https://tracker.example.com/browse/{key}',
});
```

Every command is a list of arguments; Treeyard never builds shell strings.
A command with `service` runs inside that container with `docker compose exec`; otherwise it runs on the host in the root worktree or in the named repo's worktree.
`{{VAR}}` in an argument takes a value from the workspace environment (below), since no shell expands `$VAR`.

### Commands

Treeyard's own verbs (`add`, `start`, `stop`, `rm` and the rest) are fixed, because they own worktrees, ports and stacks.
Everything a project does inside a workspace is yours to name under `commands`: one command, or `steps` that run in order and may name other commands.
Arguments after the name go to the last step.
Two names also drive built-in behaviour: `test` (`ty test`, its pattern box and the recorded last result) and `seed` (run on create, and by `ty seed` when no snapshot matches).
The older top-level `test` and `seed` keys still load as those commands, and `ty migrate` moves them.
A command that runs in a service or repo the workspace doesn't include is listed as unavailable, with the reason.

### The compose file

Write a compose file for workspace stacks (it can extend your main one) with these rules, which `ty check` and every start enforce:

- Publish ports only as `"127.0.0.1:${SOME_PORT}:<container port>"`, using the env vars from `compose.services.*.ports`.
  Test databases use known passwords, so nothing binds other interfaces.
- No `container_name`, and no fixed `name` on volumes or networks, so each workspace gets its own.
- No `external` volumes or networks, and no `network_mode: host`.
- Bind mounts stay inside the workspace (for example `./services/web:/app`), except paths listed in `readOnlyMounts`, mounted `:ro`.
  The same goes for `file:` secrets and configs; build contexts stay inside the workspace.
- No `privileged`, `devices` or `cap_add`, no `pid`, `ipc` or `uts: host`, and no `network_mode: container:…`; share a namespace with another service through `service:<name>`.

Treeyard runs each stack as compose project `ty-<name>-<key>` with the root worktree as project directory, and adds labels marking its containers and volumes as owned by Treeyard.

### Environment

Compose files, templates, hooks and `ty env` see:

| Variable | Value |
|---|---|
| `TY_KEY`, `TY_PROJECT`, `TY_STACK` | Workspace key, project name, compose project name |
| `TY_ROOT`, `TY_MAIN_ROOT` | Root worktree and main checkout |
| `TY_REPO_<NAME>` | Path of each repo worktree |
| `TY_PORT_LO`, `TY_PORT_HI` | The workspace's port block |
| Your port variables | For example `API_PORT=20101` |
| Your image variables | For example `API_IMAGE=treeyard/shop-api:4f1c9a…` |
| `TY_NO_CACHE` | `1` when caches are off for this workspace |
| `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` | So hooks can call `docker compose` directly |

## Commands

| Command | What it does |
|---|---|
| `ty add <KEY> [root=<branch>] [<repo>=<branch>[@<base>\|@detached]]…` | Create a workspace. Options: `--title`, `--run svc=docker\|host\|off`, `--with <optional services>`, `--no-ports` (internal only), `--no-cache`, `--no-start`, `--dry-run`, `--resume`, `--rollback`, `--keep` |
| `ty add-repo <KEY> <repo>=<branch>` | Add a repo worktree to a workspace |
| `ty ls [--json]` | Workspaces with state, port block, branches and last test |
| `ty status <KEY> [--json]` | One workspace: ahead/behind each base, changes, services |
| `ty start <KEY> [--no-cache\|--cache] [--force]` / `ty stop <KEY>` | Start or stop the stack; stop keeps data and ports |
| `ty run <KEY> [name] [args…]` | Run a named command; without a name, list them |
| `ty test <KEY> [pattern]` | Run the test command, with a pattern; Ctrl+C cancels, inside the container too |
| `ty check <KEY>` | Compose check, then each repo's checks |
| `ty seed <KEY> [--fresh]` | Reset to seed: restore the matching snapshot, or run the seed command |
| `ty snapshot save\|restore\|rm <KEY> <name>` / `ty snapshot ls <KEY>` | Named snapshots of every volume of a stack |
| `ty logs <KEY> [service] [-f]` | Service logs |
| `ty env <KEY> [--json]` | Paths, ports, URLs and commands, for scripts and agents |
| `ty rm <KEY> [--resume] [--yes]` | Remove: stack and volumes, repo worktrees, root, port block |
| `ty fetch <KEY>` | Fetch every repo and show how far each base moved |
| `ty set <KEY> <service> [--run docker\|host\|off] [--port ENV=port]` | Choose where a service runs; move a host port inside the block |
| `ty diff <KEY> [--stat]` | One diff of every repo against its base, uncommitted changes included |
| `ty pr <KEY>` | Pull request of each branch, read-only through the GitHub CLI |
| `ty debug <KEY>` | Write debugger attach configs into the workspace's VS Code file |
| `ty terminal <KEY>` | Open a terminal in the root worktree |
| `ty ports [--json]` | Every port: main stack, workspace blocks, conflicts |
| `ty prune` | Remove orphaned stacks (owned by Treeyard, workspace gone) |
| `ty cache ls` / `ty cache prune` | Shared images and snapshots, their users, and removal of unused ones |
| `ty trust [KEY]` | Review and trust hooks, compose files and templates |
| `ty code <KEY> [--folder [repo]] [-r]` | Open in VS Code (multi-root workspace or one folder) |
| `ty agent <KEY>` | Start the configured agent in the root worktree |
| `ty doctor` | Check Docker, Compose, Git, memory, ports, VS Code, config, trust |
| `ty update [--check] [--off\|--on] [--channel stable\|beta]` | Check for a newer version and show the command to update the project |
| `ty housekeep` | Stop idle stacks, evict old caches, list workspaces whose branches were merged or deleted |
| `ty ui [--port <n>] [--no-open] [--local]` | Open the web UI; the machine service's when it runs and fits this project |
| `ty project add [path]` / `rm` / `ls` | Projects the machine service shows |
| `ty service install [--from <tgz\|dir>] [--version <v>]` | Run Treeyard as a background service with one UI for every project |
| `ty service status` / `uninstall` | The machine service's state |
| `ty service update [version] [--from …] [--yes]` / `rollback` | Verified update with health check and rollback |
| `ty service auto on\|off` | Install patch releases (at least 3 days old) automatically |
| `ty migrate [--check]` | Rewrite treeyard.config.ts for this version, showing the diff (`--check` only shows it) |
| `ty init` | Write a starter config |

Keys are ticket keys (`SHOP-142`) or lowercase slugs (`fix-login`); a pasted ticket URL or branch name works too.
A branch is used as it is when it exists locally, tracked when it exists only on `origin`, and created from the base otherwise.
Git refuses to check out a branch that is already checked out elsewhere, so review someone's branch with `@detached`.

## Web UI

`ty ui` starts a local server and opens the browser.
It shows every workspace grouped by state, with Services, Tests, Commands, Logs, Caches and Changes tabs, the properties of the stack and branches, and the Ports, Main stack, Orphaned, Caches and Updates views.
Services switch between Docker, the host and off, and host ports can be edited in place; Tests run a pattern, all checks, reset to seed and named snapshots; Commands run each named command with arguments; Changes shows one diff against base and each branch's pull request.
The New workspace dialog previews the branches, ports and memory before anything runs and shows the equivalent CLI command; creation and removal show each step, with Retry and Roll back on failure.
Keyboard: `C` new workspace, `E` VS Code, `T` run tests, `J`/`K` next and previous, `P` ports, `⌘K`/`Ctrl K` command menu, `?` shortcuts.

The CLI and the UI call the same core, so both always behave the same.

## How it works

**Layout.**
`<workspaces dir>/<KEY>/` is a worktree of the root repo.
Each chosen repo is added with `git -C <main checkout>/<path> worktree add <workspace>/<path>`, so it shares the main checkout's objects and nothing is cloned.
Repos you didn't choose stay empty folders.
The [spike](docs/spike-nested-worktrees.md) records how Git behaves with this layout.

**Ports.**
Each workspace gets a block of 100 ports at `20000 + slot × 100`, below 32768 and so outside Linux's ephemeral range.
Blocks live in `~/.treeyard/registry.json`, shared by every project on the machine and written under a file lock, so two projects never take the same ports.
Before starting, Treeyard tries to bind each port; when another process holds one, it moves that port to the next free one in the block, re-renders the generated files and starts.
It shows which process holds a port and never stops a process it didn't start.

**Safe create and remove.**
Every step is journaled with what it created (`~/.treeyard/journal/`).
A failed create offers Retry or Roll back; without a terminal, it rolls back so nothing is left behind (`--keep` keeps the finished steps).
An interrupted run resumes with `--resume`.
Removal goes stack and volumes, then repo worktrees, then the root, then the port block.
It refuses uncommitted changes (submodule pointers in the root are ignored, because repo worktrees on feature branches always show there), warns about unpushed commits and keeps every branch.
Treeyard never commits, pushes or forces anything.

**Images.**
Images in `images` are tagged by a hash of the Dockerfile, the input files, the base image digests and the platform; workspaces with the same hash share one image, never your main stack's tag.
With caches off, a workspace builds its own image, removed with it.

**Trust.**
Hooks, compose files and templates come from the repo, so Treeyard shows them and asks before running them the first time, and again whenever they change.
A new workspace's files are reviewed at the ref it checks out, before anything is created.
A branch's own `treeyard.config.ts` is code, so Treeyard never loads it until that exact text is trusted; until then it uses the main checkout's config.
The main checkout's config is loaded as your own code, like a script in `package.json`.
`--trust` on `ty add` and `ty start` accepts without asking.

**Snapshots.**
After seeding, each volume in `snapshots` is copied into a shared snapshot keyed on the service image, its `inputs` (migrations, seeders, index mappings) and the seed command.
A later stack with the same key gets that data restored into fresh storage and skips seeding; a branch that changes an input gets a fresh seed and its own snapshot.
Databases are restored per stack, never shared live, and `--no-cache` turns snapshots off for a stack.
Each stack's Caches tab shows the image and snapshot keys it runs now and the ones its next start would use, so a changed input is visible before it rebuilds.
`ty seed` resets a stack to its snapshot, and `ty snapshot save` keeps named copies of every volume of one stack, removed with the workspace.

**Services on the host.**
A service with a `host` command can run on your machine instead of in Docker: Treeyard starts it with the workspace environment in its own process group, keeps its output for `ty logs` and the Logs tab, and stops it with the stack.
It records each process's start time, so it never signals a process it didn't start.

**Housekeeping.**
While `ty ui` runs, stacks idle for `idleStopMinutes` are stopped and unused caches older than `cacheMaxAgeDays` or beyond `cacheMaxGb` are evicted (the newest snapshot of each name stays); `ty housekeep` does the same once.
`ty start` refuses to run more than `maxRunning` stacks at once unless you pass `--force`.

## Machine service

A project install gives each project its own `ty ui`.
`ty service install` adds a machine service instead: one UI at `127.0.0.1:7700` for every registered project, running as a systemd user service on Linux or a launchd agent on macOS.

- **Projects:** a project registers when it creates a workspace or with `ty project add`; the sidebar switches between them.
- **Versions:** the service runs `~/.treeyard/current`, which points at one of the versions under `~/.treeyard/versions`.
  A project whose pinned `treeyard` falls outside the service's range (same major; same minor for 0.x) shows a version mismatch and can't be changed from the service; `ty ui` in that project uses its own copy and says which side to upgrade.
- **Updates:** `ty service update` (or Update in the UI) verifies registry signatures and the provenance attestation, installs next to the current version with install scripts off, runs a health check that loads every project, backs up the registry, switches over and restarts.
  Before switching, it asks the new version how it would rewrite each project's `treeyard.config.ts` and shows that diff; a breaking version or a config change needs an explicit confirmation, a registered project outside the new range blocks it, and it waits while a create, removal or other operation runs.
  After switching, run `ty migrate` in the listed projects and commit the result.
  On failure nothing changes; `ty service rollback` switches back to the previous version, which stays installed, and never touches workspaces created meanwhile.
- **Automatic updates:** `ty service auto on` installs patch releases at least 3 days old, only while nothing runs.
  Settings (`updateCheck`, `channel`, `autoUpdate`, `updateFrom`) live in `~/.treeyard/config.json`.
- **Offline updates:** on machines without registry access, set `updateFrom` (or `TREEYARD_UPDATE_FROM`) to a package file from `npm pack`; checks, the update card and `ty service update` then take versions from that file.

## Security

Treeyard isolates stacks for testing; it is not a sandbox.

- The UI binds 127.0.0.1, requires a random session token that the page keeps in its own tab and sends as a header (never a cookie, which the browser would also send to other servers on 127.0.0.1), checks the `Host` and `Origin` headers against DNS rebinding and cross-site requests, and sends a strict content security policy.
- Commands run as argument lists, never shell strings.
- Every published port binds 127.0.0.1; the compose check rejects anything else.
- A stack that mounts the Docker socket lets code in a workspace reach the host: workspaces separate agents' data, not their privileges.
- Update checks ask your npm registry for the newest `treeyard` version and send nothing about your project; turn them off with `ty update --off`.
- The machine service keeps its session token in `~/.treeyard/service.json`, readable only by you, so `ty ui` can open it; installs run with install scripts off.

## Try it with the example

[examples/shop](examples/shop) is a small project with two submodules and a compose stack (a Node API with Redis, and a web app).

```sh
git clone https://github.com/magusoft-corp/treeyard && cd treeyard
npm ci && npm run build
node examples/shop/setup.mjs /tmp/ty-demo      # builds the repos; prints /tmp/ty-demo/shop
cd /tmp/ty-demo/shop
node <path-to-treeyard>/dist/cli.js add DEMO-1 api web --trust
node <path-to-treeyard>/dist/cli.js ui
```

## Decisions on the spec's open questions

- **Workspaces folder:** a sibling of the main checkout, `../treeyard/<name>/<KEY>`; set `workspaces.dir` to change it.
- **Docker runtime for the web app:** both; each service runs in Docker by default, and services with a `host` command can run on the host as supervised processes.
- **AI agents:** no automatic workspace; `ty env --json` and "Open agent here" give an agent its own workspace when you create one.
- **Idle and running limits:** 2 hours and 3 stacks by default, configurable in `limits`.
- **Rust core:** not yet; Treeyard is TypeScript behind one shared core, so a later Rust binary keeps the same package and command.
- **Commands:** lifecycle verbs stay built in; project workflows are named `commands` (see Configuration), after comparing DDEV, Lando, worktrunk, devcontainers, Conductor, Tilt and mise.

## How the spec is covered

[docs/spec-coverage.md](docs/spec-coverage.md) maps every requirement of the [spec](docs/spec.md) to where it is built and the test that proves it, with the known limits.

## Development

```sh
npm ci
npm run build
npm test            # unit tests, git integration, UI server; Docker and browser tests run when available
npm run typecheck
```

Docker tests skip where Docker is missing; the browser test needs Chromium (`npx playwright-core install chromium`).
State goes to `~/.treeyard`; set `TREEYARD_HOME` to use another folder.

To release, bump `version` in `package.json`, commit, and push a matching tag (`git tag v0.2.0 && git push origin v0.2.0`).
The release workflow tests the package, attaches it to a GitHub release with a provenance attestation and publishes it to GitHub Packages; with an `NPM_TOKEN` secret it also publishes to npm with provenance, which the machine service's update check requires.
A version with a prerelease suffix (`v0.2.0-beta.1`) goes to the `beta` tag.

## License

GPL-3.0-only. See [LICENSE](LICENSE).
