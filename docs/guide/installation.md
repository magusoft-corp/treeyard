# Installation

Treeyard runs as a desktop app, as a dev dependency of your project, or as a machine service.
This page helps you choose, lists what each route needs, and shows how to check a machine with `ty doctor`.

## Requirements

| Requirement | Version | Needed for |
| --- | --- | --- |
| Operating system | Linux on x64, or macOS on Apple silicon (arm64) | Every route |
| Git | 2.38 or newer | Every route |
| Docker with Compose | Compose v2.24 or newer | Every route |
| Node.js | 22.12 or newer | The npm package and the machine service only |

Docker Desktop, OrbStack and Colima all work.
Linux on arm64 and macOS on Intel aren't supported yet; `ty doctor` warns on them.
There is no Windows build: on Windows, install the Linux `.deb` of the desktop app inside WSL2, as described in [Desktop app](/guide/desktop-app#windows-through-wsl2).

Some features use other tools when they are installed:

- The GitHub CLI (`gh`), signed in with `gh auth login`, for [reviewing pull requests](/guide/reviewing-pull-requests) and the pull request status of each branch.
- VS Code's `code` command, for opening a workspace in VS Code.

## Choose how to install

| Route | Best for | What you get |
| --- | --- | --- |
| [Desktop app](#desktop-app) | Using Treeyard on your own machine without Node.js | One window for every registered project, and a `ty` command bundled with the app |
| [Project dev dependency](#project-dev-dependency) | Teams who want everyone on the same version | `ty` pinned in `package.json`, and a `ty ui` per project |
| [Machine service](#machine-service) | Several projects on one machine, or a shared build box | One background UI at `127.0.0.1:7700` for every registered project, with verified updates and rollback |

The routes combine.
A project that pins Treeyard as a dev dependency can still be shown in the desktop app or the machine service, as long as its pinned version is in the same release line (the same major version, and the same minor version while Treeyard is 0.x).

## Desktop app

The desktop app needs no Node.js or npm, only Git and Docker.
Download it from the [releases page](https://github.com/magusoft-corp/treeyard/releases) and follow [Desktop app](/guide/desktop-app) for each system.

## Project dev dependency

Add Treeyard to the project, so everyone who works on it runs the same version:

::: code-group

```sh [npm]
npm install -D treeyard
npx ty init
npx ty doctor
```

```sh [pnpm]
pnpm add -D treeyard
pnpm ty init
pnpm ty doctor
```

```sh [yarn]
yarn add -D treeyard
yarn ty init
yarn ty doctor
```

:::

`ty init` writes a starter `treeyard.config.ts`; [Setting up a project](/guide/setting-up-a-project) walks you through filling it in.
Commit `treeyard.config.ts`, your Treeyard compose file and the updated `package.json` and lock file.

The rest of these docs write commands as `ty …`.
In a project install, run them as `npx ty …`, `pnpm ty …` or `yarn ty …`.

### From GitHub Packages

Each release is also published to GitHub Packages as `@magusoft-corp/treeyard`.
GitHub Packages needs a token with the `read:packages` scope, even for public packages.

```sh
echo "@magusoft-corp:registry=https://npm.pkg.github.com" >> .npmrc
npm install -D treeyard@npm:@magusoft-corp/treeyard
```

The alias keeps the package name `treeyard`, so `import { defineConfig } from 'treeyard'` and the `ty` command stay the same.

### Verify a release

Every release on the [releases page](https://github.com/magusoft-corp/treeyard/releases) carries the npm package file and the desktop installers, each with a build provenance attestation.
Check a downloaded file with the GitHub CLI:

```sh
gh attestation verify treeyard-<version>.tgz --repo magusoft-corp/treeyard
```

The same command works for the `.AppImage`, `.deb` and `.dmg` files.

## Machine service

The machine service runs one Treeyard in the background for every project on the machine.
It needs Node.js 22.12 or newer and runs as a systemd user service on Linux or a launchd agent on macOS.
Install it from any project install:

```sh
npx ty service install
```

It serves on `127.0.0.1:7700`.
See [Machine service](/guide/machine-service) for registering projects, updates and rollback.

## Check the machine with `ty doctor`

`ty doctor` checks everything Treeyard depends on and prints one line per check:

```text
✓ Platform       linux/x64
✓ Docker         running, 27.3.1 · Ubuntu 24.04.1 LTS
✓ Compose        v2.29.7
✓ Git            2.43.0, supports nested worktrees
✓ Docker memory  15.5 GB limit, room for about 6 stacks besides the main stack
✓ Port range     20100–32699, below the ephemeral range (32768+)
! VS Code        code isn’t on your PATH; Treeyard shows the command to copy
                 macOS: in VS Code run “Shell Command: Install ‘code’ command in PATH”. Linux: the .deb, .rpm and snap packages add it.
✓ Registry       0 workspaces in /home/you/.treeyard/registry.json
```

Inside a project it also checks that `treeyard.config.ts` loads, whether its format is current, whether you have trusted its hooks and compose files, and whether the npm registry is reachable for update checks.

A `✓` passes, a `!` is a warning that doesn't stop Treeyard, and a `✕` is a failure; warnings and failures print their fix underneath.
The command exits with 1 when any check fails, and `ty doctor --json` prints the checks as JSON.
[Troubleshooting](/guide/troubleshooting#ty-doctor) explains each check.

## Next steps

- [Getting started](/guide/getting-started) tries Treeyard with the example project.
- [Setting up a project](/guide/setting-up-a-project) adds it to your own.
