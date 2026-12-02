# Spec coverage

Every requirement in [spec.md](spec.md), where it is built, and what proves it.
Tests live in `test/`; CI runs them on Linux x64 and macOS arm64, plus the real machine-service install and a lock stress test (`.github/workflows/ci.yml`).
Docker and browser tests run on Linux; macOS runners have no Docker, so there they run everything else.

## Done when

| Requirement | Proven by |
|---|---|
| A developer creates a workspace for a ticket, runs its tests and removes it | `stack-docker` "creates a workspace with its own stack…", `ui-e2e` (the same through the browser), `workspace-git` "runs the CLI end to end" |
| …while the main stack keeps running untouched | `stack-docker`: the main stack's container is the same, still up on its port, shown read-only, and the main checkout stays clean |
| A create that fails halfway leaves nothing behind | `workspace-git` "rolls back a failed create…" (no folder, branch, worktree, registry entry or journal left); `stack-docker` rollback of stacks through `downStack` |

## Phase 1

| Requirement | Where | Proven by |
|---|---|---|
| Workspace per task, named by ticket key or slug | `core/project.ts` `plan`, `normalizeKey`, `keyPattern` | `unit/misc` keys, `unit/config` key pattern, `workspace-git` |
| Root + chosen repos, each on an existing, new-from-base or detached branch | `core/git.ts` `planBranch`, `addWorktree` | `workspace-git` layout, tracking branch, detached review at the requested ref |
| Repos can be added later | `Project.addRepo`, `ty add-repo`, UI "Add a repo…" | `workspace-git` "adds a repo…" |
| Layout: root worktree, repo worktrees at their submodule path, nothing cloned | `createDefs` | `workspace-git` checks the `.git` file points into the main checkout's modules; [spike](spike-nested-worktrees.md) |
| Removal order and resume; cleanliness ignores submodule pointers | `removeSteps`, `removeDefs`, journal | `workspace-git` removal, `ui-e2e` removal steps; resume via `ty rm --resume` |
| Spike on Linux and macOS, root removal without force, fallback | `scripts/spike-nested-worktrees.sh`, `removeWorktree` | CI runs the spike on both systems; `workspace-git` initialised-submodule fallback |
| Own stack per workspace `ty-<project>-<key>`; opt-in services | `servicesFor`, `compose.ts` | `stack-docker` stack name, worker opt-in |
| Compose check: 127.0.0.1, inside the block, mounts, fixed names | `checkConfig` | `unit/compose` (every rule, symlinks, host-path volumes); `stack-docker` published ports |
| Images by hash of Dockerfile, inputs, base digest, platform; shared | `core/images.ts` | `stack-docker` reuse across stacks; `unit/misc` base images and tags |
| Generated config and local secrets, git-ignored, never shown | `writeFiles` | `workspace-git` copy and refusal of tracked targets; templates in `stack-docker` |
| Ports: block of 100 at 20000 + slot × 100, below 32768, locked registry | `core/ports.ts`, `core/registry.ts`, `fsutil.withLock` | `unit/ports`, `workspace-git` 8 processes, CI `lock-stress` (10 × 30 processes on both systems) |
| Bind check; next free port; shows the holder; never stops it | `resolvePortConflicts`, `portHolder` | `stack-docker` "moves a port another process holds…" (the holder stays up) |
| Sync with base: ahead/behind, "base moved" | `status`, `fetch` | `workspace-git` add-repo status; UI Branches panel |
| Checks per repo | `Project.check` | `stack-docker` check results |
| Tests with a pattern, cancel, re-seed, follow logs | `test`, `runSpec` cancel, `seed`, `logs` | `stack-docker` test, cancel inside the container, logs; `ui-e2e` Tests and Logs tabs |
| Agent handoff: `ty env --json`, "Open agent here" | `env`, `agentCommand` | `workspace-git` CLI env; `ui-flows` environment dialog |
| Open in VS Code, or the command to copy | `codeWorkspaceFile`, `codeCommand` | `ui-flows` VS Code popover |
| Journaled create/remove, Retry or Roll back, resume | `core/journal.ts` | `unit/journal`; `workspace-git` resume and rollback; `ui-flows` failed create with Retry and Roll back |
| Removal lists folders, stack, volumes; refuses uncommitted work; warns on unpushed | `removePlan` | `workspace-git` dirty, unpushed, detached commits, initialised submodules; `ui-flows` remove guard |
| Orphans and caches removed only after confirm; prune only owned resources | `orphans`, `pruneOrphan`, `removeCache` | `stack-docker` orphan prune touches only its stack |
| Housekeeping: merged/deleted branches, idle stop, running cap | `housekeep`, `assertCapacity`, `mergedOrGone` | `workspace-git` merged and deleted branches; `stack-docker` idle stop by housekeeping; the cap refuses a fourth stack (`assertCapacity`) |
| Trust prompt on first use and on change | `core/trust.ts`, `trustedConfig` | `workspace-git` untrusted hooks and branch config never run; `ui-flows` review and trust |
| Health and doctor; Docker down, broken config, version mismatch states | `doctor`, UI banners | `ui-flows` doctor; `machine` version mismatch refusal |
| Updates: show the new version and the command | `checkUpdate` | `ui-machine` (offer through `TREEYARD_UPDATE_FROM`) |

## Phase 2

| Requirement | Where | Proven by |
|---|---|---|
| Shared snapshots of seeded data and indexes, keyed on every input | `core/snapshots.ts`, `restoreShared`, `saveShared` | `stack-docker` snapshot test (restore, skip seeding, key changes when an input changes) |
| Named snapshots per workspace, "reset to seed" | `saveSnapshot`, `restoreSnapshot`, `seed` | `stack-docker` snapshot test |
| Run an app on the host as a supervised process | `syncHosts`, `core/host.ts` | `stack-docker` host mode (answers, logs, stops, never another pid) |
| Debugger attach config | `launchConfigs`, `codeWorkspaceFile` | `stack-docker` launch configuration |
| One diff against base across repos | `diff` | `workspace-git` diff |
| Read-only PR status | `pullRequests` | `workspace-git` (no PR without GitHub); live data needs `gh` and a GitHub remote |
| Editable host ports, command menu, "Open terminal here" | `setPort`, palette, `terminalCommand` | `workspace-git` port moves; `ui-flows` command menu; the terminal launcher depends on the desktop and is not run in CI |
| Eviction by age and size, base kept; transparency of keys | `evictCaches`, `cacheKeys` | `stack-docker` base kept, current and next keys |

## Phase 3

| Requirement | Where | Proven by |
|---|---|---|
| Machine install as a systemd user service or launchd agent | `core/service.ts` | CI `service` job installs it for real on Linux and macOS, checks it serves a project, uninstalls |
| One UI, project switcher | `ui/server.ts` multi-project, sidebar menu | `machine` "serves every registered project…", `ui-machine` |
| Versions: compatible range; refuse and say which side to upgrade | `compatible`, `ty ui` | `machine` ranges and 409 refusal |
| One-click update: verify, install next to current, health check, switch, restart | `prepareUpdate`, `machineUpdate` | `machine` and `ui-machine` (browser) |
| Breaking changes acknowledged with release notes and config diff | `migrations.ts`, `configChanges` | `unit/migrations`; `machine` "Confirm first"; `ui-machine` tick before Switch |
| Projects out of range block it | `projectsOutOfRange` | `machine` "Blocked" |
| Waits for quiet | `runningOperations`, server op check | `machine` "waits while another process is creating…"; the UI server also refuses while its own operations run |
| Rollback keeps workspaces created meanwhile | `machineRollback` | `machine`, `ui-machine` |
| Channels, checks off, settings in `~/.treeyard/config` | `readSettings`, `ty update` | `machine` settings test; UI Updates view |
| Automatic patch updates, never younger than 3 days | `autoUpdate` | logic only; needs a published package to exercise against the registry |
| Provenance must match before install; install scripts off | `installVersion` (`npm audit signatures`, `--ignore-scripts`) | install path tested with local packages; registry verification needs a published, signed package |

## Known limits

- `treeyard` is not on npm yet, so checking the registry for updates, registry provenance verification and automatic updates are tested only up to the registry call; offline updates (`TREEYARD_UPDATE_FROM`) are tested end to end.
- On its first macOS run the service job hung without logs; Treeyard's `launchctl` and `systemctl` calls had no time limit, and since they got one (30 s) the job has passed on every macOS run.
