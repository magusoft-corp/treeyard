# Design decisions

The [specification](/contributing/spec) left some questions open, and later work raised new ones.
This page records what was decided and why, so you can tell a deliberate limit from a missing feature.

## Decisions on the spec's open questions

### Nested worktrees hold up

The spec's first task was a spike: does a root worktree plus worktrees of its submodules work on current Git?
It does, from Git 2.38 on, with two details Treeyard handles: Git won't remove a root worktree whose submodule folders are missing until the empty folders are back, and it refuses a root with submodules initialised inside it.
See the [spike](/contributing/spike-nested-worktrees) and [Nested worktrees](/concepts/how-it-works#nested-worktrees).

### Workspaces live next to the main checkout

Workspaces live in a sibling folder of the main checkout, `../treeyard/<name>/<KEY>`, rather than under the home folder.
Set [`workspaces.dir`](/reference/configuration#workspaces) to put them elsewhere.

### Services run in Docker or on the host

Every service runs in Docker by default.
A service whose config has a [`host`](/reference/configuration#host) command can run on your machine instead, per workspace, as a process Treeyard starts, watches and stops.

### AI agents get their own workspaces through MCP

The spec's phase 1 answer was that agents don't get a workspace by default, and that `ty env --json` and "Open agent here" hand one to them.
Both still work for agents without MCP.
Treeyard now also runs an MCP server, so agents can plan, create, test and remove their own workspaces; see [AI agents](/guide/ai-agents).
An agent can never trust a project's hooks: that stays with you.

### Two hours idle, three stacks at once

A stack is stopped after 120 minutes without activity, and at most 3 stacks run at once.
The spec asked whether these suit a 16 GB machine; they are the defaults until measurements say otherwise.
Both are defaults, set in [`limits`](/reference/configuration#limits), and `ty start --force` goes past the running limit.

### TypeScript, not Rust, for now

Treeyard is written in TypeScript behind one shared core, and installs as a plain npm package.
The language mostly changes how fast the tool itself starts, not how fast a stack starts; for that, Treeyard reuses built images and seeded data.
If the Node start-up time turns out to matter, the core can move to a Rust binary shipped inside the npm package, with the same package name and the same `ty` command.

### Project workflows are named commands

Lifecycle verbs (`add`, `start`, `stop`, `rm` and the rest) stay built in.
Everything specific to a project, such as tests, seeding, migrations and end-to-end runs, is a named [command](/reference/configuration#commands) in the config, run with `ty run`.
The design follows a comparison of DDEV, Lando, worktrunk, devcontainers, Conductor, Tilt and mise.

## Later decisions

### A desktop app as well as npm

The spec planned installs from npm only: in a project as a dev dependency, or on a machine as a background service.
That leaves out people who don't run Node.js, and anyone who wants Treeyard as an app rather than a dev dependency.

Treeyard therefore also ships an Electron desktop app.
It needs only Git and Docker, shows every registered project in one window like the machine service, and brings its own `ty` command and MCP server, which run the CLI from inside the app.
The npm package stays the way to pin one version per project.
See [Desktop app](/guide/desktop-app).

### Linux x64 and macOS arm64 only

Treeyard is built and tested on Linux on x64 and macOS on Apple silicon.
Every test, smoke and packaging job in CI runs on both, and the desktop app is built as an AppImage and a `.deb` for Linux x64 and a `.dmg` for macOS arm64.
Linux on arm64 and macOS on Intel aren't supported yet; `ty doctor` warns on them.
Adding a platform means adding it to CI first, so it isn't claimed before it is tested.

### No Windows build: use WSL2

Windows is out of scope in the spec, and there is no Windows build.
On Windows, install the `.deb` inside WSL2, where Git and Docker run too; with WSLg the app's window opens on the Windows desktop.

### Network mode is off by default, with its own token

Using a strong machine's stacks from a laptop is useful, but a UI that creates workspaces and runs commands must not be reachable by default.
Treeyard listens only on `127.0.0.1` until you turn network access on.

When it is on, other computers use a separate network token, and the two tokens never cross:
a connection from the network accepts only the network token, and one from the machine itself only the local token.
Replacing the network link signs every other computer out without touching the local session.
Anything that acts on the host's own desktop, or decides what the host trusts, stays on the host.
See [Network mode](/concepts/security#network-mode).

### Plain HTTP on the network

Network mode serves plain HTTP, without encryption, and covers IPv4 addresses.
Treeyard doesn't manage certificates; where the traffic needs encryption, run network mode over a VPN such as Tailscale, which encrypts it.
The Network view and `ty ui --network` say so when you turn network access on, and ask you to use it only on a network you trust.
