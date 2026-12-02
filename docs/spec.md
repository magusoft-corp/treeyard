# Treeyard specification

Treeyard gives each task its own checkout across the repos it touches and its own isolated Docker stack, created and removed in one step.
It works for any project that runs its local stack with Docker Compose: a single repo, or a root repo with submodules.

The clickable prototype is [prototype.html](prototype.html); open it in a browser.
Its data is a made-up project ("Acme Shop" with `shop-api`, `shop-web` and `shop-mobile` repos).

## Why

Today a developer can work on only one branch per repo at a time, because the local stack runs whatever is checked out.

- **Context switches are slow.** A review, a hotfix or a quick test means stopping current work, switching the branch and often re-seeding the test database.
- **Tests run against the wrong state.** The shared test database follows whichever branch last migrated it, so tests fail for reasons unrelated to the change.
- **Parallel work collides.** Other terminal sessions and AI agents share one checkout, one database and fixed ports, so their runs interfere.
- **A second stack can't run.** Fixed host ports block a second copy, and its data and containers are hard to clean up by hand.

## Goals

- Start work on a new task without touching the current one: one command or one click.
- Run a branch's tests against its own migrated database, every time.
- Let people and AI agents work on several tasks at once on one machine.
- Leave nothing behind: removing a task removes its checkout, containers, data and ports.

**Done when:** a developer creates a workspace for a ticket, runs its tests and removes it, while the main stack keeps running untouched, and a create that fails halfway leaves nothing behind.

## Users and scenarios

Users are developers who run a multi-service local stack, and the AI agents they run.

| Scenario | What the developer does |
|---|---|
| Urgent bugfix during feature work | Creates a workspace for the bug, fixes and tests it, removes it; the feature branch stays as it was |
| Review a colleague's PR | Opens the PR branch detached in a workspace (Git refuses a branch already checked out elsewhere), runs its tests, removes it |
| Full-stack task | One workspace with an API branch and a web branch; the web app points at that workspace's API |
| AI agent task | The agent gets its own workspace and stack, so it can't break the developer's checkout or database |
| Machine cleanup | Sees every stack, its memory and ports; removes what is no longer used |

## Scope by phase

Phase 1 ships a safe, project-local core; speed features and the machine service follow once it works on real tasks.
All three phases are now built; the README describes what shipped, and the phases below stay as the record of scope.
Every feature works the same from the CLI (`ty …`) and the local web UI (`ty ui`).

### Phase 1: safe core, installed in the project

- **Feature workspaces:** one per task, named by its ticket key (or any slug), holding a worktree of the root repo plus a worktree of each chosen repo or submodule.
  Every repo, the root included, gets a branch the developer picks or creates: an existing branch, a new one from a base (for example `main`, `develop` or `release`), or detached for PR review.
  Repos can be added later.
- **Layout:** `<workspaces>/<KEY>/` is the root worktree; each repo worktree sits at its submodule path inside it, created from the repo's main checkout so nothing is cloned.
  A single-repo project is the same layout with no sub-repos.
- **Removal order:** stack and volumes first (containers mount the worktrees), then repo worktrees, then the root, then the port block, with progress and resume after a failure.
  The root's cleanliness check ignores submodule pointers (`--ignore-submodules=all`), because repo worktrees on feature branches always show there as changed pointers.
- **First task, a spike:** prove the nested layout on Linux and macOS with current Git versions, including whether Git removes a root worktree that holds submodule entries without force.
  If it doesn't, Treeyard deletes the folder after its own checks and runs `git worktree prune`.
- **Own stack per workspace:** one compose project per workspace (`ty-<project>-<key>`).
  Services are opt-in per workspace from the config (for example a background worker or a mail catcher), and only those for its repos start.
  Before start, Treeyard checks the resolved compose config: every published port binds 127.0.0.1 and sits in the workspace's block, no bind mounts outside the workspace except declared read-only ones, no fixed container or volume names.
- **Service images:** built and tagged by a hash of the Dockerfile, package manifest, lock file, base image digest and platform; workspaces with the same hash share one image, never the main stack's mutable tag.
- **Generated config and local secrets:** git-ignored files (such as a local `.env` or `config/local.json`) are filled from templates or copied from the main checkout, as the config declares; the UI never shows their contents.
- **Ports:** each workspace gets a block of 100 ports (`20000 + slot × 100`), below 32768 and so outside Linux's ephemeral range (32768–60999).
  Blocks live in a locked registry file.
  The real check is the bind when a service starts; on failure Treeyard takes the next free port in the block, re-renders the generated config and restarts the services that use it.
  It shows which process holds a port but never stops one it didn't start.
- **Sync with base:** fetch and show ahead/behind against each repo's base, with a "base moved" badge; rebasing stays manual.
- **Checks:** `ty check <KEY>` runs each repo's lint, typecheck and tests as defined in the config, one command for developers and agents.
- **Tests and logs:** run a test pattern, cancel a run, re-seed, and follow service logs per workspace.
- **Agent handoff:** `ty env <KEY> --json` prints paths, ports, URLs and commands; "Open agent here" starts an agent in the workspace root, so the project's agent instructions and hooks load.
- **Open in VS Code:** opens the workspace file or one repo folder; without `code` on the PATH it shows the command to copy.
- **Safe create and remove:** every step is journaled with what it created.
  A failure shows the step's log with Retry or Roll back, and an interrupted run resumes.
  Removal lists the exact folders, stack and volumes, refuses uncommitted changes, and warns about unpushed commits.
  Orphans and caches are removed only after a confirm, and prune touches only resources labelled as owned by Treeyard.
- **Housekeeping:** offers to remove workspaces whose branches were merged or deleted on the remote, stops stacks idle for a set time (default 2 hours), and caps running stacks (default 3).
- **Trust prompt:** on first use and whenever hooks or compose files change, the UI shows what will run and asks to trust it.
- **Health and doctor:** status, memory and disk per stack; Docker not running, a broken config and a version mismatch each show a clear state.
  `ty doctor` checks Docker, the Git version, memory, registry login and `code`, for onboarding.
- **Updates:** the UI shows when a newer version exists and the command to update (see Updates).

### Phase 2: speed and convenience

- Shared snapshots of the seeded database and search index (see Sharing and caching).
- Named database snapshots per workspace, and "reset to seed".
- Run an API or web app on the host as a supervised process; phase 1 only prints the command and environment.
- A debugger attach config (`launch.json`) per workspace, and one diff against base across all its repos.
- Read-only PR status per repo, from `gh pr view`.
- Editable host ports, a command menu and "Open terminal here".

### Phase 3: machine service

- A global install running as a background service, with one UI and a project switcher for every project on the computer.
- One-click updates, channels and automatic patch updates (see Updates).

## Generic and installable

Treeyard knows nothing about any one project: each project describes itself in one `treeyard.config.ts` committed to its repo.

- **Project config:** repos or submodules with their default bases, which services each repo enables, compose files, ports per service, config templates, how to prepare tests, memory per stack, and setup and teardown hooks.
- **Install in a project (phase 1):** a dev dependency run as `npx ty` (or `pnpm ty`, `yarn ty`), pinned with the project so everyone runs the same version.
  The command is `ty`, not `wt`, which worktrunk already installs.
- **Install on a machine (phase 3):** a global install running as a systemd user service on Linux or a launchd agent on macOS, with one UI for every registered project.
- **One state per machine:** a single registry of workspaces, stacks and port blocks under the user's home, written by one process at a time through a file lock, so two projects never take the same ports.
- **Versions:** the project CLI uses the machine service only within a declared compatible range; outside it, it refuses and says which side to upgrade.

## Updates

Phase 1 tells developers a newer Treeyard exists and how to update; one-click updates come with the machine service in phase 3.

| Install mode | What "Update" does | Automatic? |
|---|---|---|
| In a project (phase 1) | The UI shows the new version, its release notes and the command that bumps the dev dependency; the developer runs it and commits the result. Each root worktree can pin its own version. | Never |
| On a machine (phase 3) | One click: verify, install next to the current version, health check, switch over and restart | Optional, patch releases only |

- **Verify before install:** the package's provenance attestation must match Treeyard's pinned source repository before anything is installed; install scripts don't run; the project's registry settings, private registries included, are honoured; releases younger than 3 days are never installed automatically.
- **Registry compatibility:** every version reads the previous registry format, and the format upgrades only when every registered project's version accepts it.
  Rollback never overwrites entries created after the update.
- **Waits for quiet:** an update starts only when no create, remove, test run or host process is running; stacks themselves keep running.
- **Breaking changes are acknowledged:** the card shows the release notes, breaking changes and the config diff before confirm, and a breaking change needs an explicit tick.
- **Projects out of range block it:** a machine update that leaves a registered project's compatible range is blocked, and the card names the projects to update first.
- **Rollback:** the previous version stays installed, and one click switches back.
- **Settings:** stable channel by default, beta opt-in, stored in the user's `~/.treeyard/config`.
  Checks can be turned off and never send project names or paths; with no registry reachable the UI says it can't check, not that it failed.

## Security

Treeyard isolates stacks for testing; it is not a sandbox.

- **Local UI:** binds to 127.0.0.1 with a random session token, and checks the Host and Origin headers so other websites can't send it commands (cross-site requests, DNS rebinding).
- **Trust before running repo code:** hooks, config templates and compose files come from the repo, so Treeyard asks once per project and again whenever they change.
- **No shell strings:** commands run as argument lists, never assembled into a shell line.
- **Hands off other processes:** it never stops a process it didn't start.
- **Not containment for agents:** a stack that mounts the Docker socket lets code in a workspace reach the host; agents get isolation from each other's data, not a security boundary.
- **Local-only ports:** every published port binds 127.0.0.1, because test databases use known passwords; the compose check rejects anything else.

## Sharing and caching

Images are shared from phase 1; database and index snapshots follow in phase 2.
Every reuse is visible, and one switch turns it off.

| Shared item | Phase | How it is shared | With `--no-cache` |
|---|---|---|---|
| Service images | 1 | Tagged by a hash of the Dockerfile, package manifest, lock file, base image digest and platform; workspaces with the same hash share one | The stack builds its own image |
| Dependencies | 1 | Private install per workspace from the shared package cache; nothing links into the main checkout | Installed without the cache |
| Package manager cache | 1 | Shared by all projects on the machine; content-addressed | Not used |
| Seeded test database | 2 | Snapshot from a stopped container after migrations and seeders, restored into fresh storage | Migrated and seeded from scratch |
| Search index | 2 | Snapshot from a stopped container after indexing, restored into fresh storage | Reindexed from scratch |

- **Keyed on every input:** image hash, migrations, seeders, index mappings, prepare scripts and platform.
  A branch that changes one gets a fresh build, and the UI says which input changed.
- **Transparent:** each stack shows the key it runs now and the key it will use next, where each item came from, and its disk size.
- **No shared writable state:** databases and indexes are restored per stack, never shared live.
- **One off switch:** `--no-cache` per stack (also on creation) or on any command, and per project in the config; a change applies on the next start or re-seed.
- **Eviction:** by age and total size, with limits in the config; a base snapshot is kept even when no stack uses it.

## Out of scope

- Managing the main stack; the tool only reads it to avoid its ports.
- Git commits, pushes and pull requests; developers keep doing these themselves.
- Windows, remote machines and cloud environments.
- Production or shared data; stacks hold local test data only.
- Running tests on every save, tracing, and time-saved metrics.
- Writing back to issue trackers, and handing a workspace to a colleague; they create their own from the branch.

## Constraints

- **Linux and macOS,** both tested in CI. For now Linux on x64 and macOS on Apple silicon only; Linux on arm64 and macOS on Intel come later.
- **Installs from npm,** in a project or globally, with no Rust or other toolchain needed to use it.
- **Runs on the host, outside Docker,** so it keeps working when a stack is broken; it calls the `git` and `docker compose` command-line tools, so Docker Desktop, OrbStack and Colima all work.
- **One shared core** behind the CLI and the UI, so both always behave the same.
- **Never touches the main stack or main checkout:** no links into it, nothing written there, none of its ports or volumes.
- **No git writes beyond worktrees:** no commits, pushes or forced commands; nothing is deleted while it holds uncommitted work.
- **Within machine limits:** reads Docker's memory limit (fixed on macOS), shows memory and disk per stack, and warns before a stack won't fit, using the memory per stack from the config.

## Existing tools

No open-source tool covers this spec, so Treeyard is a thin tool that copies proven ideas.
Nothing creates a feature workspace of a root repo plus chosen submodules, and nothing has a web UI for per-worktree compose stacks.

| Tool | What it covers | What it lacks |
|---|---|---|
| worktree-compose (MIT, TypeScript) | A compose stack per worktree, ports by formula, removal of orphaned stacks | One repo only, no web UI, rebuilds images, no check that a port is free |
| treehouse (MIT, Go) | A compose stack per worktree, one port registry for the whole machine | One repo only, CLI only, one maintainer |
| Coasts (MIT) | A compose stack per worktree with a web UI | One repo only, different port model, no updates since April 2026 |
| worktrunk (Apache-2.0, Rust) | Mature worktree tool with hooks on create and remove | No Docker, no multi-repo, Rust toolchain |
| etz, Grove gw, gwt | One branch across several independent repos | No submodules (etz avoids them on purpose), no Docker |
| Emdash (Apache-2.0, TypeScript) | AI agents in worktrees with setup and teardown scripts | One base port per worktree, no compose stacks; it can call the `ty` CLI from its scripts |

- **Copy from them:** treehouse's machine-wide port registry, worktree-compose's way of finding orphaned stacks, Coasts' stack view in the UI.
- **Why not adopt one:** the closest tools have one maintainer and fewer than 60 stars each.
- **Submodules need care:** a root worktree leaves submodules empty, and initialising them there makes full new clones.
  Treeyard adds each repo's worktree from its main checkout instead, so nothing is cloned.

These were checked from each project's README and repo page; none was installed or tried.

## Implementation options

Rust is possible and still installs from npm: the npm package carries prebuilt binaries, so users need no Rust toolchain, only contributors to the Rust part do.

| Option | How it ships | Speed | Who can change it | Known users of the pattern |
|---|---|---|---|---|
| 1. Rust binary in npm packages | One small npm package per OS and CPU, picked by npm's optional dependencies; the web UI is built into the binary | Fastest: starts in a few ms, no Node at run time | Rust for the core, TypeScript for the UI | Biome, Turborepo, oxlint |
| 2. Rust core as a Node addon (napi-rs) | Prebuilt Rust addon per platform; CLI, server and UI in TypeScript | Fast core, but Node start of about 50–100 ms | TypeScript for most changes, Rust for the core | SWC, Rolldown, Lightning CSS |
| 3. TypeScript only (phase 1) | One plain npm package | Node start; same speed for git and Docker work | Any TypeScript developer | Most npm CLIs |
| 4. Binary downloaded on install | npm install script downloads the binary from releases | As option 1 | Rust | cargo-dist npm installers |

- **Where time goes:** most waiting is in git and Docker (a stack start takes seconds to minutes).
  The language speeds up the tool's own start, status refresh and port scans, not stack start; for that the tool runs Docker calls in parallel and reuses built images and seeded data.
- **Recommendation:** build phase 1 in TypeScript (option 3) so it ships fast and anyone can contribute, and measure the tool's own overhead.
  Move the core to a Rust binary (option 1) if that overhead matters; the npm package and the `ty` command stay the same, and CI then builds four targets (Linux and macOS, each on x64 and arm64).
- **Option 4 is weakest:** it breaks offline installs and installs with scripts disabled, which many teams enforce.
- **Parked:** options 1, 2 and 4 wait until phase 1 measurements show the tool's own overhead matters.

## Open questions

- [ ] After phase 1 measurements: stay in TypeScript, or move the core to a Rust binary for speed?
- [x] Does the nested root-plus-submodule worktree layout hold up on current Git versions (phase 1 spike)?
  Yes; see [spike-nested-worktrees.md](spike-nested-worktrees.md).
- [ ] Where do workspaces live by default: a sibling folder such as `../treeyard/`, or under the home directory?
  Phase 1 default: the sibling folder `../treeyard/<project>/`, configurable with `workspaces.dir`.
- [ ] Is a Docker runtime for the web app needed in phase 1, or is the host command enough?
  Phase 1 default: both; every service runs in Docker unless the config gives it a host command and the workspace picks "host".
- [ ] Should AI agents get a workspace by default when a developer starts a task with them?
  Phase 1 default: no; `ty env --json` and "Open agent here" hand a workspace to an agent.
- [ ] Are 2 hours idle and 3 running stacks the right defaults for a 16 GB machine?
  Phase 1 default: yes, configurable in `limits`.
