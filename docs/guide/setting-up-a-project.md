# Setting up a project

This page adds Treeyard to your own project: a committed `treeyard.config.ts` and a compose file for workspace stacks.
It builds the config one part at a time; [Configuration file](/reference/configuration) lists every key and [Compose file rules](/reference/compose-file) every rule.

## What the project needs

- A root git repo, checked out as your main checkout, usually with an `origin` remote.
  Treeyard fetches `origin` and branches new work from `origin/<base>` when it exists, otherwise from the local base branch.
- Optional submodules or nested repos inside it, each checked out in the main checkout.
  Treeyard adds their worktrees from the main checkout's copies, so run `git submodule update --init` there first.
- A local stack that runs with Docker Compose, if workspaces should run one.
  Without a stack, workspaces are worktrees only.

The examples on this page use a project `shop` with two submodules, `services/api` and `services/web`, an API with Postgres, and a web app.
The [example project](/guide/getting-started) in the Treeyard repository is a complete, smaller version of the same layout.

## 1. Write a starter config

In the root of the main checkout, add Treeyard and write a starter config:

```sh
npm install -D treeyard
npx ty init
```

With the [desktop app](/guide/desktop-app), skip the install and run `ty init`.
`import { defineConfig } from 'treeyard'` resolves to the Treeyard that loads the file, so the config loads without `node_modules`.

`ty init` writes `treeyard.config.ts` with the folder's name as `name`, `main` as `base` and commented examples.
It stops when a `treeyard.config.ts`, `.mts`, `.js` or `.mjs` already exists.

## 2. Name and base

```ts
import { defineConfig } from 'treeyard';

export default defineConfig({
  name: 'shop',
  base: 'main',
});
```

`name` is part of every stack name, `ty-<name>-<key>`, so keep it short: lowercase letters, digits and dashes, at most 31 characters.
`base` is the root repo's base branch; new branches start from `origin/<base>`, or from the local `<base>` when there is no such remote branch.

## 3. Repos

List each submodule or nested repo a workspace can include:

```ts
repos: {
  api: { path: 'services/api', base: 'main', services: ['api'] },
  web: { path: 'services/web', services: ['web'] },
},
```

- The key (`api`) is the name you use on the command line: `ty add SHOP-142 api web`.
  `root` is reserved for the root repo.
- `path` is the repo's path inside the root repo.
- `base` defaults to the project's `base`.
- `services` are the compose services the repo turns on when a workspace includes it.

A workspace without any repo is a root worktree only, and no stack starts unless you turn on an optional service.
See [repos](/reference/configuration#repos).

## 4. Services and ports

Describe the compose services Treeyard needs to know about under `compose.services`:

```ts
compose: {
  files: ['docker-compose.treeyard.yml'],
  services: {
    api: { ports: { API_PORT: 1 }, http: 'API_PORT', memory: 0.5 },
    web: { ports: { WEB_PORT: 30 }, http: 'WEB_PORT', memory: 0.3 },
    db: { ports: { DB_PORT: 6 }, memory: 0.5 },
    worker: { optional: 'Background worker' },
  },
},
```

- **`ports`** maps an environment variable to an offset in the workspace's block of 100 ports.
  Offsets run from 1 to 99 and each one is used once in the project.
  On the block `20100–20199`, `API_PORT` is `20101` and `DB_PORT` is `20106`.
- **`http`** names the port whose URL Treeyard links in `ty add`, `ty env` and the web UI.
- **`memory`** is the expected memory in GB, used to warn before a stack doesn't fit in Docker's memory.
- **`optional`** makes the service opt-in per workspace, with this text as its label; turn it on with `ty add --with worker`.

A service that no repo names, such as `db`, isn't started on its own: it starts when a started service depends on it in the compose file.
List it here only when it publishes ports, is optional, or a command, snapshot or repo names it.

A service can also run on your machine instead of in Docker when you give it a `host` command; see [Services and ports](/guide/services-and-ports) and [host](/reference/configuration#host).

### Shared images

When a service is built from a Dockerfile, let Treeyard build it once and share it between workspaces with the same inputs:

```ts
images: {
  api: {
    dockerfile: 'services/api/Dockerfile',
    inputs: ['services/api/package.json', 'services/api/package-lock.json'],
    env: 'API_IMAGE',
  },
},
```

The compose file then uses `image: ${API_IMAGE}` instead of `build:`.
The tag changes when the Dockerfile, an input file or a base image changes.
See [images](/reference/configuration#images).

## 5. The workspace compose file

Workspaces run the compose files in `compose.files`, read from each workspace's own worktree and merged in order.
Every published port must bind `127.0.0.1` and use a port variable, and nothing may fix a container, volume or network name:

```yaml
# docker-compose.treeyard.yml
services:
  api:
    image: ${API_IMAGE}
    environment:
      DATABASE_URL: postgres://dev:dev@db:5432/app
    volumes: ["./services/api:/app"]
    ports: ["127.0.0.1:${API_PORT}:3000"]
    depends_on: [db]

  web:
    image: node:22-alpine
    working_dir: /app
    command: ["node", "server.js"]
    volumes: ["./services/web:/app"]
    ports: ["127.0.0.1:${WEB_PORT}:8080"]

  worker:
    image: ${API_IMAGE}
    command: ["node", "worker.js"]
    depends_on: [db]

  db:
    image: postgres:16
    environment:
      POSTGRES_USER: dev
      POSTGRES_PASSWORD: dev
      POSTGRES_DB: app
    ports: ["127.0.0.1:${DB_PORT}:5432"]
    volumes: ["db-data:/var/lib/postgresql/data"]

volumes:
  db-data: {}
```

The project directory is the root worktree, so `./services/api` mounts this workspace's copy of the API.

You don't have to copy your main compose file.
List it first in `compose.files` and add a small file that overrides only what the rules require, as shown in [Extending your main compose file](/reference/compose-file#extending-your-main-compose-file).

::: tip The rules in short
Publish ports only as `"127.0.0.1:${VAR}:<container port>"`.
No `container_name`, no fixed `name` on volumes or networks, nothing `external`.
Bind mounts, `file:` secrets and configs, and build contexts stay inside the workspace; shared paths outside it go in `compose.readOnlyMounts` and are mounted `:ro`.
No `privileged`, `devices`, `cap_add`, `security_opt` that turns off confinement, `network_mode: host` or namespaces shared outside the stack.
[Compose file rules](/reference/compose-file) lists every rule with its error message and fix.
:::

If your main stack's compose project isn't named after the main checkout's folder, set `compose.mainProject` so Treeyard can show its ports next to the workspaces'.

## 6. Generated files

Many projects need a local file with ports and URLs, such as `.env.local`.
Treeyard writes such files into each workspace from a template, or copies them from the main checkout:

```ts
files: [
  { template: 'config/local.env.tpl', target: 'config/local.env' },
  { copy: true, target: 'services/api/.env.local' },
],
```

```sh
# config/local.env.tpl
API_URL=http://127.0.0.1:{{API_PORT}}
DATABASE_URL=postgres://dev:dev@127.0.0.1:{{DB_PORT}}/app
```

- `template` fills `{{VAR}}` from the [workspace environment](/reference/environment); an unknown variable is an error.
- `copy: true` copies the same path from the main checkout, which suits secrets you don't commit; `copy: '<path>'` copies another path.
- Every `target` must be git-ignored in its repo, or Treeyard refuses to write it.
- A target inside a repo the workspace doesn't include is skipped.

See [files](/reference/configuration#files).

## 7. Commands and checks

Name the things you do in a workspace under `commands`.
Each command is a list of arguments, never a shell string, and runs inside a service when it names one, otherwise on the host:

```ts
commands: {
  test: { service: 'api', run: ['npm', 'test', '--'], description: 'API tests' },
  seed: { service: 'api', run: ['npm', 'run', 'seed'], description: 'Seed test data' },
  migrate: { service: 'api', run: ['npm', 'run', 'migrate'], description: 'Run migrations' },
  e2e: { repo: 'web', run: ['npx', 'playwright', 'test', '--base-url', 'http://127.0.0.1:{{WEB_PORT}}'] },
  fresh: { steps: ['migrate', 'seed'], description: 'Migrate, then seed' },
},
```

- `test` drives `ty test <KEY> [pattern]`: the pattern is added after the command's arguments, and the result is recorded.
- `seed` runs after the stack first starts and on `ty seed`.
- Every command runs with `ty run <KEY> <name> [args…]`, from the Commands tab, and appears in `ty env --json`.
- `steps` run in order and may name other commands.

Checks are what `ty check <KEY>` runs, per repo, after the compose check:

```ts
repos: {
  api: {
    path: 'services/api',
    services: ['api'],
    checks: {
      lint: { service: 'api', run: ['npm', 'run', 'lint'] },
      test: 'test',
    },
  },
},
```

A check can be an inline command or the name of a command.
Root-level `checks` run before the repos' checks.
[Tests and commands](/guide/tests-and-commands) shows how to use them.

## 8. Seed data and snapshots

Seeding a database on every new workspace is slow.
A snapshot saves a volume after the first seed and restores it into the next stack whose inputs match:

```ts
snapshots: {
  db: { service: 'db', volume: 'db-data', inputs: ['services/api/migrations', 'services/api/seeds'] },
},
```

- `service` owns the data and is stopped while the snapshot is taken.
- `volume` is the volume's name in the compose file.
- `inputs` are the files and folders that change the data, such as migrations and seeders.
  A branch that changes one gets a fresh seed and its own snapshot.

See [snapshots](/reference/configuration#snapshots) and [Caches and housekeeping](/guide/housekeeping-and-caches).

## 9. Hooks

Hooks run commands at fixed points: `postCreate` after a new workspace's stack is seeded, `postStart` after every start, and `preRemove` before a removal.

```ts
hooks: {
  postCreate: [{ repo: 'web', run: ['npm', 'ci'] }],
},
```

Each entry is an inline command or a command name.
A failing `preRemove` hook doesn't stop the removal.
See [hooks](/reference/configuration#hooks).

## 10. Check, trust and try it

Check the machine and the config:

```sh
ty doctor
```

The `Config` line shows whether `treeyard.config.ts` loads, with every problem as `<key>: <message>`.
`Trust` fails until the next step.

Treeyard runs your config's hooks and commands, your compose files and your templates, so it asks you to review them first:

```sh
ty trust
```

It prints each file and asks `Trust this version? [y/N]`.
It asks again whenever one of these files changes, and for a branch that changes them; see [Security](/concepts/security).

Preview a workspace, then create one:

```sh
ty add try-1 api web --dry-run
ty add try-1 api web
```

The dry run shows the branches, the port block and every step without changing anything.
The create checks the resolved compose config before anything starts and stops with every rule it breaks.

Then run the checks and the tests in it, and remove it:

```sh
ty check try-1
ty test try-1
ty rm try-1
```

`ty check` starts with the compose config check, so you can also run it after changing the compose file.
When something fails, see [Troubleshooting](/guide/troubleshooting).

## 11. Commit

Commit `treeyard.config.ts`, the workspace compose file, the templates, the `.gitignore` entries for generated files and, for a dev dependency, `package.json` and the lock file.

Every workspace uses the config and compose files of its own branch, so a change to them is tested in a workspace before it reaches the base branch.
When a new Treeyard version changes the config format, `ty doctor` says so and [`ty migrate`](/reference/cli#ty-migrate) rewrites the file.

## More settings

| Setting | What it does | Reference |
| --- | --- | --- |
| `workspaces.dir` | Where workspaces live, by default `../treeyard/<name>` next to the main checkout | [workspaces](/reference/configuration#workspaces) |
| `workspaces.keyPattern` | The regular expression keys must match | [workspaces](/reference/configuration#workspaces) |
| `limits` | Memory per stack, running stacks, idle stop and cache limits | [limits](/reference/configuration#limits) |
| `cache` | `false` builds images per workspace | [cache](/reference/configuration#cache) |
| `debug` | Debugger attach configs for VS Code | [debug](/reference/configuration#debug) |
| `terminal` | The terminal "Open terminal here" starts | [terminal](/reference/configuration#terminal) |
| `agent` | The command "Open agent here" starts | [agent](/reference/configuration#agent) |
| `tracker` | A link from a key to its ticket | [tracker](/reference/configuration#tracker) |

[Full example](/reference/configuration#full-example) shows every key in one file.
