# Getting started

This tutorial runs Treeyard on the example project in the Treeyard repository, from the first workspace to its removal.
It takes about ten minutes and leaves nothing behind.

## What you need

- Git, Docker with Compose v2.24 or newer, and Node.js 22.12 or newer to build the example; see [Installation](/guide/installation#requirements).
- A `ty` command.
  If you installed the [desktop app](/guide/desktop-app) and its `ty` command, use that.
  Otherwise, build Treeyard from the repository in the next step.

## 1. Get the example

The example project lives in [examples/shop](https://github.com/magusoft-corp/treeyard/tree/master/examples/shop) of the Treeyard repository.
Clone the repository:

```sh
git clone https://github.com/magusoft-corp/treeyard
cd treeyard
```

Without the desktop app's `ty` command, build Treeyard and point `ty` at the build for this shell:

```sh
npm ci && npm run build
alias ty="node $PWD/dist/cli.js"
```

Now build the example as real git repos:

```sh
node examples/shop/setup.mjs /tmp/ty-demo
```

The script creates three bare "remote" repos under `/tmp/ty-demo/remotes`, clones the main checkout to `/tmp/ty-demo/shop` and prints that path.
The main checkout holds:

```text
/tmp/ty-demo/shop
├── treeyard.config.ts           the project's Treeyard config
├── docker-compose.yml           the main stack (Redis)
├── docker-compose.treeyard.yml  the stack each workspace runs
├── config/local.env.tpl         a template written into each workspace
├── services/api                 submodule: a Node API that counts visits in Redis
└── services/web                 submodule: a web server that passes /api to the API
```

The workspace stack has an `api` service built from `services/api/Dockerfile`, a `web` service, a `cache` service (Redis) that starts because `api` depends on it, and an optional `worker`.
Open `treeyard.config.ts` to see how the project describes this; [Setting up a project](/guide/setting-up-a-project) explains each part.

Go to the main checkout and check the machine:

```sh
cd /tmp/ty-demo/shop
ty doctor
```

No line should start with `✕`, except `Trust`, which the next step fixes.
Warnings (`!`), for example about VS Code, don't stop the tutorial.
If Docker or Compose fails, see [Troubleshooting](/guide/troubleshooting#ty-doctor).

## 2. Trust the project

Treeyard runs the project's hooks, compose files and templates, which come from the repo.
So before it runs them for the first time, it shows them and asks:

```sh
ty trust
```

Read the files it prints, then answer `y`.
Treeyard remembers this version and asks again only when those files change.
You can also pass `--trust` to `ty add` to accept without the prompt.

## 3. Create a workspace

Preview the workspace first; `--dry-run` changes nothing:

```sh
ty add DEMO-1 api web --dry-run
```

```text
DEMO-1 → /tmp/ty-demo/treeyard/shop/DEMO-1
  root         feature/DEMO-1  New branch from origin/main
  api          feature/DEMO-1  New branch from origin/main
  web          feature/DEMO-1  New branch from origin/main
  stack        ty-shop-demo-1 · ports 20100–20199 on 127.0.0.1 · about 0.2 GB
```

It lists the steps it would run below that.
The workspace is a sibling of the main checkout, each repo gets a new branch `feature/DEMO-1` from its base on origin, and the stack gets the first free block of 100 ports.
Your output can differ in the details, for example a later port block when other workspaces already exist.

Now create it:

```sh
ty add DEMO-1 api web
```

Treeyard reserves the ports, creates the root worktree and the `api` and `web` worktrees, writes `config/local.env` from its template, checks the compose file, builds the `api` image, starts the stack and runs the `seed` command.
It then saves a snapshot of the seeded Redis data, so the next workspace can skip seeding.
At the end it prints the links of the services:

```text
✓ DEMO-1 is ready in 24 s.
  api          http://127.0.0.1:20101
  web          http://127.0.0.1:20130
  cd /tmp/ty-demo/treeyard/shop/DEMO-1
```

Open the `web` link in a browser: the page is served by this workspace's own web server, which talks to this workspace's own API and Redis.

::: tip Repo choices
`api` and `web` on the command line are repos from the config.
`api=feature/my-branch` picks a branch, `api=feature/my-branch@develop` also picks the base, and `web=@detached` checks out the base without a branch.
See [`ty add`](/reference/cli#ty-add) for every option.
:::

## 4. Look around

List the workspaces, then look at one in detail:

```sh
ty ls
ty status DEMO-1
```

`ty status` shows each repo's branch, how far it is ahead of and behind its base, uncommitted changes, and each service with its ports.

Scripts and AI agents get the same facts as JSON:

```sh
ty env DEMO-1 --json
```

The main checkout hasn't changed.
`git -C /tmp/ty-demo/shop status` still shows `main`, and the workspace's files live only in `/tmp/ty-demo/treeyard/shop/DEMO-1`.

## 5. Run tests and commands

The project's `test` command runs `node --test` inside the workspace's `api` container.
Run every test, then one file:

```sh
ty test DEMO-1
ty test DEMO-1 test/visits.test.js
```

Each run ends with a summary such as `✓ DEMO-1: 3 / 3 passed`, and Treeyard records the last result for `ty ls` and the UI.

Make a test fail on purpose, in the workspace, not in the main checkout:

```sh
cd /tmp/ty-demo/treeyard/shop/DEMO-1
sed -i.bak "s/'ok'/'OK'/" services/api/test/health.test.js && rm services/api/test/health.test.js.bak
ty test DEMO-1
```

The `api` container mounts the workspace's `services/api` folder, so the test sees your change at once and fails with `✕ DEMO-1: 1 failed · 2 passed`.
`ty diff DEMO-1` shows the change against the base, across every repo of the workspace.

Undo it again:

```sh
git -C services/api checkout -- test/health.test.js
```

Named commands come from `commands` in the config.
List them, then run two:

```sh
ty run DEMO-1
ty run DEMO-1 visits
ty run DEMO-1 verify
```

`visits` asks the web app for the visit counter, and `verify` runs the `seed` and `test` commands in order.
To reset the data at any time, run `ty seed DEMO-1`; it restores the seeded snapshot.
[Tests and commands](/guide/tests-and-commands) covers checks, seeds and snapshots.

## 6. Open the web UI

```sh
ty ui
```

`ty ui` starts a local server and opens your browser with a session link.
With the desktop app, the same view is already open in its window.

![The Tests tab of a workspace with a failing test](../images/tests.png)

Select `DEMO-1` to see its Services, Tests, Commands, Logs, Caches and Changes tabs.
Press `C` to open the New workspace dialog, which previews branches, ports and memory before anything runs, and `?` for every keyboard shortcut.
[The web UI](/guide/web-ui) describes each view.

Stop `ty ui` with `Ctrl+C` when you are done.

## 7. Run a second task next to it

Create a second workspace with only the API:

```sh
cd /tmp/ty-demo/shop
ty add DEMO-2 api
```

`DEMO-2` gets the next port block, `20200–20299`, and its own Redis.
The `api` image and the seeded snapshot come from the cache, because their inputs are the same as in `DEMO-1`, so this create skips the build and the seed.
`services/web` stays an empty folder in `DEMO-2`, because you didn't choose it.

Both stacks now run side by side:

```sh
ty ports
```

## 8. Remove the workspaces

```sh
ty rm DEMO-1
```

Treeyard shows what it will remove, in order: the stack and its volumes, the repo worktrees, the root worktree, then the port block.
Answer `y`.
It refuses when a workspace has uncommitted changes, and it keeps every branch in git; only the folders go.

Remove the second one without the prompt:

```sh
ty rm DEMO-2 --yes
```

The `api` image stays in Treeyard's shared cache for the next workspace.
To remove caches no workspace uses, run `ty cache prune`; see [Caches and housekeeping](/guide/housekeeping-and-caches).
Finally, delete the example with `rm -rf /tmp/ty-demo`.

## Next steps

- [Setting up a project](/guide/setting-up-a-project): add Treeyard to your own project.
- [Workspaces](/guide/workspaces): branches, repos, starting, stopping and removing in depth.
- [Reviewing pull requests](/guide/reviewing-pull-requests): a workspace for a colleague's change in one command.
- [AI agents](/guide/ai-agents): let agents create and test their own workspaces.
- [Command line](/reference/cli): every command and option.
