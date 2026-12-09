# Updating

How you update Treeyard depends on how you installed it: as a project's dev dependency, as the machine service, or as the desktop app.
This page covers each, the update checks and channels, and how a new version rewrites `treeyard.config.ts` for you.

## Which install you have

The status line at the bottom of the sidebar, and **Install mode** in the **Updates** view, say how this Treeyard runs:

| Install mode | Version comes from | How it updates |
| --- | --- | --- |
| Project | The `treeyard` dev dependency in the project's `package.json` | You bump the dependency and commit it |
| Machine service | Its own installs under `~/.treeyard/versions` | `ty service update`, verified, with rollback and optional automatic patches |
| Desktop app | The installed app | Over the air: it downloads the new release and installs it when you restart |

A machine can have more than one: each project pins its own version, and the machine service or the desktop app runs its own.

## A project install

Treeyard is a dev dependency, so everyone on the project runs the same version, and an update is a change you commit like any other.

### Check

```sh
npx ty update
```

```text
Treeyard 1.5.0 is available (running 1.4.2).
Update this project:
  npm install -D treeyard@1.5.0
Then commit package.json and the lock file.
```

The command matches the project's package manager: `pnpm add -D`, `yarn add -D` or `bun add -d` when the project has that lock file.
On the latest version it says "You’re on the latest stable version (1.4.2)."
When the registry can't be reached, it says so and Treeyard keeps working.

In the web UI, **Updates** shows the same command with **Copy**, and a link to the release notes.

### Update

1. Run the install command in the main checkout.
2. Run `ty migrate` with the new version, to rewrite `treeyard.config.ts` if the new version changed its format; see [Config migrations](#config-migrations).
3. Commit `package.json`, the lock file and the migrated `treeyard.config.ts`.

Workspaces keep running: stacks, volumes and ports don't depend on the Treeyard version.
Each workspace's root worktree is a checkout of its own branch, so it keeps its pinned version until that branch merges the update.

::: tip Preview the config change first
**Preview the config change** in the Updates view asks the new version how it would rewrite this project's `treeyard.config.ts`, and shows the diff before you install anything in the project.
For that, Treeyard installs the new version under `~/.treeyard/versions`, from the npm registry the verified way the [machine service](/guide/machine-service#updates) uses, or from your `updateFrom` file; the project's files don't change.
:::

## The machine service

The [machine service](/guide/machine-service) updates itself in place, with checks before it switches and the previous version kept for rollback:

```sh
npx ty service update            # the newest version on your channel
npx ty service update 1.5.0      # a given version
npx ty service rollback          # back to the previous version
npx ty service auto on           # install patch releases automatically
```

In the web UI, **Updates** shows **Prepare 1.5.0**, then the config diff of every registered project, then **Switch to 1.5.0**; **Roll back to 1.4.1** appears while a previous version is installed.

An update installs the new version next to the current one, verifies the registry signatures and provenance, runs a health check that loads every registered project, shows the config diff, backs up the registry, and only then switches and restarts.
A registered project whose pinned version would fall outside the new version's range blocks the update until you update that project.
Automatic updates install only patch releases at least 3 days old.

Every step, the version range rule, offline updates and rollback are on the [Machine service](/guide/machine-service#updates) page.

## The desktop app

The [desktop app](/guide/desktop-app#updates) updates itself over the air.
It downloads a newer release in the background and, when the download is done, its **Updates** view shows **Restart to update**.
Choose it to install the new version and start again; a `.deb` asks for your password first.

When the app can't update itself, the Updates view shows **Download 1.5.0** instead, which opens the release page.
That happens with a macOS build that isn't signed with a Developer ID, and with an app started from an unpacked folder.
Download the file for your system and install it over the old one, the same way you installed it:

| System | File | Install |
| --- | --- | --- |
| Ubuntu, Debian (x64) | `Treeyard-<version>-linux-amd64.deb` | `sudo apt install ./Treeyard-<version>-linux-amd64.deb` |
| Other Linux (x64) | `Treeyard-<version>-linux-x86_64.AppImage` | Replace the old file, then `chmod +x` it |
| macOS (Apple silicon) | `Treeyard-<version>-mac-arm64.dmg` | Drag Treeyard to Applications and replace the old one |

Workspaces, stacks and settings stay as they are.
The `ty` command at `~/.treeyard/bin/ty` is written again on the next start, so it runs the new version.

## Update checks

Treeyard checks for a newer version and shows it in the **Updates** view, with a "1 new" counter in the sidebar.

- A project install and the machine service ask your npm registry for the newest `treeyard` version, so a private registry in your `.npmrc` is honoured.
- The desktop app asks GitHub for the newest release, and downloads it when there is one.

Neither sends project names or paths.
The answer is cached for 12 hours in `~/.treeyard/update-check.json`.
`ty update` and **Check now** always ask again.

### Channels

| Channel | npm | Desktop app |
| --- | --- | --- |
| Stable (default) | The `latest` tag | The newest release |
| Beta | The `beta` tag: pre-releases such as `1.5.0-beta.1` | The newest release, pre-releases included |

```sh
npx ty update --channel beta
npx ty update --channel stable
```

The **Channel** switch in the Updates view does the same.

### Turn checks off

```sh
npx ty update --off
npx ty update --on
```

Or switch off **Check for updates** in the Updates view.
With checks off, Treeyard doesn't ask on its own; `ty update` and **Check now** still check when you ask, and automatic updates of the machine service stop.

These settings apply to every Treeyard on the machine and live in `~/.treeyard/config.json`:

```json
{
  "updateCheck": true,
  "channel": "stable",
  "autoUpdate": false
}
```

`autoUpdate` applies to the machine service only.
For machines without registry access, `updateFrom` names a package file to check and install from; see [Offline updates](/guide/machine-service#offline-updates).

### Breaking versions

A new major version, or a new minor version while Treeyard is at `0.x`, may need changes to `treeyard.config.ts`.
The Updates view marks it **Breaking change** and keeps **Copy** (project) or **Prepare** (machine service) off until you tick "I’ve read the breaking change".
`ty service update` asks you to confirm, or takes `--yes`.
Read the release notes, linked next to the version, first.

## Config migrations

When a version changes the format of `treeyard.config.ts`, it carries a migration that rewrites the file for you instead of asking you to edit it by hand.

```sh
npx ty migrate            # show each change and its diff, then rewrite the file
npx ty migrate --check    # only show it; exits 1 when something would change
npx ty migrate --json     # the plan as JSON
```

```text
• Top-level `test` and `seed` move into `commands`, where they keep their meaning (`ty test`, seeding on create).
- test: { service: 'api', run: ['npm', 'test', '--'] },
  …
+ commands: {
+   test: { service: 'api', run: ['npm', 'test', '--'] },
+ },
✓ Rewrote /home/you/code/shop/treeyard.config.ts; review it and commit.
```

When nothing needs to change, it prints that the file is up to date.
The rewrite keeps the rest of the file, including comments, as it was.
Review the diff and commit it with the version bump.

Old keys keep loading until you migrate, so an update never stops a project from working.
`ty doctor` shows a **Config format** warning while a migration is pending.

Before the machine service switches to a new version, it asks that version how it would migrate each registered project and shows the diffs; after switching, run `ty migrate` in each listed project and commit the result.

See the [CLI reference](/reference/cli#ty-update) for `ty update`, `ty migrate` and `ty service`.
