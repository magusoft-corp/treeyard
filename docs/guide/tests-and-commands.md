# Tests and commands

Everything a project does inside a workspace, such as running tests, seeding data or running migrations, is a named command in `treeyard.config.ts`.
This page shows how to define commands, run them and the tests, run checks, reset test data, keep snapshots, read logs and hook commands into the workspace's life cycle.

## Named commands

Treeyard's own verbs (`add`, `start`, `stop`, `rm` and the rest) are fixed, because they own worktrees, ports and stacks.
Your project's workflows go under `commands`:

```ts
commands: {
  test: { service: 'api', run: ['npm', 'test', '--'], description: 'API tests' },
  seed: { service: 'api', run: ['npm', 'run', 'seed'], description: 'Seed test data' },
  migrate: { service: 'api', run: ['npm', 'run', 'migrate'] },
  e2e: { repo: 'web', run: ['npx', 'playwright', 'test', '--base-url', 'http://127.0.0.1:{{WEB_PORT}}'] },
  fresh: { steps: ['migrate', 'seed'], description: 'Migrate, then seed' },
},
```

A command is one of:

- a single command: `{ run: [...], service?, repo?, env?, description? }`;
- steps that run in order: `{ steps: [...], description? }`, or just the list of steps;
- where each step is an inline command or the name of another command.

Command names are lowercase letters, digits, `-`, `_` and `:`.
The [configuration reference](/reference/configuration) lists every field.

### Where a command runs

| Field | Runs |
| --- | --- |
| `service: 'api'` | Inside the `api` container of the workspace's stack, with `docker compose exec` |
| `repo: 'web'` | On your machine, in the `web` repo's worktree |
| neither | On your machine, in the root worktree |

`run` is always a list of arguments.
Treeyard never builds a shell string, so there is no `$VAR` expansion, no pipes and no globbing; call `sh -c` yourself when you need a shell.

`env` adds environment variables.
A command on your machine also gets the whole [workspace environment](/reference/environment), such as `TY_KEY` and your port variables.

### <code v-pre>{{VAR}}</code> in arguments

Because no shell expands variables, write <code v-pre>{{VAR}}</code> in an argument to put in a value from the workspace environment:

```ts
e2e: { repo: 'web', run: ['npx', 'playwright', 'test', '--base-url', 'http://127.0.0.1:{{WEB_PORT}}'] },
```

<code v-pre>{{WEB_PORT}}</code> becomes the workspace's port, for example `20130`.

### Arguments and steps

Arguments after the command name go to the last step only:

```sh
ty run SHOP-142 fresh --only-users   # runs migrate, then seed --only-users
```

Steps stop at the first one that fails.
In hooks and checks, a step that runs in a service or repo the workspace doesn't include is skipped with a note.

### Commands that can't run

A command whose `service` isn't part of the workspace's stack, or whose `repo` isn't in the workspace, is unavailable there.
`ty run` and the Commands tab list it with the reason, for example `runs in web, which isn't part of this workspace`.

## Run a command

```sh
ty run SHOP-142                      # list the commands
ty run SHOP-142 --json               # the same, as JSON
ty run SHOP-142 migrate              # run one
ty run SHOP-142 e2e -- --headed      # arguments starting with - go after --
```

The list shows each command's description, or the steps it runs, and marks unavailable ones with the reason.
Running a command asks for trust first when the project's files changed, and exits with the command's exit code.
`Ctrl+C` cancels it.

`ty env <KEY> --json` lists the same commands, with the exact command line for each, for scripts and agents.

## Run tests

`test` is a command with built-in behaviour:

```sh
ty test SHOP-142                              # every test
ty test SHOP-142 checkout/totals.spec.ts      # with a pattern
```

The pattern is passed as one extra argument to the last step of `test`, so define `test` to accept one, for example `run: ['npm', 'test', '--']`.
An empty pattern runs every test.
`ty run SHOP-142 test <args>` does the same.

- **Cancel:** `Ctrl+C` stops the run, inside the container too: Treeyard records the process's id in the container and signals it there.
- **Result:** Treeyard prints a summary such as `2 failed · 14 passed` or `16 / 16 passed`.
  It reads the summary lines of Jest, Vitest and the Node.js test runner, and says `passed` or `failed` for other runners.
- **Exit code:** the test command's own.
- **Needs:** a `test` command, and its service or repo in the workspace; tests that run in a service need the stack running.

### The last result

Every finished run, but not a cancelled one, is recorded:

- the summary shows with a pass or fail mark in `ty ls` (LAST TEST), and with its time in the workspace's Status panel;
- the Tests tab fills in the pattern of the last run;
- the last 2,000 lines of output are kept, and the Tests tab shows them when you come back.

## Run all checks

```sh
ty check SHOP-142
```

`ty check` runs, in order:

1. the compose config check, the same safety check as every start (see [Compose file rules](/reference/compose-file));
2. the root's `checks`;
3. each repo's `checks`, for the repos in the workspace.

```ts
checks: { lint: { run: ['npm', 'run', 'lint'] } },   // root checks
repos: {
  api: {
    path: 'services/api',
    checks: {
      lint: { service: 'api', run: ['npm', 'run', 'lint'] },
      test: 'test',                                  // a check can name a command
    },
  },
},
```

An inline check in a repo without `service` or `repo` runs in that repo's worktree.
Every check runs even after one fails; each prints `✓` or `✕` with its time, and the summary names the failed ones.
`ty check` exits with 1 when any check failed; `Ctrl+C` cancels it.

## Seed data

`seed` is the other command with built-in behaviour.
It runs when a workspace is created, after the stack starts, so every new stack has known test data.

```sh
ty seed SHOP-142           # reset the test data
ty seed SHOP-142 --fresh   # run the seed command even when a cached snapshot matches
```

Seeding can be slow, so Treeyard can keep the seeded data and reuse it.
List the volumes to keep under `snapshots`:

```ts
snapshots: {
  db: { service: 'db', volume: 'db-data', inputs: ['services/api/migrations', 'services/api/seeds'] },
},
```

| Field | Meaning |
| --- | --- |
| `service` | The service that owns the data; it is stopped while the data is copied |
| `volume` | The compose volume holding the data, as named in the compose file |
| `inputs` | Files and folders that change the data, relative to the root worktree |
| `after` | The command that produces the data; default `seed` |

After seeding, Treeyard copies the volume into a shared snapshot keyed on the service's image, the `inputs` and the seed command.
A later stack with the same key gets a copy of that data and skips seeding; a branch that changes an input seeds again and saves its own snapshot.
Each stack gets its own copy: databases are never shared live.
With caches off (`--no-cache`), a stack seeds itself and saves nothing.

`ty seed` therefore does one of two things:

- restores the matching snapshot, with caches on, when one exists ("Reset to seed from the cached snapshot");
- otherwise runs the seed command and saves a snapshot for next time ("Seeded").

The Caches tab shows each stack's snapshot keys, now and for its next start.
See [Caches and housekeeping](/guide/housekeeping-and-caches) for how old snapshots are evicted.

## Named snapshots

Keep a copy of a stack's data at any point, for example before a risky migration:

```sh
ty snapshot save SHOP-142 before-migration
ty snapshot ls SHOP-142
ty snapshot restore SHOP-142 before-migration
ty snapshot rm SHOP-142 before-migration
```

- **save** copies every volume of the stack under the name; the stack stops while it copies and the services that ran start again.
  Saving under an existing name replaces it.
  Names are lowercase letters, digits and dashes, up to 41 characters, starting with a letter or digit.
- **restore** stops the stack, copies the snapshot back into its volumes and starts again what ran.
- **ls** shows each snapshot with its time and volumes; `--json` prints JSON.
- **rm** removes a snapshot; the stack's current data stays.

Named snapshots belong to one workspace and are removed with it.

## Logs

```sh
ty logs SHOP-142            # every service, last 200 lines
ty logs SHOP-142 api -f     # follow one service
ty logs SHOP-142 api -n 50  # last 50 lines
```

Logs come from `docker compose logs`, with timestamps.
For a service that [runs on your machine](/guide/services-and-ports#run-a-service-on-the-host), name it, as in `ty logs SHOP-142 api`, to see the output Treeyard keeps for that process.
`Ctrl+C` stops following.

## Hooks

Hooks run commands at fixed points in a workspace's life.
Each hook is a list of steps, inline commands or command names:

```ts
hooks: {
  postCreate: [{ repo: 'web', run: ['npm', 'ci'] }],
  postStart: ['migrate'],
  preRemove: [],
},
```

| Hook | Runs | On failure |
| --- | --- | --- |
| `postCreate` | Once, as the last step of creating, after the stack started and the data was seeded | The create fails; retry or roll back |
| `postStart` | After every start of the stack, including the one during creation | The start fails |
| `preRemove` | First, when removing the workspace | Logged; removal continues |

`postCreate` runs only when the stack starts during creation, so not for a root-only workspace or with `--no-start`.
`preRemove` is skipped when the project's files aren't trusted.

Hooks are code from the repo, so Treeyard asks you to trust them before it runs them, and again when they change.
See [Security](/concepts/security).

## In the web UI

The workspace page of [the web UI](/guide/web-ui) has a tab for each of these.

![The Tests tab of a workspace with a failing test](../images/tests.png)

- **Tests:** a pattern box with Run tests (Run all tests when the pattern is empty), Run all checks and Re-seed, the output of the current or last run, and Cancel run while it runs.
  `T` runs the tests of the selected workspace.
  The Snapshots section has Reset to seed, and Save snapshot, Restore and Remove for named snapshots; a snapshot saved without a name gets one from the date and time.
  Every button except Remove needs a running stack.
- **Commands:** every named command with what it runs and an arguments box, unavailable ones greyed out with the reason, and the output below.
  The command menu (`⌘K` or `Ctrl K`) also lists the available commands.
- **Logs:** a service picker and a Follow switch; it streams the service's logs.

Each tab shows the equivalent CLI command.
