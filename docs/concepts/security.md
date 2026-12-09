# Security

Treeyard keeps workspaces apart from each other and from your main stack so that tests don't collide.
This page explains what it protects, what it doesn't, and how the web UI, network mode and updates are secured.

## Threat model

Treeyard isolates stacks for testing; it is not a sandbox.

It is built to stop accidents: two stacks on the same port, a branch's tests writing into another branch's database, a test database listening on the office network, a removal that throws away uncommitted work.
It is not built to contain hostile code.

- **Code in a workspace runs as you.**
  Commands, hooks and [services on the host](/concepts/how-it-works#services-on-the-host) run with your user's rights, in your home folder, like any script you start yourself.
- **Containers run with Docker's rights.**
  The [compose check](/reference/compose-file) refuses the common ways a compose file reaches the host, but Docker itself remains as powerful as it is on your machine.
- **Workspaces separate data, not privileges.**
  Several AI agents in their own workspaces don't share ports, databases or checkouts, but each one can do whatever your user can do.

Run untrusted code, including untrusted pull requests, the way you would without Treeyard: in a virtual machine or on a machine that holds nothing you care about.

## Trust prompts

The config, the compose files and the templates come from the repo, so a branch or a pull request can change what Treeyard runs.
Treeyard shows these files and asks you to trust them before it runs anything from them, the first time and again whenever any of them changes.
A new workspace is reviewed at the commit it will check out, before anything is created.

A branch's own `treeyard.config.ts` is never loaded, and so never executed, until you have trusted that exact text.
The main checkout's config is loaded as your own code, like a script in `package.json`.

Trust can only come from you, at the machine itself:

- in a terminal, with [`ty trust`](/reference/cli#ty-trust) or the prompt of `ty add`, `ty review`, `ty start` and `ty run`,
- with `--trust` on `ty add`, `ty review` and `ty start`,
- in the web UI opened on the machine itself.

The MCP server never trusts on an agent's behalf, and a [network session](#network-mode) can't trust either.
Both tell you to run `ty trust` instead.

A trust prompt is a review, not a guarantee.
Read the diff the way you would read a change to a build script, and look at hooks, host commands and new bind mounts in particular.
See [Trust](/concepts/how-it-works#trust) for how trusted content is recorded.

## Commands are argument lists

Every command Treeyard runs is a list of arguments passed straight to the program, never a shell string.
That holds for commands, checks, hooks and host services in the config, and for Treeyard's own calls to `git`, `docker` and `gh`.

No shell parses the arguments, so a branch name, a workspace key or a test pattern can't inject a second command.
Values from the workspace environment go into arguments as `{{VAR}}`, which Treeyard fills in before it runs the command; an unknown variable is an error, not an empty string.
Workspace keys are checked against [`workspaces.keyPattern`](/reference/configuration#workspaces) and may never contain `/`, `\` or `..`.

## Ports bind 127.0.0.1

Test databases use known passwords, so no stack may listen on other interfaces.
The compose check refuses every published port that doesn't bind exactly `127.0.0.1`, ports without a host port (Docker would pick one on every interface), port ranges, ports outside the workspace's block and the host network.
See [Compose file rules](/reference/compose-file#ports).

To reach stacks from another computer, use the explicit port forwarding of [network mode](#network-mode).

## What the compose check doesn't stop

The compose check also refuses bind mounts and secret files outside the workspace (except read-only paths you declare), privileged containers, host devices, extra capabilities, turned-off confinement, host namespaces, external volumes and networks, and fixed names.

It can't make a stack safe:

::: warning The Docker socket
A service that mounts the Docker socket (`/var/run/docker.sock`) controls Docker, and through it the host.
If the socket lies outside the workspace, the compose check refuses the mount unless you list it in `readOnlyMounts`, and a read-only mount of a socket still lets the container talk to Docker.
Don't declare the socket for workspaces you don't trust.
:::

The same goes for images: a stack runs whatever its images contain.

## The web UI

The UI is a local web server that can create workspaces and run commands, so it is locked to you.

**Binding.**
`ty ui` listens on `127.0.0.1` only, on a free port (`--port` picks one).
The machine service uses `127.0.0.1:7700`.
The desktop app uses `127.0.0.1:7701`, or a free port when 7701 is taken.
Only [network mode](#network-mode) listens on other addresses.

**Session token.**
Each UI has a random token of 24 bytes.
`ty ui` prints a link with the token, `http://127.0.0.1:<port>/?t=<token>`, and opens it.
The server moves the token into the address's fragment (`#t=…`), which browsers never send to a server; the page keeps it in its own tab's `sessionStorage` and sends it as the `x-ty-token` header with every API request.
Only event streams (operation progress and followed logs), which a browser can't give headers, carry it as `?t=` in the request.
The token is never in a cookie, because the browser would also send a cookie for `127.0.0.1` to every other local server you open.

Every API request without the right token gets `401`, and the server compares tokens in constant time.
POST requests must be `application/json`, which a plain HTML form on another site can't send.
The machine service keeps its token in `~/.treeyard/service.json` and the desktop app in `~/.treeyard/desktop.json`, both readable only by you, so `ty ui` and the app can open them again.

**Host and Origin checks.**
DNS rebinding lets a web page give its own domain the address `127.0.0.1` and then call local servers.
Treeyard answers only requests whose `Host` header is `127.0.0.1:<port>` or `localhost:<port>` (plus the network names in network mode), and refuses others with `421 Unknown host`.
A request with an `Origin` header from any other origin is refused with `403`, so other sites can't send cross-site requests.

**Headers.**
The UI's files are served with this content security policy, so the page loads nothing from other servers and can't be framed:

```
default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'
```

Responses also carry `x-content-type-options: nosniff`, `referrer-policy: no-referrer` and `cache-control: no-store`.

**Desktop app.**
The app's window shows only the UI's own origin.
Any other link opens in your system browser, and only `http`, `https` and `mailto` links open at all.
Its pages run with Electron's sandbox and context isolation, without Node.js access, and windows for another machine's Treeyard run in their own session that refuses every permission request.

## Network mode

[Network access](/guide/network-access) lets other computers use the UI of this machine.
It is off by default, and stays off until you turn it on in the Network view, with `ty ui --network` for one run, or with `network` in `~/.treeyard/config.json`.

When it is on, the UI listens on every IPv4 address of the machine, with these restrictions:

- **Its own token.**
  The network link carries a separate token of 24 random bytes, stored in `~/.treeyard/network.json` and readable only by you.
  A connection from another computer accepts only the network token, and a connection from the machine itself accepts only the local session token, so a leaked network link never opens the host's own session.
- **New link.**
  New link in the Network view replaces the network token, and every other computer is signed out at once.
  Other Treeyard processes on the machine pick up the new token within ten seconds.
  Turning network access off closes every connection from other computers.
- **Names.**
  The server answers only to the machine's network addresses, its host name, `<host name>.local` and the names in `networkHosts`.
- **Host-only actions.**
  A network session can do everything with workspaces: create, start, stop, test, run commands, read logs and diffs, remove.
  It gets `403` for anything that acts on the host's own desktop or decides what the host trusts: opening VS Code or a terminal, debug configs, the agent command, trusting, AI agent setup, adding or removing projects, updating or rolling back the machine service, pruning orphans, removing caches, update previews, settings and the network switches.
- **Stack ports.**
  Docker still publishes stack ports on `127.0.0.1` only.
  With Forward stack ports on (`networkPorts`), Treeyard listens on the network addresses at the same port numbers and passes connections to the stacks, but only for ports that Docker publishes for Treeyard's own running containers, never for a port some other program holds.

::: danger Plain HTTP
Network mode serves plain HTTP, without encryption.
Anyone who can read the traffic or who has the link controls the workspaces on the machine, and forwarded stack ports have no password at all.
Use it only on a network you trust, or over a VPN such as Tailscale.
:::

## Files Treeyard writes

- `~/.treeyard` is created readable only by you (mode `0700`).
- Token files (`service.json`, `network.json`, `desktop.json`) are written with mode `0600`.
- Files rendered from templates into a workspace are written with mode `0600`.
- A file in [`files`](/reference/configuration#files) must be git-ignored and untracked, or Treeyard refuses to write it, so local secrets copied from the main checkout can't be committed by accident.

## Updates

**The machine service** installs a new version only through a verified path:

1. `npm install` of that exact version into its own folder, with install scripts off.
2. `npm audit signatures`, which checks the registry's signatures.
3. The package's SLSA provenance attestation must describe this package and version, match its integrity hash, and name the source repository `https://github.com/magusoft-corp/treeyard`.
4. A health check runs the new version on its own: it must report its version and load every registered project.

Only then does the service switch over; the previous version stays installed for `ty service rollback`.
A package file you give with `updateFrom` or `--from` is installed with install scripts off but can't be checked against the registry, and Treeyard says so.
Automatic updates are opt-in, install only patch releases that are at least three days old, and wait while an operation runs.
See [Updating](/guide/updating).

**The desktop app** never installs updates by itself.
Its Updates view links to the release page, and you install the new file over the old one.

**Release files** on GitHub, both the npm package file and the desktop installers, carry a build provenance attestation.
Check a download with:

```sh
gh attestation verify <file> --repo magusoft-corp/treeyard
```

## What goes over the network

Treeyard itself sends only update checks, and they carry nothing about your project:

- The CLI, `ty ui` and the machine service ask your npm registry for the newest `treeyard` version (`npm view treeyard@latest version`, or `@beta` on the beta channel), honouring a private registry in your npm config.
  Background checks reuse the answer for 12 hours.
- The desktop app asks the GitHub API for the newest Treeyard release.
- With `updateFrom` set, the CLI, `ty ui` and the machine service take the version from that local package file and send nothing.

`ty update --off` turns update checks off; `ty update` still checks when you run it.
`ty doctor` also runs `npm ping` to report whether update checks can reach the registry.

Everything else Treeyard causes on the network is done by the tools you already use, on your behalf:
`git fetch` of `origin` when a workspace is created or fetched, `docker pull` of base images and of the snapshot helper image, image builds, and `gh` calls for the pull request features.
