# Desktop app

The desktop app shows every registered project in one window and brings its own `ty` command.
It needs no Node.js or npm, only Git and Docker.

## Download

Download the file for your system from the [releases page](https://github.com/magusoft-corp/treeyard/releases).

| System | File |
| --- | --- |
| Ubuntu, Debian (x64) | `Treeyard-<version>-linux-amd64.deb` |
| Other Linux (x64) | `Treeyard-<version>-linux-x86_64.AppImage` |
| macOS (Apple silicon) | `Treeyard-<version>-mac-arm64.dmg` |

There is no build for Linux on arm64, macOS on Intel or Windows.
Windows users can run the Linux app [through WSL2](#windows-through-wsl2).

Each file has a build provenance attestation; check a download with the GitHub CLI:

```sh
gh attestation verify Treeyard-<version>-linux-amd64.deb --repo magusoft-corp/treeyard
```

## Install

### Ubuntu and Debian

```sh
sudo apt install ./Treeyard-<version>-linux-amd64.deb
```

The `.deb` adds Treeyard to the application menu and, on systems with AppArmor, installs an AppArmor profile for the app.
Prefer it over the AppImage on Ubuntu.

### AppImage

```sh
chmod +x Treeyard-*.AppImage
./Treeyard-<version>-linux-x86_64.AppImage
```

::: warning AppImage on Ubuntu
An AppImage needs FUSE 2.
Install it with `sudo apt install libfuse2t64`, or `sudo apt install libfuse2` before Ubuntu 24.04.

Ubuntu 24.04 and newer restrict unprivileged user namespaces with AppArmor, which stops the browser sandbox inside the AppImage, so the AppImage starts without it.
The `.deb` installs its own AppArmor profile and keeps the sandbox, so use it where you can.
:::

### macOS

Open the `.dmg` and drag Treeyard to Applications.

::: warning When macOS says the app can't be opened
A build that isn't notarized by Apple is blocked the first time you open it.
Allow it under System Settings → Privacy & Security, or remove the quarantine flag once:

```sh
xattr -dr com.apple.quarantine /Applications/Treeyard.app
```
:::

### Windows through WSL2

There is no Windows build.
Install the `.deb` inside WSL2 with Ubuntu, where Git and Docker run too.
With WSLg, the Treeyard window opens on the Windows desktop.

## First start

The app opens one window that shows every registered project, like the [machine service](/guide/machine-service).
When no project is registered yet, it offers **Add project…**: enter the folder of a main checkout that has a `treeyard.config.ts`.
Later, add more projects from the project switcher at the top of the sidebar.
A project also registers itself when you create a workspace in it with `ty`, and `ty project add <path>` registers one from a terminal.

Apps started from a dock or a launcher get a minimal `PATH`.
On every start, Treeyard reads the `PATH` of your login shell, so it finds `git`, `docker`, `gh` and `code` where your terminal finds them, including Homebrew's folders on macOS.

Only one copy of the app runs at a time; starting it again brings the open window to the front.

## The `ty` command

Every start of the app writes `~/.treeyard/bin/ty`, a small script that runs the command line and the MCP server from inside the app.
It works without Node.js, and commands that Treeyard shows you are written as plain `ty`.

To use it from a terminal, choose **Treeyard → Install ty command**.
This links `~/.local/bin/ty` to that script and tells you when `~/.local/bin` isn't on your `PATH`.
In that case, add this line to your shell profile and open a new terminal:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

Then check it:

```sh
ty --help
ty doctor
```

::: tip
**Install ty command** never replaces a file it didn't make.
When `~/.local/bin/ty` already exists and isn't a link, it says so; remove that file and try again.
:::

When you move or reinstall the app, the script points at the old location until the app starts again, and prints `Treeyard is no longer at … Start Treeyard once to repair the ty command.`
Start the app once and the command works again.

AI agents that you set up from the app's AI agents view start the same command; see [AI agents](/guide/ai-agents).

## Menus

The **Treeyard** menu holds:

| Item | What it does |
| --- | --- |
| Open in browser | Opens the same UI in your default browser, signed in |
| Connect to another Treeyard… | Opens another machine's Treeyard in its own window |
| Install ty command | Links `~/.local/bin/ty` to the app's `ty` command |
| Quit | Quits the app (`Ctrl+Q`, or `⌘Q` on macOS) |

On macOS the menu also has About, Hide and the usual window items.
The Edit and View menus are the standard ones, including reload and zoom.

## Closing the window and the tray

What closing the window does depends on [network access](/guide/network-access):

- **Network access off:** on Linux, closing the window quits the app.
  On macOS, the window closes and the app stays in the dock; click the dock icon to open it again.
- **Network access on:** closing the window keeps Treeyard serving other computers, and it moves to the system tray.
  The tray icon's menu has **Open Treeyard**, **Open in browser** and **Quit**, and clicking the icon opens the window.

## Connecting to another machine

A strong machine can run the Docker stacks while you work from a laptop.
On the other machine, turn on network access in its Network view and copy one of its links.
Then, in the app on your laptop:

1. Choose **Treeyard → Connect to another Treeyard…**.
   When the clipboard holds an `http` or `https` link, the field is already filled in.
2. Paste the link, which looks like `http://host:7700/?t=…`, and choose **Connect**.

The other machine opens in its own window, titled `Treeyard on <host>`.
A network session can create, test and remove workspaces, but it can't trust files, change settings, set up agents or open an editor or terminal on the other machine; see [Network access](/guide/network-access).

## Updates

The app updates itself over the air from the GitHub releases.
It checks 10 seconds after it starts and every 4 hours after that, and includes pre-releases when you choose the beta channel in the Updates view.
When a newer version exists, it downloads it in the background while you keep working; the Updates view shows the progress.

When the download is done, the sidebar shows **Restart** next to Updates, and the Updates view shows **Restart to update**.
Choose it, and Treeyard quits, installs the new version and starts again.
Workspaces, stacks and settings stay as they are.

| Installed from | How the update installs |
| --- | --- |
| AppImage | The new AppImage takes the old file's place, under the new version's file name, and the `ty` command follows it. Quitting Treeyard also installs a downloaded update. |
| `.deb` | Your system asks for your password, then installs the new package with `dpkg`. Only **Restart to update** installs it, never quitting. |
| DMG | The new app replaces the old one in Applications. Quitting Treeyard also installs a downloaded update. |

When the check is off, nothing downloads; **Check now** in the Updates view checks and downloads once.
Turn it off when you don't want the app to ask GitHub; it never sends project names or paths.

::: warning macOS needs a signed build
macOS installs an update only when it is signed with the same Developer ID as the app that is running.
A build without the signing secrets is signed ad hoc, so it doesn't download updates; the Updates view shows **Download &lt;version&gt;** instead: install that file over the old app by hand.
:::

The same fallback, a link to the release page, appears whenever the app can't update itself, for example when it was started from an unpacked folder rather than an installed package.
Downloads wait in `~/.cache/treeyard-updater` on Linux and `~/Library/Caches/treeyard-updater` on macOS.

## Port and token

The app serves its UI on `127.0.0.1:7701`, or on a free port when that one is taken.
It keeps the port and its session token in `~/.treeyard/desktop.json`, readable only by you.
To use another port, change `port` in that file and start the app again.

## Related

- [Installation](/guide/installation) compares the desktop app with the other ways to install.
- [Troubleshooting](/guide/troubleshooting#the-desktop-app) covers an app that doesn't start or open.
- [Files and settings](/reference/files) lists everything under `~/.treeyard`.
