# Services and ports

Every workspace stack runs on its own block of 100 host ports, so several stacks and your main stack run side by side without clashing.
This page explains how ports are assigned, what happens when one is taken, and how to choose which services run and where.

## Port blocks

Each workspace gets a slot number, and its block is `20000 + slot × 100` to `20000 + slot × 100 + 99`:

| Slot | Block |
| --- | --- |
| 1 | `20100–20199` |
| 2 | `20200–20299` |
| 126 | `32600–32699` |

Blocks stay below 32768, outside Linux's ephemeral port range, so the operating system doesn't hand them out to other programs.
A new workspace takes the lowest free slot.
Slots are recorded in `~/.treeyard/registry.json`, which every project on the machine shares and which Treeyard writes under a file lock, so two projects never get the same block.
Ports still held by an [orphaned stack](/guide/housekeeping-and-caches#orphaned-stacks) also count as taken.

The block is reserved when the workspace is created and freed as the last step of removing it.
Stopping a stack keeps its block.

### Offsets

You decide which port of the block each service uses, as an offset from 1 to 99 in [`compose.services`](/reference/configuration#ports):

```ts
compose: {
  files: ['docker-compose.treeyard.yml'],
  services: {
    api: { ports: { API_PORT: 1, API_DEBUG_PORT: 29 }, http: 'API_PORT' },
    web: { ports: { WEB_PORT: 30 }, http: 'WEB_PORT' },
    cache: { ports: { CACHE_PORT: 79 } },
  },
},
```

Each name is an environment variable that holds the host port: in the workspace with block `20100–20199`, `API_PORT` is `20101`, `WEB_PORT` is `20130` and `CACHE_PORT` is `20179`.
Offsets must be unique across all services, and names are upper case.

The compose file publishes each port on `127.0.0.1` through its variable:

```yaml
services:
  api:
    ports: ["127.0.0.1:${API_PORT}:3000", "127.0.0.1:${API_DEBUG_PORT}:9229"]
```

Treeyard checks the resolved compose config before every start: every published port must bind `127.0.0.1` and fall inside the workspace's block.
See [Compose file rules](/reference/compose-file) for every rule.

The same variables reach templates, hooks, commands and `ty env`, together with `TY_PORT_LO` and `TY_PORT_HI`, the ends of the block.
See [Environment variables](/reference/environment).

## When a port is taken

The registry keeps Treeyard's own stacks apart, but another program can still listen on a port of the block.
The real check happens at every start:

1. For each published port that the stack's own running containers don't already hold, Treeyard tries to bind it.
2. When another process holds it, Treeyard looks the process up (with `ss` on Linux, `lsof` on macOS) and moves that port variable to the next free port in the block, skipping the offsets of the other variables.
3. It saves the new port for the workspace, regenerates the files that use it and starts the stack.

The start log says what moved:

```
port 20101 (API_PORT) is in use by node (pid 48213), not started by Treeyard; moving API_PORT to 20102
```

When `docker compose up` still fails because a port was taken at the last moment, Treeyard looks for a free port again and retries.
Treeyard never stops a process it didn't start.
When the block has no free port left, the start fails and names the port.

The moved port stays with the workspace.
To choose a port yourself, see [Move a host port](#move-a-host-port).

## See every port

```sh
ty ports
ty ports --json
```

`ty ports` first lists every reserved block with its project and workspace, then every port, sorted:

| State | Meaning |
| --- | --- |
| `listening` | The workspace's stack runs and the service is up |
| `reserved` | The port belongs to the workspace, but its service isn't running |
| `in use by <process> (pid <n>)` | Another program holds a port that a stopped service needs |
| `orphan` | Held by an orphaned stack; remove it with `ty prune` |

The main stack's ports appear too, with the owner `Main stack`.

![The Ports view: each workspace's block and every published port](../images/ports.png)

In the web UI, the **Ports** view (`P`) shows the same: a table of ranges and owners, then every port with its service, owner, state and a link for web ports.
**Scan again** checks the ports anew.
A port held by another process gets a warning with **Start &lt;KEY&gt; on a free port**, which starts that workspace and lets Treeyard move the port.

## Which services run

A workspace runs only the services its task needs:

- **App services** belong to a repo through `services` in [`repos`](/reference/configuration#repos); they run when that repo is part of the workspace.
- **Infrastructure** is every other service, such as a database or a cache; it starts when a running service depends on it through `depends_on` in the compose file.
- **Optional services** have an `optional` label and run only when you turn them on.

A workspace with only the root has no stack.
Add a repo with [`ty add-repo`](/guide/workspaces#add-a-repo-later) to give it one.

Each service runs in one of three ways:

| Runtime | Meaning |
| --- | --- |
| `docker` | In the workspace's stack; the default |
| `host` | As a process on your machine; only for services with a `host` command |
| `off` | Not at all |

### Optional services

```ts
worker: { optional: 'Background worker', memory: 0.05 },
```

The label is what the web UI shows.
Turn optional services on when you create a workspace, or later:

```sh
ty add SHOP-142 api --with worker
ty set SHOP-142 worker --run docker   # turn it on
ty set SHOP-142 worker --run off      # turn it off
```

`--with` takes several names, separated by commas or repeated.

### Change where a service runs

```sh
ty add SHOP-142 api --run api=host
ty set SHOP-142 api --run host
ty set SHOP-142 api --run docker
```

`--run` on `ty add` and `ty review` takes `service=runtime` pairs, separated by commas or repeated.
`ty set` changes one service of an existing workspace and applies on the next `ty start`.
Treeyard refuses `host` for a service without a `host` command.

When a stack starts, it also stops containers of services that are no longer selected.

## Run a service on the host

Running a service on your machine is useful for a fast reload loop, a native debugger or a profiler, while its database and other dependencies stay in Docker.
Give the service a `host` command:

```ts
api: {
  ports: { API_PORT: 1 },
  http: 'API_PORT',
  host: {
    run: ['node', 'server.js'],
    repo: 'api',
    env: { PORT: '{{API_PORT}}', HOST: '127.0.0.1', REDIS_URL: 'redis://127.0.0.1:{{CACHE_PORT}}' },
  },
},
```

| Field | Meaning |
| --- | --- |
| `run` | The command, as a list of arguments; <code v-pre>{{VAR}}</code> takes values from the workspace environment |
| `repo` | Run in that repo's worktree; default the root worktree |
| `env` | Extra environment variables; values can use <code v-pre>{{VAR}}</code> |

The process listens on the service's own port variables, so connect it to the infrastructure through the published ports, as `REDIS_URL` does above.

When the stack starts, Treeyard:

- starts the services that stay in Docker with everything they depend on, or, when no other selected service stays in Docker, the services the host service's compose definition depends on (`depends_on`);
- checks that the service's ports are free, and fails the start when one is in use;
- starts the command in its own process group with the workspace environment plus `env`;
- waits up to 60 seconds until it accepts connections on its `http` port, or its first port.

The output goes to `~/.treeyard/logs/<project>/<KEY>/<service>.host.log`; read it with `ty logs <KEY> <service>` or in the Logs tab.
`ty stop` and removing the workspace stop the process.
Treeyard records each process's start time and never signals a process whose id now belongs to another program.

`ty add` prints the command each host service runs, with its port variables, and the Services tab shows it with a Copy button.

## Move a host port

```sh
ty set SHOP-142 api --port API_PORT=20150
```

The new port must lie in the workspace's block, must not be used by another variable of the workspace, and must be free.
The change applies on the next `ty start`.
Setting a port back to its offset's default drops the override.

## Internal only

```sh
ty add SHOP-142 api --no-ports
```

An internal-only workspace has no port block and publishes no ports: Treeyard resets every service's `ports` in the generated compose override, and the port variables are `0`.
The services still reach each other inside the stack, and commands and tests that run in a service work as usual.
Nothing is reachable from your machine, so there are no links, and `ty set --port` refuses.
This suits stacks that only run tests, for example for an AI agent.

## Links to web services

`http` names the port variable of a service that serves a web page or an API:

```ts
web: { ports: { WEB_PORT: 30 }, http: 'WEB_PORT' },
```

Treeyard then links to `http://127.0.0.1:<port>`:

- `ty add` and `ty start` print the links when the stack is up;
- `ty env <KEY> --json` lists them under `urls`;
- the web UI shows them in the workspace's Links panel, with **Open** in the Services tab and a link in the Ports view.

From another computer, see [Network access](/guide/network-access) for forwarding stack ports.

## The main stack

Your main checkout keeps running its own stack on fixed ports, managed with `docker compose` as before.
Treeyard only reads it, to show its ports next to the workspaces'; it never starts, stops or changes it.

Treeyard finds it as the compose project named by `compose.mainProject`, by default the main checkout's folder name in lower case, keeping only letters, digits, `-` and `_`.
The **Main stack** view lists its services, ports and states, and says when no stack runs under that name.

Keep the main stack's fixed ports outside `20100–32767`, so they never fall inside a workspace's block.
If one does, the bind check moves the workspace's port.

## Debug a service

List debugger attach configurations under `debug`, each pointing at a port variable:

```ts
debug: [
  { name: 'Attach to api', type: 'node', port: 'API_DEBUG_PORT', extra: { localRoot: '${workspaceFolder}/services/api', remoteRoot: '/app' } },
],
```

The service has to listen for a debugger and publish that port, for example `node --inspect=0.0.0.0:9229` with `"127.0.0.1:${API_DEBUG_PORT}:9229"`.

```sh
ty debug SHOP-142
```

`ty debug` writes one attach configuration per entry into `<KEY>.code-workspace` in the root worktree, named `<name> (<KEY>)`, attaching to `127.0.0.1` on the workspace's port.
Types matching `python` or `debugpy` get a `connect` block; others get `address` and `port`.
`extra` is merged into each configuration.
`ty code` writes the same file, so the configurations appear in VS Code's Run and Debug list.

In the web UI, the Stack panel of a workspace has **Write attach config** when the project has `debug` entries.

## In the web UI

The workspace's **Services** tab groups services into App, Infrastructure and Optional:

- **Runs** switches an app or optional service between Docker, Host (when it has a `host` command) and Off; infrastructure always runs in Docker.
- **Host port** is editable: type a port in the block and press Enter, or Escape to revert.
- **Open** links to a running web service.

Changes to a running stack apply at once, by starting the stack again; on a stopped stack they apply on the next start.
A service that runs on the host gets a note with its command.

The New workspace dialog's Run section sets the same at creation: each service's runtime, each optional service, and Port block or Internal only.
