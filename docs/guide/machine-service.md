# Machine service

The machine service runs Treeyard in the background with one web UI at `127.0.0.1:7700` for every registered project.
It also keeps installed versions side by side, so it can update itself with checks and roll back.

## Machine service or project UI

A project install gives each project its own `ty ui`: a server that runs while the command runs, on a free port, with a new link each time.
The machine service is the alternative:

| | `ty ui` in a project | Machine service |
| --- | --- | --- |
| Projects | One | Every registered project, with a switcher in the sidebar |
| Runs | While the command runs | In the background, started at login and restarted on failure |
| Address | A free port, new token each run | `127.0.0.1:7700`, the same link across restarts |
| Version | The project's pinned dev dependency | Its own installs under `~/.treeyard/versions` |
| Updates | Bump the dev dependency ([Updating](/guide/updating)) | Verified update, rollback, optional automatic patches |

Housekeeping, network access and the AI agent setup work the same in both.
The [desktop app](/guide/desktop-app) is a third way to get one UI for every project, without Node.js.

Once the service runs, `ty ui` in a project uses it when it fits that project's version; see [Which UI opens](/guide/web-ui#which-ui-opens).

## Install

```sh
npx ty service install
```

This installs the copy of Treeyard you run the command from under `~/.treeyard/versions/<version>`, checks that it starts and loads every registered project, and starts it as a background service:

- **Linux:** a systemd user service, `~/.config/systemd/user/treeyard.service`, enabled and started with `systemctl --user enable --now`.
- **macOS:** a launchd agent, `~/Library/LaunchAgents/dev.treeyard.service.plist`, loaded into your login session.

It prints the link to open:

```text
✓ Treeyard 1.4.2 runs as a machine service: http://127.0.0.1:7700/?t=…
```

Two options choose another source:

```sh
npx ty service install --version 1.4.2          # from the npm registry, signatures and provenance verified
npx ty service install --from ./treeyard-1.4.2.tgz   # from a package file or folder
```

Installs always run with npm install scripts off.

::: warning Linux without systemd
When `systemctl` isn't available, the install writes everything but can't start the service.
Run `ty ui --machine` yourself, for example from your session's autostart.
:::

## Status and uninstall

```sh
npx ty service status
```

```text
✓ Running · 1.4.2 · active
  http://127.0.0.1:7700/?t=…
  previous version 1.4.1 kept for rollback
  installs patch releases automatically
```

`--json` prints the same, with the update history.

```sh
npx ty service uninstall
```

Stops and disables the service and removes its unit file.
The installed versions stay in `~/.treeyard/versions`, and workspaces, stacks and settings are untouched.

## Port and link

The service listens on `127.0.0.1:7700`.
Its port and token are kept in `~/.treeyard/service.json`, readable only by you, so the link stays the same across restarts and `ty ui` can open it.
To run it on another port by hand, use `ty ui --machine --port <n>`.

The service starts with `--quiet`, so the link never lands in its log; `ty service status` prints it.

## Projects

The service shows every project registered on the machine.
A project registers when:

- it creates a workspace;
- you run `ty ui` in it while the service runs and fits its version;
- you add it by hand:

```sh
npx ty project add            # the project in the current folder
npx ty project add ~/code/shop
npx ty project ls             # id, name, folder and pinned version of each
npx ty project rm 3a9f0c12de  # by id or folder
```

`ty project rm` only unregisters: the project's workspaces and stacks stay.
In the UI, **Add project…** in the project switcher does the same as `ty project add`.
The list lives in `~/.treeyard/projects.json`; a project whose folder no longer exists is left out.

## Versions

The service always runs `~/.treeyard/current`, a link to one folder under `~/.treeyard/versions`:

```text
~/.treeyard/
├── current -> versions/1.4.2
├── versions/
│   ├── 1.4.1/
│   └── 1.4.2/
├── service.json
└── update-history.json
```

Switching versions changes the link and restarts the service.

### The version range rule

Each project pins its own Treeyard version as a dev dependency.
The service serves a project only when that pin is in its range: the same major version, and for `0.x` versions also the same minor version.
Treeyard reads the pin from the project's installed `node_modules/treeyard`, else from the range in `package.json`; a project without a pin always fits.

| Service | Project pins | Fits |
| --- | --- | --- |
| 1.4.2 | 1.2.0 | Yes |
| 1.4.2 | 2.0.0 | No |
| 0.6.1 | 0.6.0 | Yes |
| 0.6.1 | 0.5.3 | No |

A project outside the range is marked "version mismatch" in the project switcher and under **Needs attention**: you can look at it, but every change is refused.
Run `ty ui` in that project to use its own copy, and update one side.

## Updates

```sh
npx ty service update            # the newest version on your channel
npx ty service update 1.5.0      # a given version
```

In the UI, open **Updates**, then **Prepare 1.5.0** and **Switch to 1.5.0**.

An update runs these steps and changes nothing until the last one:

1. **Wait for quiet.**
   It refuses while a create, removal or other operation runs, in any Treeyard process.
   Running stacks keep running either way.
2. **Check the range.**
   A registered project whose pin falls outside the new version's range blocks the update until you update that project's pin.
3. **Install and verify.**
   The new version is installed into a staging folder with install scripts off.
   From the registry, its signatures are checked with `npm audit signatures`, and its provenance attestation must name Treeyard's own repository, `github.com/magusoft-corp/treeyard`, as the source.
   Only then does it move to `~/.treeyard/versions/<version>`, next to the current one.
4. **Health check.**
   The new version must report its version and load every registered project.
5. **Show the config diff.**
   It asks the new version how it would rewrite each project's `treeyard.config.ts` and shows the diff.
   In the UI, **Prepare** ends here.
6. **Confirm.**
   A breaking version (a new major, or a new minor in `0.x`) or any config change needs your confirmation: a checkbox in the UI, a prompt or `--yes` on the CLI.
7. **Back up the registry** to `~/.treeyard/registry.json.before-<version>.bak`.
8. **Switch** `current` to the new version and restart the service.

When a step fails, the service stays on its version and the failed install is removed.
When you don't confirm, the new version stays installed next to the current one until the next update.
After switching, run `ty migrate` in each listed project and commit the result; see [Config migrations](/guide/updating#config-migrations).

### Rollback

```sh
npx ty service rollback
```

Switches back to the previous version, which stays installed, after a health check.
In the UI, **Roll back to 1.4.1** appears in **Updates** while a previous version is installed.
Workspaces created meanwhile are kept.
The **History** list in the Updates view shows each install, failure and rollback.

### Automatic updates

```sh
npx ty service auto on
```

With automatic updates on, the service installs patch releases by itself (1.4.2 to 1.4.3, never 1.5.0):

- only releases at least 3 days old, and never pre-releases;
- only while no operation runs;
- only when update checks are on;
- at most once every 6 hours.

It goes through the same verified update as above.
A patch release that would change a project's config doesn't switch; update it by hand.
Minor and major versions always wait for you.
The switch in the UI is **Install patch releases automatically** in **Updates**.

### Offline updates

On a machine without access to the npm registry, point Treeyard at a package file made with `npm pack`, in `~/.treeyard/config.json`:

```json
{
  "updateFrom": "/srv/packages/treeyard-1.5.0.tgz"
}
```

The `TREEYARD_UPDATE_FROM` environment variable does the same.
Update checks then read the version inside that file, and `ty service update` and the Updates view install from it.
Registry signatures and provenance don't apply to a local file, so verify it yourself first, for example with `gh attestation verify treeyard-1.5.0.tgz --repo magusoft-corp/treeyard`.

Automatic updates always come from the registry and ignore `updateFrom`.

## systemd and launchd details

Both units run the same command, with the Node.js and `PATH` you installed from:

```text
<node> ~/.treeyard/current/node_modules/treeyard/dist/cli.js ui --machine --no-open --quiet
```

They set `TREEYARD_HOME` to `~/.treeyard`.

On Linux the systemd unit has `Restart=on-failure` and is wanted by `default.target`, so it starts at login.
Its output goes to the user journal:

```sh
systemctl --user status treeyard
journalctl --user -u treeyard
```

On macOS the launchd agent has `RunAtLoad` and `KeepAlive`, and writes its output to `~/.treeyard/logs/service.log`.

::: tip After a Node.js upgrade
The unit starts the `node` binary you installed with.
When that binary moves, for example after a Node version manager upgrade, run `ty service install` again with the new Node.
:::

Every file the service uses is listed in [Files and settings](/reference/files).
