# What is Treeyard?

Treeyard gives each development task its own git worktrees and its own isolated Docker Compose stack, created and removed in one step.
Your main checkout and your main stack keep running while you work on other tasks next to them.

![The Treeyard web UI with four workspaces of the example shop project](../images/hero.png)

## The problem

Most projects have one checkout and one local stack.
That works for one task at a time, and breaks down as soon as there are several:

- Switching branches to review a colleague's change stops the work you were doing, and their migrations run against your database.
- Two branches can't run their tests at the same time, because both want the same ports, containers and volumes.
- An AI agent working on a task needs a checkout and a stack of its own, or it edits your files and resets your data.
- A project made of a root repo with submodules or nested repos needs the right branch in each repo, and git worktrees alone don't handle that.

Treeyard solves this by giving every task a *workspace*: a separate set of worktrees with a separate stack on separate ports.
It works with any project that runs its local stack with Docker Compose, from a single repo to a root repo with several submodules or nested repos.
Each project describes itself in a committed `treeyard.config.ts`; Treeyard knows nothing else about your project.

## Core concepts

```text
main checkout  ~/code/shop                      main stack "shop" (your own ports)
├── treeyard.config.ts
├── services/api   (submodule)
└── services/web   (submodule)

workspace SHOP-142  ~/code/treeyard/shop/SHOP-142/
├── (root worktree, branch feature/SHOP-142-round-order-totals)
├── services/api   repo worktree, branch feature/SHOP-142-…
└── services/web   empty folder (not part of this task)
     │
     └── stack ty-shop-shop-142 on ports 20100–20199, bound to 127.0.0.1
```

### Project

A repo with a `treeyard.config.ts` in the root of its main checkout.
The config names the project, the repos a workspace can include, the compose services and their ports, and the commands you run in a workspace.
See [Setting up a project](/guide/setting-up-a-project).

### Main checkout and main stack

The checkout you already work in, and the compose stack it runs day to day.
Treeyard never starts, stops or changes your main stack; it only reads its ports so it can show them next to the workspaces'.

### Workspace

Everything that belongs to one task: a root worktree, the repo worktrees you chose, a port block and a stack.
Workspaces live next to the main checkout, in `../treeyard/<project>/<KEY>/` by default.

### Key

The name of a workspace: a ticket key such as `SHOP-142`, or a lowercase slug such as `fix-login`.
A pasted ticket URL or branch name works too; Treeyard takes the ticket key out of it.
The key names the folder, the default branch (`feature/<KEY>-<title>`) and the stack.

### Root worktree

A git worktree of the root repo, on its own branch.
It is the workspace folder itself.

### Repo worktrees

Worktrees of the submodules or nested repos the task touches, added inside the root worktree at their usual paths.
They share the main checkout's git objects, so nothing is cloned.
Repos you didn't choose stay empty folders.

### Stack

A Docker Compose project named `ty-<project>-<key>`, with its own containers, networks and volumes.
Only the services of the chosen repos start, plus optional services you turn on and the services they depend on.

### Port block

100 ports reserved for the workspace, at `20000 + slot × 100`, so the first workspace gets `20100–20199`.
Each service port is a fixed offset in the block, and every published port binds `127.0.0.1`.
Blocks are recorded in a registry shared by every project on the machine, so two workspaces never take the same ports.

## Removing a workspace

Removing a workspace removes its stack and volumes, then the repo worktrees, then the root worktree, then the port block.
It refuses to remove uncommitted changes and keeps every branch.
Treeyard never commits, pushes or forces anything.

[How it works](/concepts/how-it-works) explains each step in more detail.

## What Treeyard is not

Treeyard isolates stacks for testing; it is not a sandbox.
Code in a workspace runs with your user's rights, like code in your main checkout.

- Workspaces separate data and ports, not privileges.
  A stack that mounts the Docker socket lets code in that workspace reach the host.
- Hooks, compose files and templates come from the repo, so Treeyard shows them and asks before it runs them, and asks again when they change.
  That review is a check for you, not a security boundary.
- It is not a deployment or CI tool.
  It runs your local development stack, many times over.

[Security](/concepts/security) lists what Treeyard does protect against.

## Ways to drive it

All of these call the same core, so they behave the same.

| Interface | Use it for | Read more |
| --- | --- | --- |
| `ty` command | Creating, testing and removing workspaces from a terminal or a script | [Command line](/reference/cli) |
| Web UI (`ty ui`) | Seeing every workspace, its services, tests, logs and changes in a browser | [The web UI](/guide/web-ui) |
| Desktop app | One window for every project, with its own `ty` command and no Node.js needed | [Desktop app](/guide/desktop-app) |
| MCP server | Letting AI agents create, test and remove their own workspaces | [AI agents](/guide/ai-agents) |
| Machine service | One background UI for every project on the machine, with verified updates | [Machine service](/guide/machine-service) |

The web UI can also be opened from other computers on your network; see [Network access](/guide/network-access).

## Next steps

- [Install Treeyard](/guide/installation).
- Try it with the example project in [Getting started](/guide/getting-started).
- Add it to your own project with [Setting up a project](/guide/setting-up-a-project).
