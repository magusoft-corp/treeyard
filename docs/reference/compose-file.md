# Compose file rules

Workspace stacks run from compose files you list in [`compose.files`](/reference/configuration#compose), and those files must follow a few rules so that stacks stay apart from each other and from the rest of your machine.
This page lists every rule, the message Treeyard prints when a file breaks it, and how to fix it.

## When the rules are checked

Treeyard checks the compose config as Docker resolves it, after merging every file and filling every variable (`docker compose config --format json`, without Treeyard's own override file).
The check runs:

- during `ty add` and every other create, before anything starts,
- on every `ty start` and every start from the UI or an agent,
- as the first check of [`ty check`](/reference/cli#ty-check) ("compose config check").

When a rule fails, nothing starts and Treeyard prints every problem at once:

```
The compose config isn't safe to run:
  web: port 8080:8080 binds every interface; use "127.0.0.1:${PORT}:8080"
  db: container_name "shop-db" is fixed; remove it so each workspace gets its own container
```

Because the check reads the resolved config, a rule applies no matter which file or `extends` a setting comes from.

## How Treeyard runs the stack

Each workspace's stack is a compose project named `ty-<name>-<key>`, from [`name`](/reference/configuration#name) and the workspace key, lowercased, with every character other than letters, digits, `_` and `-` turned into `-`.
For the workspace `SHOP-142` of the project `shop`, that is `ty-shop-shop-142`.

Treeyard calls Docker Compose as:

```sh
docker compose -p ty-shop-shop-142 --project-directory <root worktree> \
  -f <root worktree>/docker-compose.treeyard.yml \
  -f ~/.treeyard/stacks/ty-shop-shop-142/treeyard.override.yml ...
```

- The project directory is the workspace's root worktree, so relative paths such as `./services/api` point into the workspace.
- The compose files are read from the workspace's worktree, so a branch can change them.
- The last file is an override Treeyard writes on every start; don't edit it.

### Labels

The override adds these labels to every service and to every volume that isn't `external`:

| Label | Value |
| --- | --- |
| `dev.treeyard.owned` | `true` |
| `dev.treeyard.project` | The project name |
| `dev.treeyard.key` | The workspace key |
| `dev.treeyard.root` | The root worktree |

Treeyard finds its own containers and volumes by these labels: for the Ports view, the running-stack limit, and `ty prune`, which removes stacks whose workspace is gone.
Images Treeyard builds and the snapshot volumes it creates carry `dev.treeyard.owned` and `dev.treeyard.project` too.

### Internal-only workspaces

A workspace created with `--no-ports` has no port block.
Its override resets every service's `ports` to an empty list, so nothing is published on the host, and the port rules below don't apply.
Its port variables are set to `0`.

## Ports and images in the compose file

Treeyard passes the [workspace environment](/reference/environment) to Docker Compose, so the compose file can use every variable in it.

Each entry of [`compose.services.<name>.ports`](/reference/configuration#ports) becomes a variable holding a port in the workspace's block:

```ts
// treeyard.config.ts
compose: {
  files: ['docker-compose.treeyard.yml'],
  services: {
    api: { ports: { API_PORT: 1, API_DEBUG_PORT: 29 }, http: 'API_PORT' },
    cache: { ports: { CACHE_PORT: 79 } },
  },
},
images: {
  api: { dockerfile: 'services/api/Dockerfile', inputs: ['services/api/package.json'], env: 'API_IMAGE' },
},
```

```yaml
# docker-compose.treeyard.yml
services:
  api:
    image: ${API_IMAGE}
    ports: ["127.0.0.1:${API_PORT}:3000", "127.0.0.1:${API_DEBUG_PORT}:9229"]
    depends_on: [cache]
  cache:
    image: redis:7-alpine
    ports: ["127.0.0.1:${CACHE_PORT}:6379"]
```

On the block `20100–20199`, `API_PORT` is `20101`, `API_DEBUG_PORT` is `20129` and `CACHE_PORT` is `20179`.
When another process holds one of those ports at start, Treeyard moves that variable to a free port in the block and the compose file picks it up; see [Ports](/concepts/how-it-works#ports).

Each entry of [`images`](/reference/configuration#images) becomes a variable holding the image tag, for example `API_IMAGE=treeyard/shop-api:4f1c9a0b2d3e5f60`.
Use it as `image: ${API_IMAGE}` instead of a `build:` section, so workspaces with the same inputs share one image.

Inside the stack, services reach each other by service name and container port (`redis://cache:6379`), as in any compose project.

## Ports

### Publish ports on 127.0.0.1 only

Message: `<service>: port <published>:<target> binds <address or every interface>; use "127.0.0.1:${PORT}:<target>"`

Test databases use known passwords, so no stack port may listen on other interfaces.
The host address must be exactly `127.0.0.1`; `localhost`, `0.0.0.0` and IPv6 addresses are refused.

::: code-group

```yaml [Bad]
services:
  web:
    ports: ["${WEB_PORT}:8080"]
```

```yaml [Good]
services:
  web:
    ports: ["127.0.0.1:${WEB_PORT}:8080"]
```

:::

To reach stack ports from another computer, use the port forwarding of [network access](/guide/network-access) instead.

### Give every published port a host port

Message: `<service>: port <target> is published on a random host port on every interface; use "127.0.0.1:${PORT}:<target>", or "expose" for internal ports`

A port without a host port gets a random one on every interface.
Publish it on a port variable, or use `expose` when only other services need it.

::: code-group

```yaml [Bad]
services:
  db:
    ports: ["5432"]
```

```yaml [Good]
services:
  db:
    ports: ["127.0.0.1:${DB_PORT}:5432"]
```

```yaml [Good, internal only]
services:
  db:
    expose: ["5432"]
```

:::

### Publish single ports, not ranges

Message: `<service>: port range <range> isn't allowed; publish single ports`

::: code-group

```yaml [Bad]
services:
  ftp:
    ports: ["127.0.0.1:21000-21010:21000-21010"]
```

```yaml [Good]
services:
  ftp:
    ports: ["127.0.0.1:${FTP_PORT}:21", "127.0.0.1:${FTP_DATA_PORT}:21000"]
```

:::

### Stay inside the workspace's block

Message: `<service>: port <port> is outside the workspace's block <lo>–<hi>`

A fixed port number collides with the main stack and with other workspaces.
Declare a port variable in `compose.services.<name>.ports` and use it.

::: code-group

```yaml [Bad]
services:
  api:
    ports: ["127.0.0.1:3000:3000"]
```

```yaml [Good]
services:
  api:
    ports: ["127.0.0.1:${API_PORT}:3000"]
```

:::

### Don't use the host network

Message: `<service>: network_mode "host" shares the host's ports; use published ports instead`

::: code-group

```yaml [Bad]
services:
  api:
    network_mode: host
```

```yaml [Good]
services:
  api:
    ports: ["127.0.0.1:${API_PORT}:3000"]
```

:::

## Names

### No container_name

Message: `<service>: container_name "<name>" is fixed; remove it so each workspace gets its own container`

A fixed container name allows only one container of that name on the machine, so a second workspace can't start.

::: code-group

```yaml [Bad]
services:
  db:
    image: postgres:16
    container_name: shop-db
```

```yaml [Good]
services:
  db:
    image: postgres:16
```

:::

### No fixed volume or network names

Message: `<volumes|networks>.<key>: fixed name "<name>"; remove "name" so each workspace gets its own`

Without `name`, Compose names a volume `<project>_<key>`, and every workspace gets its own.
A `name` that equals that default is accepted.

::: code-group

```yaml [Bad]
volumes:
  db-data:
    name: shop-db-data
```

```yaml [Good]
volumes:
  db-data: {}
```

:::

### No external volumes or networks

Message: `<volumes|networks>.<key>: external <volumes|networks> are shared between stacks; remove "external"`

::: code-group

```yaml [Bad]
networks:
  backend:
    external: true
```

```yaml [Good]
networks:
  backend: {}
```

:::

### No host paths through volume driver options

Message: `volumes.<key>: driver_opts.device mounts a host path; use a bind mount inside the workspace instead`

::: code-group

```yaml [Bad]
volumes:
  uploads:
    driver_opts: { type: none, o: bind, device: /srv/uploads }
```

```yaml [Good]
services:
  api:
    volumes: ["./services/api/uploads:/app/uploads"]
```

:::

## Mounts and files

### Bind mounts stay inside the workspace

Message: `<service>: bind mount <path> is outside the workspace; declare it in compose.readOnlyMounts and mount it read-only`

A bind mount's source must be inside the workspace's root worktree.
Relative paths resolve against the root worktree, and symbolic links are followed, so a link inside the workspace can't point out of it.

::: code-group

```yaml [Bad]
services:
  web:
    volumes: ["/home/me/shop/services/web:/app"]
```

```yaml [Good]
services:
  web:
    volumes: ["./services/web:/app"]
```

:::

Mounting `./services/web` mounts the workspace's own worktree of `web`, so the container sees the branch you work on.

### Shared paths outside the workspace are read-only

Message: `<service>: bind mount <path> must be read-only (":ro")`

For data that lives outside the workspace, such as shared fixtures, list the path in [`compose.readOnlyMounts`](/reference/configuration#compose) and mount it with `:ro`.
`readOnlyMounts` entries resolve against the root worktree, or are absolute paths.

::: code-group

```yaml [Bad]
# readOnlyMounts: ['../shared-fixtures']
services:
  api:
    volumes: ["../shared-fixtures:/fixtures"]
```

```yaml [Good]
# readOnlyMounts: ['../shared-fixtures']
services:
  api:
    volumes: ["../shared-fixtures:/fixtures:ro"]
```

:::

### Secret and config files stay inside the workspace

Message: `<secrets|configs>.<key>: file <path> is outside the workspace; declare it in compose.readOnlyMounts`

`file:` secrets and configs follow the bind mount rule: inside the workspace, or under a path in `readOnlyMounts`.

::: code-group

```yaml [Bad]
secrets:
  api-key:
    file: /home/me/.secrets/api-key
```

```yaml [Good]
secrets:
  api-key:
    file: ./config/api-key   # git-ignored, written by `files` in treeyard.config.ts
```

:::

To get a local secret into each workspace, copy it from the main checkout with [`files`](/reference/configuration#files).

### Build contexts stay inside the workspace

Message: `<service>: build context <path> is outside the workspace`

This applies to `build.context` and to every entry of `build.additional_contexts`.

::: code-group

```yaml [Bad]
services:
  api:
    build: { context: /home/me/shop/services/api }
```

```yaml [Good]
services:
  api:
    build: { context: ./services/api }
```

:::

A service with `build:` is built by Compose in every workspace.
To share one image between workspaces, declare it in [`images`](/reference/configuration#images) and use `image: ${API_IMAGE}`.

## Privileges and namespaces

### No privileged containers

Message: `<service>: privileged gives the container full access to the host; remove it`

::: code-group

```yaml [Bad]
services:
  api:
    privileged: true
```

```yaml [Good]
services:
  api:
    image: ${API_IMAGE}
```

:::

### No host devices

Message: `<service>: devices expose host devices; remove them`

::: code-group

```yaml [Bad]
services:
  api:
    devices: ["/dev/fuse"]
```

```yaml [Good]
services:
  api:
    image: ${API_IMAGE}
```

:::

### No extra capabilities

Message: `<service>: cap_add <capabilities> grants extra privileges; remove it`

::: code-group

```yaml [Bad]
services:
  api:
    cap_add: [SYS_ADMIN]
```

```yaml [Good]
services:
  api:
    image: ${API_IMAGE}
```

:::

### Keep the container's confinement

Message: `<service>: security_opt "<option>" turns off the container's confinement; remove it`

Options that contain `unconfined` (for example `seccomp:unconfined`, `apparmor:unconfined`) and `label:disable` are refused.
Other `security_opt` entries, such as `no-new-privileges:true`, are fine.

::: code-group

```yaml [Bad]
services:
  api:
    security_opt: ["seccomp:unconfined"]
```

```yaml [Good]
services:
  api:
    security_opt: ["no-new-privileges:true"]
```

:::

### No namespaces outside the stack

Message: `<service>: <pid|ipc|uts|userns_mode|cgroup> "<value>" shares a namespace outside the stack; remove it`

`pid`, `ipc`, `uts`, `userns_mode` and `cgroup` may not be `host` or `container:<name>`.

::: code-group

```yaml [Bad]
services:
  worker:
    ipc: host
```

```yaml [Good]
services:
  worker:
    ipc: "service:api"
```

:::

### Join other services, not outside containers

Message: `<service>: network_mode "container:<name>" joins a container outside the stack; use "service:<name>" instead`

::: code-group

```yaml [Bad]
services:
  sidecar:
    network_mode: "container:shop-api"
```

```yaml [Good]
services:
  sidecar:
    network_mode: "service:api"
```

:::

::: warning The rules are not a sandbox
The check keeps stacks apart from each other and stops the common ways a compose file reaches the host.
It doesn't make the code in a workspace safe to run: a stack that mounts the Docker socket, for example, can still control the host.
See [Security](/concepts/security).
:::

## Extending your main compose file

You don't need to copy your main compose file.
List it first in `compose.files` and add a small file for workspaces that changes only what the rules require; Compose merges the files in order.

```ts
compose: {
  files: ['docker-compose.yml', 'docker-compose.treeyard.yml'],
  services: {
    api: { ports: { API_PORT: 1 }, http: 'API_PORT' },
    db: { ports: { DB_PORT: 6 } },
  },
},
```

Suppose the main file has fixed ports and names:

```yaml
# docker-compose.yml (your main stack)
services:
  api:
    build: ./services/api
    ports: ["3000:3000"]
    depends_on: [db]
  db:
    image: postgres:16
    container_name: shop-db
    ports: ["5432:5432"]
    volumes: ["db-data:/var/lib/postgresql/data"]
volumes:
  db-data: {}
```

When Compose merges files, `ports` lists are combined, so the workspace file replaces them with Compose's `!override` tag and removes settings with its `!reset` tag:

```yaml
# docker-compose.treeyard.yml
services:
  api:
    image: ${API_IMAGE}
    build: !reset null
    ports: !override ["127.0.0.1:${API_PORT}:3000"]
  db:
    container_name: !reset null
    ports: !override ["127.0.0.1:${DB_PORT}:5432"]
```

Run [`ty check <KEY>`](/reference/cli#ty-check), or `ty add --dry-run` and then `ty add`, to see whether the merged result passes.
Compose's own `extends` and `include` work too, since the check reads the resolved config.

Treeyard never starts, stops or changes your main stack.
It only reads its ports, under the compose project name in [`compose.mainProject`](/reference/configuration#compose).
