# Configuration file

Every project describes itself in one committed file, `treeyard.config.ts`, in the root of the main checkout.
This page lists every key Treeyard reads, its type, its default and the rule Treeyard checks when it loads the file.

## The file

Treeyard looks for the first of these files in the project root, in this order:

1. `treeyard.config.ts`
2. `treeyard.config.mts`
3. `treeyard.config.js`
4. `treeyard.config.mjs`

The file exports one object as its default export.
Wrap it in `defineConfig` to get type checking and completion in your editor:

```ts
import { defineConfig } from 'treeyard';

export default defineConfig({
  name: 'shop',
});
```

`import ... from 'treeyard'` always resolves to the Treeyard that loads the file, so the desktop app and the machine service can load it even when the project has no `node_modules`.
Commands find the project by walking up from the current folder to the nearest folder that holds a config file, and from inside a workspace they find the main checkout.

When the file doesn't load, or a key breaks a rule, Treeyard reports every problem at once as `<path>: <message>`, for example `compose.services.api.ports.API_PORT: expected an offset from 1 to 99, got 120`.
`ty doctor` shows the same errors; workspaces and stacks that already exist keep running.

### Which config a workspace uses

A workspace uses the config file of its own branch, so a branch can change its own stack, commands or hooks.
A branch's config is code, so Treeyard runs it only after you trust that exact text with [`ty trust <KEY>`](/reference/cli#ty-trust) or in the web UI.
Until then, status views and lists fall back to the main checkout's config, and commands that would run something (start, test, run, check) stop and ask you to trust it.
See [Trust](/concepts/how-it-works#trust) for the full model.

### Commands and templates

Every command in the file is a list of arguments, never a shell string.
No shell runs, so `$VAR` is not expanded; write `{{VAR}}` in an argument instead and Treeyard fills it from the [workspace environment](/reference/environment).
An unknown `{{VAR}}` is an error, not an empty string.

`{{VAR}}` works in:

- arguments of `run` in commands, checks and hooks,
- `compose.services.<name>.host.run` and `host.env` values,
- `terminal.run`,
- the templates listed in `files`.

A command with `service` runs inside that compose service with `docker compose exec`.
A command without `service` runs on the host, in the root worktree or in the worktree of the repo named by `repo`.

## Top level

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `name` | `string` | required | 1 to 31 characters: lowercase letters, digits and dashes, starting with a letter or digit |
| `base` | `string` | `'main'` | A branch name |
| [`workspaces`](#workspaces) | object | | |
| [`repos`](#repos) | `Record<string, RepoConfig>` | `{}` | |
| [`compose`](#compose) | object | none | Without it, workspaces have no stack |
| [`images`](#images) | `Record<string, ImageConfig>` | `{}` | |
| [`files`](#files) | `FileConfig[]` | `[]` | |
| [`commands`](#commands) | `Record<string, CommandDef>` | `{}` | |
| [`checks`](#checks) | `Record<string, Step>` | `{}` | |
| [`hooks`](#hooks) | object | `{}` | |
| [`snapshots`](#snapshots) | `Record<string, SnapshotConfig>` | `{}` | |
| [`debug`](#debug) | `DebugConfig[]` | `[]` | |
| [`terminal`](#terminal) | `{ run: string[] }` | the system terminal | |
| [`limits`](#limits) | object | see below | |
| [`cache`](#cache) | `boolean` | `true` | |
| [`agent`](#agent) | `{ run: string[] }` | `{ run: ['claude'] }` | |
| [`tracker`](#tracker) | `string` | none | |
| `test`, `seed` | | | Deprecated, see [Deprecated keys](#deprecated-keys) |

### name

The short project name.
It appears in stack names (`ty-<name>-<key>`), image tags (`treeyard/<name>-<image>:<hash>`), the default workspaces folder and the `TY_PROJECT` variable.

### base

The base branch of the root repo.
New branches start from it, and `ty status` and the UI count ahead and behind against it.
A repo can set its own [`base`](#repos).

## workspaces

```ts
workspaces: {
  dir: '../treeyard/shop',
  keyPattern: '^[A-Z]+-\\d+$',
},
```

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `dir` | `string` | `../treeyard/<name>` | A non-empty path, relative to the main checkout (or absolute) |
| `keyPattern` | `string` | see below | A valid regular expression |

`dir` is where workspace folders live; each workspace is `<dir>/<KEY>/`.

`keyPattern` is the regular expression a workspace key must match.
The default accepts a ticket key such as `SHOP-142` or a lowercase slug such as `fix-login`:

```
^(?:[A-Z][A-Z0-9]*-\d+|[a-z0-9][a-z0-9-]{0,40})$
```

Whatever the pattern says, a key can never contain `/`, `\` or `..`, since it names a folder.

## repos

The repos a workspace can include: git submodules of the root repo, or nested repos with their own checkout inside it.
A workspace always has a worktree of the root repo; it gets a worktree of each repo you choose, and the others stay empty folders.

```ts
repos: {
  api: {
    path: 'services/api',
    base: 'main',
    services: ['api'],
    checks: {
      lint: { service: 'api', run: ['npm', 'run', 'lint'] },
      test: 'test',
    },
  },
  web: { path: 'services/web', services: ['web'] },
},
```

The key is the repo's name, used on the command line (`ty add KEY api web`), in `repo:` fields and in `TY_REPO_<NAME>`.
A name starts with a letter or digit and continues with letters, digits, `_`, `.` or `-`.
`root` is reserved for the root repo.

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `path` | `string` | required | A relative path inside the root repo, without `..` |
| `base` | `string` | the top-level `base` | Base branch for new branches in this repo |
| `services` | `string[]` | `[]` | Each name must be a key of `compose.services` |
| `checks` | `Record<string, Step>` | `{}` | Run in order by `ty check`; see [checks](#checks) |

`services` lists the compose services this repo turns on: a workspace that includes the repo starts them, together with every service they `depends_on`.

The repo must have a checkout in the main project before a workspace can include it.
For a submodule, run `git submodule update --init <path>` in the main checkout first.

An inline check in `repos.<name>.checks` without `service` or `repo` runs in that repo's worktree.

## compose

Describes the workspace stack.
Without `compose`, workspaces are worktrees only.

```ts
compose: {
  files: ['docker-compose.treeyard.yml'],
  services: { /* see below */ },
  readOnlyMounts: ['../shared-fixtures'],
  mainProject: 'shop',
},
```

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `files` | `string[]` | required | A non-empty list of compose files, relative to the root worktree, merged in order |
| `services` | `Record<string, ServiceConfig>` | `{}` | See [compose.services](#compose-services) |
| `readOnlyMounts` | `string[]` | `[]` | Non-empty paths, relative to the root worktree or absolute |
| `mainProject` | `string` | the main checkout's folder name, lowercased, without characters other than letters, digits, `_` and `-` | Compose project name of your main stack |

The compose files are read from each workspace's own worktree, so a branch can change them.
Every file must follow the [compose file rules](/reference/compose-file), which every start and `ty check` enforce.

`readOnlyMounts` lists host paths outside the workspace that services may bind-mount, and only read-only (`:ro`).
The same list allows `file:` secrets and configs outside the workspace.

`mainProject` names the compose project of the stack your main checkout runs.
Treeyard never starts, stops or changes that stack; it only reads it to show its ports in the Ports and Main stack views.

## compose.services

Treeyard's view of each compose service.
List a service here when it publishes ports, runs on the host, is optional, or is named by a repo, a command or a snapshot.

```ts
services: {
  api: {
    ports: { API_PORT: 1, API_DEBUG_PORT: 29 },
    http: 'API_PORT',
    memory: 0.5,
    host: {
      run: ['npm', 'start'],
      repo: 'api',
      env: { PORT: '{{API_PORT}}', DATABASE_URL: 'postgres://dev:dev@127.0.0.1:{{DB_PORT}}/app' },
    },
  },
  web: { ports: { WEB_PORT: 30 }, http: 'WEB_PORT' },
  db: { ports: { DB_PORT: 6 } },
  worker: { optional: 'Background worker' },
},
```

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `ports` | `Record<string, number>` | `{}` | See below |
| `http` | `string` | none | Must name one of this service's `ports` |
| `memory` | `number` | none | GB, 0 or more |
| `optional` | `string` | none | The label shown for the opt-in |
| `host` | object | none | See [host](#host) |

### ports

Each entry maps an environment variable to an offset in the workspace's block of 100 ports.
A workspace on the block `20100–20199` gets `API_PORT=20101` for offset `1`.

- The variable name is UPPER_CASE: `^[A-Z_][A-Z0-9_]*$`.
- The offset is a whole number from 1 to 99.
- Two variables can't share an offset, and a variable can't be declared twice, across all services.

Use the variables in the compose file as `"127.0.0.1:${API_PORT}:3000"`.
When another process holds a port at start, Treeyard moves the variable to the next free port in the block; see [Ports](/concepts/how-it-works#ports).

### http

The port variable whose URL is a web page or API.
The UI links it, and `ty env --json` lists it under `urls`.

### memory

Expected memory use in GB.
The New workspace dialog and `ty add` add up the services that will run and warn when Docker has less free memory.
When no service of a stack declares `memory`, Treeyard counts [`limits.memoryPerStack`](#limits) for it.

### optional

Marks a service as opt-in per workspace; the text is the label the UI shows, for example `'Background worker'`.
Turn it on with `ty add --with worker`, in the New workspace dialog, or later with `ty set KEY worker --run docker`.

A service that is neither named by a repo's `services` nor `optional` is infrastructure: it starts when a running service `depends_on` it.

### host

Lets the service run on your machine instead of in Docker.
Choose it per workspace with `ty add --run api=host`, `ty set KEY api --run host` or the Services tab.

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `run` | `string[]` | required | A non-empty list of strings; `{{VAR}}` is filled |
| `repo` | `string` | the root worktree | A key of `repos`; the process starts in that repo's worktree |
| `env` | `Record<string, string>` | `{}` | Extra environment; values may use `{{VAR}}` |

Treeyard starts the process with the workspace environment plus `env`, keeps its output for `ty logs`, waits until it listens on its `http` port (or its first port), and stops it with the stack.
The services it `depends_on` in the compose file still start in Docker.
See [Services on the host](/concepts/how-it-works#services-on-the-host).

## images

Images Treeyard builds once per content hash and shares between workspaces.

```ts
images: {
  api: {
    dockerfile: 'services/api/Dockerfile',
    context: 'services/api',
    inputs: ['services/api/package.json', 'services/api/package-lock.json'],
    env: 'API_IMAGE',
  },
},
```

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `dockerfile` | `string` | required | A relative path inside the root worktree |
| `context` | `string` | the Dockerfile's folder | A relative path inside the root worktree |
| `inputs` | `string[]` | `[]` | Files that change the image, such as the package manifest and lock file |
| `env` | `string` | required | UPPER_CASE variable that receives the image tag |

Reference the image in the compose file as `image: ${API_IMAGE}`.
The tag is `treeyard/<name>-<image>:<hash>`, where the hash covers the Dockerfile, the `inputs`, the digests of the base images and the platform.
A workspace whose worktree lacks the Dockerfile (its repo isn't included) skips that image.
With caches off, the tag also carries the workspace key and the image is removed with the workspace.
See [Images](/concepts/how-it-works#images).

## files

Git-ignored files Treeyard writes into each workspace before its stack starts: local settings rendered from a template, or a file copied from the main checkout.

```ts
files: [
  { template: 'config/local.env.tpl', target: 'config/local.env' },
  { copy: true, target: '.env.local' },
  { copy: 'secrets/dev.env', target: 'services/api/.env' },
],
```

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `target` | `string` | required | A relative path inside the root worktree |
| `template` | `string` | none | A relative path inside the root worktree |
| `copy` | `string` or `true` | none | A relative path inside the main checkout, or `true` to copy `target` |

Set exactly one of `template` and `copy`.

- A template is read from the workspace's worktree, and every `{{VAR}}` in it is replaced from the [workspace environment](/reference/environment).
  The result is written with mode `0600`.
- A copy comes from the main checkout, so local secrets that are never committed reach the workspace.
- The target must be git-ignored (and not tracked) in the repo that holds it; Treeyard refuses to write it otherwise.
- A target inside a repo that the workspace doesn't include is skipped.
- The files are written again on every start, after a port moves, so they always hold the current ports.
- The check for uncommitted changes before a removal ignores them, and removal deletes them.

## commands

Named commands for everything a project does inside a workspace.
Run them with `ty run <KEY> <name> [args…]`, from the Commands tab, or through the MCP tool `run_command`.

```ts
commands: {
  test: { service: 'api', run: ['npm', 'test', '--'], description: 'API tests' },
  seed: { service: 'api', run: ['npm', 'run', 'seed'], description: 'Seed test data' },
  migrate: { service: 'api', run: ['npm', 'run', 'migrate'] },
  e2e: { repo: 'web', run: ['npx', 'playwright', 'test', '--base-url', 'http://127.0.0.1:{{WEB_PORT}}'] },
  fresh: { steps: ['migrate', 'seed'], description: 'Migrate, then seed' },
  lint: [{ repo: 'api', run: ['npm', 'run', 'lint'] }, { repo: 'web', run: ['npm', 'run', 'lint'] }],
},
```

A command name is lowercase: `^[a-z][a-z0-9:_-]{0,40}$`.
A command takes one of three shapes:

| Shape | Example |
| --- | --- |
| One command | `{ run: [...], service?, repo?, env?, description? }` |
| Steps with a description | `{ steps: [...], description? }` |
| A list of steps | `[step, step, …]` |

A step is an inline command (`{ run, service?, repo?, env? }`) or the name of another command.
Steps run in order and stop at the first failure.
Arguments given after the command name go to the last step.

| Key | Type | Rule |
| --- | --- | --- |
| `run` | `string[]` | Non-empty list of strings, no shell string |
| `service` | `string` | A key of `compose.services` (any name when `compose.services` is empty) |
| `repo` | `string` | A key of `repos` |
| `env` | `Record<string, string>` | Extra environment for this command |
| `description` | `string` | Shown by `ty run`, in the Commands tab and in `ty env --json` |

Validation also rejects:

- an empty list of steps,
- a step that names a command that doesn't exist,
- commands that refer to themselves through their steps.

A command that runs in a service or repo the workspace doesn't include is listed as unavailable, with the reason, and doesn't run.

### Built-in names

Two names also drive built-in behaviour:

- `test` runs with `ty test <KEY> [pattern]`, the Tests tab and the MCP tool `run_tests`.
  The pattern is passed as the last argument, so end `run` with `--` when the test runner needs it.
  Treeyard records the result as the workspace's last test, and Ctrl+C or Cancel also stops the process inside the container.
- `seed` runs after the stack first starts on create, and with `ty seed`, unless a matching [snapshot](#snapshots) restores the data instead.

## checks

Checks for the root repo, run by `ty check` before each repo's own [checks](#repos).

```ts
checks: {
  format: { run: ['npx', 'prettier', '--check', '.'] },
  types: 'typecheck',
},
```

Each entry is a step: an inline command or the name of a command.
`ty check` (and the MCP tool `run_checks`) first runs the compose check, then the root's checks, then the checks of each repo in the workspace, in the order written, and reports each one as passed or failed.

## hooks

Steps Treeyard runs at fixed moments.

```ts
hooks: {
  postCreate: [{ repo: 'web', run: ['npm', 'ci'] }],
  postStart: ['migrate'],
  preRemove: [],
},
```

| Key | When | On failure |
| --- | --- | --- |
| `postCreate` | Once, at the end of a create that starts the stack | The create fails at that step |
| `postStart` | After every start of the stack, once the services are up | The start fails |
| `preRemove` | First step of a removal | Logged; the removal continues |

Each entry is a step: an inline command or the name of a command.
Hooks come from the repo, so Treeyard asks you to [trust](/concepts/security#trust-prompts) them before it runs them, and again when they change.
A removal skips `preRemove` hooks that aren't trusted.

## snapshots

Volumes Treeyard copies after seeding and restores into new stacks with the same inputs, so they skip the seed.

```ts
snapshots: {
  db: { service: 'db', volume: 'db-data', inputs: ['services/api/migrations', 'services/api/seeds'] },
},
```

| Key | Type | Default | Rule |
| --- | --- | --- | --- |
| `service` | `string` | required | A key of `compose.services`; it is stopped while its volume is copied |
| `volume` | `string` | required | The volume's name in the compose file |
| `inputs` | `string[]` | `[]` | Files and folders that change the data, relative to the root worktree |
| `after` | `string` | `'seed'` | A key of `commands`: the command that produces the data |

The snapshot key is a hash of the service's image, the contents of `inputs` (folders are read recursively), the steps of the `after` command and the platform.
A snapshot applies only to workspaces whose stack runs its service, and only while caches are on.
See [Snapshots and seeding](/concepts/how-it-works#snapshots-and-seeding).

## debug

Debugger attach configurations Treeyard writes into the workspace's VS Code file (`<KEY>.code-workspace` in the root worktree) with `ty debug` or `ty code`.

```ts
debug: [
  { name: 'Attach to api', type: 'node', port: 'API_DEBUG_PORT', extra: { localRoot: '${workspaceFolder}/services/api', remoteRoot: '/app' } },
],
```

| Key | Type | Rule |
| --- | --- | --- |
| `name` | `string` | Required; shown as `<name> (<KEY>)` in VS Code's Run and Debug list |
| `type` | `string` | Required; the VS Code debugger type, such as `node`, `python`, `debugpy` or `go` |
| `port` | `string` | Required; a port variable from `compose.services.*.ports` |
| `extra` | `Record<string, unknown>` | Extra `launch.json` fields, merged last |

Each entry becomes an `attach` configuration on `127.0.0.1` at the workspace's port.
For `python` and `debugpy`, the address goes in `connect: { host, port }`; for other types, in `address` and `port`.

## terminal

The command for "Open terminal here" and `ty terminal`.

```ts
terminal: { run: ['kitty', '--directory', '{{TY_ROOT}}'] },
```

`run` is a non-empty list of strings, and `{{VAR}}` is filled; `{{TY_ROOT}}` is the root worktree.
Without it, Treeyard opens Terminal on macOS, and on Linux the first terminal it finds of `gnome-terminal`, `konsole`, `kitty`, `wezterm`, `alacritty`, `xfce4-terminal`, `foot` and `x-terminal-emulator`.

## limits

```ts
limits: { memoryPerStack: 2, maxRunning: 3, idleStopMinutes: 120, cacheMaxAgeDays: 30, cacheMaxGb: 20 },
```

| Key | Default | Meaning |
| --- | --- | --- |
| `memoryPerStack` | `2` | GB counted per stack when its services declare no `memory` |
| `maxRunning` | `3` | Most Treeyard stacks running at once on the machine; `ty start --force` goes past it |
| `idleStopMinutes` | `120` | Stop a running stack after this many minutes without activity; `0` turns it off |
| `cacheMaxAgeDays` | `30` | Evict unused images and snapshots older than this |
| `cacheMaxGb` | `20` | Evict the oldest unused images and snapshots while their total is above this |

Every value is a number of 0 or more; `maxRunning` is a whole number of 1 or more.
Idle stacks are stopped and caches evicted while `ty ui`, the machine service or the desktop app runs, and once by `ty housekeep`.
See [Caches and housekeeping](/guide/housekeeping-and-caches).

## cache

Whether new workspaces reuse shared caches.
Default `true`.

With `cache: false`, each workspace builds its own images, tagged with its key and removed with it, and skips shared snapshots.
`ty add --no-cache` and `ty start --no-cache` turn caches off for one workspace; `ty start --cache` turns them back on.
Workspaces see `TY_NO_CACHE=1` while caches are off.

## agent

The command for "Open agent here" and `ty agent`, run in the root worktree.

```ts
agent: { run: ['claude'] },
```

`run` is a non-empty list of strings.
Default: `['claude']`.
Treeyard takes this command from the main checkout's config.

## tracker

A link to the ticket of a workspace; `{key}` is replaced with the workspace key.

```ts
tracker: 'https://tracker.example.com/browse/{key}',
```

The UI shows it on each workspace as a link, "`<KEY>` in the tracker".

## Deprecated keys

Older configs had top-level `test` and `seed`.
They still load as `commands.test` and `commands.seed`, with the same meaning.

| Old key | Type | Loads as |
| --- | --- | --- |
| `test` | `{ run, service?, repo?, env? }` | `commands.test` |
| `seed` | list of `{ run, service?, repo?, env? }` | `commands.seed`, as steps |

Setting both `test` and `commands.test` (or both `seed` and `commands.seed`) is an error.

`ty migrate` rewrites the file for you and shows the diff first:

```sh
npx ty migrate --check   # show what would change; exits 1 when something would
npx ty migrate           # rewrite treeyard.config.ts
```

```diff
 export default defineConfig({
   name: 'shop',
-  test: { service: 'api', run: ['npm', 'test', '--'] },
-  seed: [{ service: 'api', run: ['npm', 'run', 'seed'] }],
+  commands: {
+    test: { service: 'api', run: ['npm', 'test', '--'] },
+    seed: [{ service: 'api', run: ['npm', 'run', 'seed'] }],
+  },
 });
```

The rewrite moves the text of each key as it is, so comments inside the values stay.
When `commands` already exists, the moved entries go at its top; when `commands` already has a `test` or `seed`, `ty migrate` leaves the file alone.
`ty doctor` reports a config that needs migrating, and an update of the [machine service](/guide/machine-service) shows the same diff before it switches versions.

## Full example

```ts
import { defineConfig } from 'treeyard';

export default defineConfig({
  name: 'shop',                       // stack names: ty-shop-<key>
  base: 'main',                       // base branch of the root repo

  repos: {                            // submodules or nested repos a workspace can include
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
        ports: { API_PORT: 1, API_DEBUG_PORT: 29 },   // env var -> offset in the 100-port block
        http: 'API_PORT',                             // linked in the UI and in `ty env`
        memory: 0.5,                                  // GB, for the "will it fit" check
        host: {                                       // allows "run on host"
          run: ['npm', 'start'],
          repo: 'api',
          env: { PORT: '{{API_PORT}}', DATABASE_URL: 'postgres://dev:dev@127.0.0.1:{{DB_PORT}}/app' },
        },
      },
      web: { ports: { WEB_PORT: 30 }, http: 'WEB_PORT' },
      db: { ports: { DB_PORT: 6 } },                  // infrastructure: starts when a service depends on it
      worker: { optional: 'Background worker' },      // opt-in per workspace
    },
    readOnlyMounts: ['../shared-fixtures'],   // host paths outside the workspace, mounted :ro
    mainProject: 'shop',                      // compose project of your main stack, shown read-only
  },

  images: {                                   // built once per hash, shared by workspaces
    api: {
      dockerfile: 'services/api/Dockerfile',
      inputs: ['services/api/package.json', 'services/api/package-lock.json'],
      env: 'API_IMAGE',                       // `image: ${API_IMAGE}` in the compose file
    },
  },

  files: [                                    // git-ignored files written into each workspace
    { template: 'config/local.env.tpl', target: 'config/local.env' },
    { copy: true, target: '.env.local' },
  ],

  commands: {                                 // `ty run KEY <name> [args…]`
    test: { service: 'api', run: ['npm', 'test', '--'], description: 'API tests' },
    seed: { service: 'api', run: ['npm', 'run', 'seed'], description: 'Seed test data' },
    migrate: { service: 'api', run: ['npm', 'run', 'migrate'], description: 'Run migrations' },
    e2e: { repo: 'web', run: ['npx', 'playwright', 'test', '--base-url', 'http://127.0.0.1:{{WEB_PORT}}'] },
    fresh: { steps: ['migrate', 'seed'], description: 'Migrate, then seed' },
  },
  checks: {},                                 // root checks, before repo checks
  hooks: {
    postCreate: [{ repo: 'web', run: ['npm', 'ci'] }],
    postStart: [],
    preRemove: [],
  },

  snapshots: {                                // seeded data reused by stacks with the same inputs
    db: { service: 'db', volume: 'db-data', inputs: ['services/api/migrations', 'services/api/seeds'] },
  },
  debug: [
    { name: 'Attach to api', type: 'node', port: 'API_DEBUG_PORT' },
  ],
  terminal: { run: ['kitty', '--directory', '{{TY_ROOT}}'] },

  limits: { memoryPerStack: 2, maxRunning: 3, idleStopMinutes: 120, cacheMaxAgeDays: 30, cacheMaxGb: 20 },
  cache: true,
  workspaces: { dir: '../treeyard/shop', keyPattern: '^[A-Z]+-\\d+$' },
  agent: { run: ['claude'] },
  tracker: 'https://tracker.example.com/browse/{key}',
});
```

The [example project](https://github.com/magusoft-corp/treeyard/tree/master/examples/shop) has a working config with its compose file.
