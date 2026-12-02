# Example shop

A made-up project for trying Treeyard and for its integration tests.

| Folder | Becomes | Contents |
|---|---|---|
| `root/` | the root repo | `treeyard.config.ts`, `docker-compose.treeyard.yml`, a config template |
| `api/` | submodule `services/api` | a Node API that counts visits in Redis, its Dockerfile, seed script and tests |
| `web/` | submodule `services/web` | a Node web server that proxies `/api` to the workspace's API |

`setup.mjs <dir>` turns these folders into three repos with a shared history and clones the main checkout to `<dir>/shop`:

```sh
node examples/shop/setup.mjs /tmp/ty-demo
cd /tmp/ty-demo/shop
npx ty add DEMO-1 api web --trust   # with treeyard installed, or node <treeyard>/dist/cli.js
```

The stack has an `api` service built from `services/api/Dockerfile` (shared by hash between workspaces), a `web` service that mounts its worktree read-only, a `cache` (Redis) that starts as a dependency, and an optional `worker`.
