# Development

This page is for people who work on Treeyard itself: building it, running its tests, building the desktop app and this site, and cutting a release.

## Requirements

- Linux on x64 or macOS on Apple silicon, the two platforms CI tests.
- Node.js 22.12 or newer.
- Git 2.38 or newer.
- Docker with Compose v2.24 or newer, for the tests that start stacks.
- Chromium from Playwright, for the browser tests (see [Tests](#tests)).

## Build

```sh
git clone https://github.com/magusoft-corp/treeyard && cd treeyard
npm ci
npm run build        # compiles src/ to dist/ with tsc
npm run typecheck    # type-checks src/, test/ and the example's TypeScript without writing files
```

Run the CLI you built with `node dist/cli.js`, for example against the example project:

```sh
node examples/shop/setup.mjs /tmp/ty-demo      # builds three repos; prints /tmp/ty-demo/shop
cd /tmp/ty-demo/shop
node <path-to-treeyard>/dist/cli.js add DEMO-1 api web --trust
node <path-to-treeyard>/dist/cli.js ui
```

Treeyard keeps its state in `~/.treeyard`.
Set `TREEYARD_HOME` to another folder to keep a development build away from your real workspaces.

## Tests

The tests use [Vitest](https://vitest.dev) and live in `test/`.
`npm test` builds first (`pretest`), then runs every test file one after the other.

```sh
npm test                    # everything that can run on this machine
npm run test:unit           # test/unit only: fast, needs nothing but Node
npm run test:integration    # test/integration: real git, real servers, Docker and a browser where available
npx vitest run test/unit/compose.test.ts    # one file
```

Tests that need something the machine lacks are skipped, not failed:

| Needs | Tests |
| --- | --- |
| Node only | Everything in `test/unit` |
| Git | Every file in `test/integration`, which builds real repos from fixtures |
| Docker | `stack-docker` |
| Docker and Chromium | `ui-e2e` |
| Chromium | `ui-flows`, `ui-machine`, `ui-agents`, and the browser case in `pulls` |
| A network address besides loopback | the cases from another address and the port forwarding in `ui-network` |

Install the Chromium the browser tests use with:

```sh
npx playwright-core install chromium
```

The test setup points `TREEYARD_AGENTS_HOME` at a temporary folder, so no test reads or changes your real AI agents' settings.

### Scripts

| Script | What it does |
| --- | --- |
| `scripts/spike-nested-worktrees.sh [dir]` | Checks the nested worktree layout on the installed Git; see the [spike](/contributing/spike-nested-worktrees) |
| `node scripts/lock-stress.mjs [rounds] [processes]` | Many processes reserve port blocks at once, for several rounds; every slot must be unique |
| `scripts/service-smoke.sh` | Installs the real machine service, checks that it answers on port 7700 and serves a registered project, then uninstalls it; meant for CI runners, not your machine |
| `scripts/desktop-smoke.sh <command> [args…]` | Starts a packaged desktop app, checks that it serves the UI and that its `ty` command runs without Node |
| `node scripts/screenshots.mjs [demo dir]` | Regenerates the screenshots in `docs/images` |

## Desktop app

The desktop app is an Electron shell, `desktop/main.js`, around the same web UI server, packaged with [electron-builder](https://www.electron.build) from `electron-builder.yml`.

```sh
npm run desktop         # build, then start the app from the source tree
npm run desktop:dir     # build, then package an unpacked app into dist-desktop/
npm run desktop:dist    # build, then package the installers into dist-desktop/
```

`desktop:dist` builds the targets of the platform you run it on:
an AppImage and a `.deb` for x64 on Linux, and a `.dmg` and a `.zip` for arm64 on macOS.
It also writes the update feed, `latest-linux.yml` or `latest-mac.yml` (for a beta version too), which the app's over-the-air updater reads from each GitHub release.
Files are named `Treeyard-<version>-<os>-<arch>.<ext>`.

The app is packaged without an asar archive, because the `ty` command runs `dist/cli.js` from inside the app with Electron running as Node.
On a Mac without a signing certificate, sign ad hoc, because an arm64 Mac won't start unsigned code:

```sh
npm run build && npx electron-builder --publish never -c.mac.identity=- -c.mac.notarize=false
```

Check a packaged app with the smoke script.
It uses a temporary `TREEYARD_HOME`, waits for the UI on the port in `desktop.json` (7701 by default) and runs the app's `ty --version` with a minimal `PATH`:

```sh
# Linux, without a display
scripts/desktop-smoke.sh xvfb-run -a dist-desktop/*.AppImage
# macOS: the app copied out of the DMG
scripts/desktop-smoke.sh /path/to/Treeyard.app/Contents/MacOS/Treeyard
```

### Trying an over-the-air update

Build an older and a newer version, serve the newer one's feed, and start the older app with `TREEYARD_UPDATE_FEED` pointing at it:

```sh
npm run desktop:dist                                    # 0.1.0 in dist-desktop/
npx electron-builder --linux AppImage --publish never \
  -c.extraMetadata.version=0.1.1 -c.directories.output=/tmp/feed
(cd /tmp/feed && python3 -m http.server 8765 --bind 127.0.0.1) &
TREEYARD_HOME=/tmp/ty-home TREEYARD_UPDATE_FEED=http://127.0.0.1:8765/ \
  dist-desktop/Treeyard-0.1.0-linux-x86_64.AppImage
```

Within a few seconds the Updates view shows the download, then **Restart to update**, after which `Treeyard-0.1.1-linux-x86_64.AppImage` takes the place of the 0.1.0 file.

::: tip AppImage on Ubuntu
An AppImage needs FUSE 2 (`libfuse2t64` on Ubuntu 24.04).
AppArmor on Ubuntu 24.04 stops the AppImage's browser sandbox, and the AppImage then starts without it; the `.deb` installs its own AppArmor profile and keeps the sandbox.
:::

## Screenshots

The images in `docs/images` come from the example project.
`scripts/screenshots.mjs` builds the example shop in a demo folder (default `/tmp/acme`) with Treeyard installed as a dev dependency, creates workspaces with running stacks and test runs, starts `ty ui`, and captures each view with [Snaptern](https://github.com/magusoft-corp/snaptern)'s MCP server.
It needs Docker and Chrome or Chromium.

```sh
SNAPTERN_MCP=/path/to/snaptern-mcp node scripts/screenshots.mjs
```

## This documentation site

The site is [VitePress](https://vitepress.dev), with its own `package.json` in `docs/`.
The navigation and sidebar are in `docs/.vitepress/config.mts`.

```sh
cd docs
npm ci
npm run dev        # local server with live reload
npm run build      # static site in docs/.vitepress/dist
npm run preview    # serve the built site
```

Write one sentence per line, link between pages with root-relative links without an extension (`/guide/workspaces`), and take every command, flag, key and default from the code.

## Continuous integration

GitHub Actions runs these workflows from `.github/workflows/`:

| Workflow | Job | Runs on | What it does |
| --- | --- | --- | --- |
| `ci.yml` | test | ubuntu-24.04, macos-15 | `npm ci`, typecheck, the nested worktree spike, Chromium (Linux only), `npm test`, `npm pack --dry-run` |
| `ci.yml` | lock-stress | ubuntu-24.04, macos-15 | 10 rounds of 30 processes reserving port blocks |
| `ci.yml` | service | ubuntu-24.04, macos-15 | `scripts/service-smoke.sh`: install, query and uninstall the machine service |
| `ci.yml` | desktop | ubuntu-24.04, macos-15 | Packages the desktop app, starts the installed `.deb`, the AppImage and the app from the DMG with the smoke script, and uploads the files for 14 days |
| `docs.yml` | build, deploy | ubuntu-24.04 | Builds this site; on `master`, deploys it to GitHub Pages |
| `release.yml` | release, desktop | ubuntu-24.04, macos-15 | See [Releasing](#releasing) |

`ci.yml` runs on pushes to `master` and on every pull request; `docs.yml` only when `docs/` or its own workflow changes.
macOS runners have no Docker and CI installs Chromium only on Linux, so on macOS the Docker and browser tests skip and everything else runs.
In CI the macOS desktop package is always signed ad hoc, so it starts on the arm64 runner; only the release workflow uses real signing secrets.

## Releasing

1. Bump `version` in `package.json` and commit.
2. Push a matching tag:

   ```sh
   git tag v0.2.0 && git push origin v0.2.0
   ```

A tag `v*.*.*` starts `release.yml`:

- **release** checks that the tag equals `v` plus the `package.json` version, runs the typecheck and every test, packs the npm package and attests its build provenance.
  It creates the GitHub release as a draft with the package file and generated notes, and publishes the package to GitHub Packages as `@<owner>/treeyard`.
  With the `NPM_TOKEN` secret set, it also publishes to npm with provenance, which the machine service's verified updates require.
- **desktop** then builds the desktop app on Linux and macOS, attests the installers' build provenance and uploads them to the same release, with the update feed (`latest-*.yml`, the macOS zip and the block maps) that installed apps update from.
  Without the macOS signing secrets, installed Macs can't update over the air and get a download link instead.
- **publish** takes the release out of draft once both desktop jobs succeeded, so installed apps only ever see a release with its update files.

A version with a prerelease suffix, such as `v0.2.0-beta.1`, is marked as a prerelease on GitHub and published under the `beta` tag instead of `latest`.

### Secrets

| Secret | Used for |
| --- | --- |
| `NPM_TOKEN` | Publishing to npm; without it the npm step is skipped |
| `CSC_LINK` | The macOS signing certificate, as electron-builder reads it |
| `CSC_KEY_PASSWORD` | The certificate's password |
| `APPLE_ID` | Apple ID for notarization |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password of that Apple ID |
| `APPLE_TEAM_ID` | Apple developer team ID |

Without `CSC_LINK`, the DMG is signed ad hoc and not notarized; with the certificate but without all three Apple secrets, it is signed but not notarized.
Users of a build that isn't notarized must clear the quarantine flag once; see [Desktop app](/guide/desktop-app).

## Project layout

```
src/
├── cli.ts              the ty command (commander)
├── index.ts            the package's exports: defineConfig, Project and their types
├── mcp.ts              the MCP server (ty mcp): JSON-RPC over stdio
├── ui/server.ts        the web UI's HTTP server and API
└── core/               everything the CLI, UI and MCP server share
    ├── project.ts      plan, create, start, test, remove: the Project class
    ├── config.ts       config types, defaults and validation
    ├── migrations.ts   config rewrites for ty migrate
    ├── compose.ts      docker compose calls, the compose check, labels
    ├── git.ts          worktrees, branches, status
    ├── ports.ts        port blocks and conflicts
    ├── registry.ts     ~/.treeyard/registry.json
    ├── journal.ts      journaled steps, resume and rollback
    ├── trust.ts        trust hashes and diffs
    ├── images.ts       image hashes and builds
    ├── snapshots.ts    snapshot keys and volume copies
    ├── host.ts         services on the host
    ├── machine.ts      settings, doctor, ports overview, caches, housekeeping, update checks
    ├── service.ts      the machine service: install, verified updates, rollback
    ├── network.ts      network mode: addresses, token, port forwarding
    ├── agents.ts       AI agent registration
    ├── pulls.ts        pull request workspaces
    ├── projects.ts     registered projects
    └── exec.ts, fsutil.ts, paths.ts, templates.ts
ui/                     the web UI: index.html, app.js, app.css (no build step)
desktop/main.js         the Electron app
electron-builder.yml    desktop packaging
build/                  app icons
examples/shop/          the example project, also used by the integration tests
scripts/                spike, smoke tests, lock stress, screenshots
test/unit, test/integration
docs/                   this site
```

The CLI, the UI server and the MCP server are thin layers over `src/core`; see [How it works](/concepts/how-it-works#one-core-three-front-ends).
