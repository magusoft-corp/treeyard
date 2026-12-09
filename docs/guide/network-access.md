# Network access

Network access lets another computer on your network use Treeyard in its browser, while the workspaces and their Docker stacks run on this one.
It is off by default; Treeyard then answers only on `127.0.0.1`.

## When to use it

A typical setup is a strong desktop or a home server that runs the Docker stacks, and a laptop you work from.
With network access on, the laptop's browser opens the Treeyard UI of the strong machine and creates, starts, tests and removes workspaces there.

The UI is the same as on the host, with a few actions kept for the host only; see [What a network session can do](#what-a-network-session-can-do).

::: warning Plain HTTP
Treeyard serves plain HTTP, without encryption, and anyone with the link controls the workspaces on the machine.
Use network access only on a network you trust, or over a VPN such as Tailscale.
:::

## Turn it on

In the web UI, open **Network** in the sidebar and switch on **Network access**.
Treeyard shows the warning above and asks you to confirm with **Turn on**.

The switch applies at once, without a restart: the Treeyard you switched it in starts listening on every network address of the machine.
It is saved as `network` in `~/.treeyard/config.json`, so the [machine service](/guide/machine-service), the [desktop app](/guide/desktop-app) and every later `ty ui` start with network access on.
Other Treeyards that already run on the machine read the setting only when they start, so they keep their current state until you restart them.
Switching it off stops listening on the network and drops every connection from other computers.

For one run only, without changing the setting, start the project's own UI with `--network`:

```sh
npx ty ui --network
```

It prints the network links next to the local one:

```text
Treeyard UI for shop: http://127.0.0.1:38211/?t=4f1c…
Press Ctrl+C to stop.
On the network (plain HTTP, trusted networks only): http://192.168.1.20:38211/?t=9b07…
```

`--network` always runs the project's own copy, even when the machine service runs.
Without `--port`, `ty ui` takes a free port, so its network link changes on each run; pass `--port` for a link that stays the same.
The machine service listens on port 7700 and the desktop app on 7701 (or a free port when 7701 is taken), so their links stay the same.

## Links

**Links for other computers** in the Network view lists one link per IPv4 address of the machine, each with **Copy**:

```text
http://192.168.1.20:7700/?t=<network token>
```

Open the link in the browser of the other computer.
Like the local link, it carries a token; a new browser tab needs the link again.
Addresses of Docker and other virtual bridges are left out, because no other computer reaches the machine through them.
When the machine has no network address, the view says so; links appear once it joins a network.

### Two tokens

The network link has its own token, separate from the local session token:

- A connection from another computer accepts only the network token.
- A connection from the machine itself accepts only the local session token.

The network token is kept in `~/.treeyard/network.json`, readable only by you, so a bookmarked link keeps working after a restart.
Every Treeyard on the machine (a project's `ty ui`, the machine service, the desktop app) shares it.

**New link…** makes a new network token after you confirm with **Make new link**.
The old link stops working and every other computer is signed out at once; send them the new link.
Other Treeyard processes on the machine follow the new token within about 10 seconds.

A browser that opens an old link sees "Wrong or old network link; copy it again from Network in Treeyard on the host".

## Accepted host names

Treeyard answers only to names it knows, which protects it against DNS rebinding.
**Accepted addresses** in the Network view lists them:

- `127.0.0.1` and `localhost`;
- the machine's IPv4 network addresses;
- its host name, and `<host name>.local` when the host name has no dot;
- every name in `networkHosts`.

A request under any other name gets "Unknown host".
To use another name, such as a DNS alias or a VPN name, add it to `networkHosts` in `~/.treeyard/config.json`:

```json
{
  "network": true,
  "networkHosts": ["devbox.tail1234.ts.net", "devbox.lan"]
}
```

Running Treeyard picks up a changed `networkHosts` within about 10 seconds.
Network access covers IPv4 addresses only.

## What a network session can do

A browser on another computer can do everything about workspaces:

- create workspaces, including from a pull request, and retry or roll back a failed create;
- start and stop stacks, and choose where services run and on which ports;
- run tests, checks and named commands, re-seed and use snapshots;
- read logs, changes, diffs and pull requests;
- add a repo, fetch and pull;
- remove workspaces;
- see ports, the main stack, orphaned stacks, caches and updates, and run doctor.

It can't do anything that acts on the host's own desktop or decides what the host trusts.
These answer "Not available in a network session; do this in Treeyard on the machine itself":

- opening VS Code or a terminal, writing debug configs, and the **Open agent here** command;
- trusting hooks and compose files;
- setting up AI agents (the AI agents view is hidden);
- adding or removing projects;
- installing a machine service update or rolling back, and previewing the config change of an update;
- changing settings: update checks, channel and automatic updates;
- the network switches and **New link…**;
- removing orphaned stacks and removing caches.

The UI shows "This is a network session" in the Network view and "network session" in the status line.

## Forward stack ports

Docker publishes every port of a workspace stack on `127.0.0.1` only, so the service links of a workspace open on the host only.
From another computer you manage workspaces, but a link such as `http://devbox:20101` doesn't answer.

**Forward stack ports** in the Network view, saved as `networkPorts` in `~/.treeyard/config.json`, changes that.
Treeyard then listens on each network address of the machine at the same port numbers as the running stacks, and passes every connection on to `127.0.0.1`.
Service links in the UI use the host name you opened Treeyard with, so they open from the other computer.

- It works only while network access is on.
- It forwards only the ports Docker publishes for Treeyard's own running containers.
  Ports a workspace merely reserves, services that run on the host, and your main stack are not forwarded.
- It follows stacks as they start and stop: after every operation and every 10 seconds.
- A port that something else already serves on the network address is skipped.

::: danger Forwarded ports have no password
Every device on the network can open a forwarded port: web apps, but also databases and caches, which use known test passwords.
Treeyard asks you to confirm with **Forward ports**.
Turn it on only on a network you trust.
:::

## Security advice

- Prefer a VPN such as Tailscale or WireGuard over a shared office or public network.
  Add the VPN name to `networkHosts` when it isn't listed under **Accepted addresses**.
- Treat the network link like a password: anyone who has it controls the workspaces on the machine.
- Make a new link when a link may have leaked, or when a computer should lose access.
- Leave **Forward stack ports** off unless you need the service links from the other computer.

See [Security](/concepts/security) for how Treeyard protects the UI.

## Desktop app

The [desktop app](/guide/desktop-app) follows the same `network` setting.

### Serving from the tray

With network access on, the app shows a tray icon, "Treeyard is serving on the network", with **Open Treeyard**, **Open in browser** and **Quit**.
Closing the window then hides it and keeps Treeyard serving the network; **Open Treeyard** or a click on the icon brings it back.
With network access off, closing the window quits the app on Linux and closes the window on macOS.

### Connect to another Treeyard

**Treeyard → Connect to another Treeyard…** opens another machine's Treeyard in its own window.
Paste the link from that machine's Network view and click **Connect**; a link already on the clipboard is filled in.
The window keeps its own browser storage, apart from the app's own UI, and opens links to other sites in your browser.
