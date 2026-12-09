import { app, BrowserWindow, Menu, Tray, clipboard, dialog, nativeImage, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSettings } from '../dist/core/machine.js';
import { paths } from '../dist/core/paths.js';
import { serve } from '../dist/ui/server.js';
import { createUpdater } from './updater.js';

const ICON = fileURLToPath(new URL('./icon.png', import.meta.url));
const LOCAL_BIN = join(homedir(), '.local', 'bin');
const CONNECT_URL = 'http://connect.treeyard.invalid/';
const WEB = { contextIsolation: true, sandbox: true, nodeIntegration: false };

let srv = null;
let win = null;
let tray = null;
let quitting = false;
let wrapper = null;
let localBinOnPath = false;

// Apps started from the dock or a launcher get a minimal PATH, without Homebrew, nvm or ~/.local/bin.
async function fixPath() {
  const out = await new Promise((resolve) =>
    execFile(process.env.SHELL || '/bin/sh', ['-ilc', 'printf "\\n__TY%s__TY" "$PATH"'], { timeout: 5000, encoding: 'utf8' }, (_e, stdout) => resolve(stdout || '')),
  );
  const login = (/__TY(.*?)__TY/s.exec(out)?.[1] ?? '').split(delimiter);
  const current = (process.env.PATH ?? '').split(delimiter);
  localBinOnPath = [...login, ...current].includes(LOCAL_BIN);
  process.env.PATH = [...new Set([...login, ...current, '/opt/homebrew/bin', '/usr/local/bin', LOCAL_BIN].filter(Boolean))].join(delimiter);
}

async function desktopConfig() {
  let saved = {};
  try {
    saved = JSON.parse(await readFile(paths.desktop(), 'utf8'));
  } catch {}
  const config = {
    port: Number.isInteger(saved.port) && saved.port > 0 && saved.port < 65536 ? saved.port : 7701,
    token: typeof saved.token === 'string' && /^[0-9a-f]{32,}$/.test(saved.token) ? saved.token : randomBytes(24).toString('hex'),
  };
  await mkdir(paths.home(), { recursive: true });
  await writeFile(paths.desktop(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(paths.desktop(), 0o600);
  return config;
}

const portFree = (port) =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });

const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

// `ty` without Node: the packaged app runs as Node and finds the CLI next to its own binary,
// because an AppImage is mounted at a new path on every start.
async function writeWrapper() {
  if (!app.isPackaged) return null;
  const exe = process.env.APPIMAGE || process.execPath;
  const file = join(paths.home(), 'bin', 'ty');
  const boot =
    'const p=require("node:path"),f=require("node:fs"),u=require("node:url");const d=p.dirname(process.execPath);' +
    'const c=[p.join(d,"resources","app","dist","cli.js"),p.join(d,"..","Resources","app","dist","cli.js")].find((x)=>f.existsSync(x));' +
    'if(!c){console.error("Treeyard: the command line was not found in the app. Start Treeyard once to repair ty.");process.exit(127)}' +
    'if(process.env.APPIMAGE&&process.argv[1]==="--no-sandbox")process.argv.splice(1,1);' +
    'import(u.pathToFileURL(c).href)';
  // An AppImage adds --no-sandbox itself where user namespaces are off, in front of -e, which Node refuses.
  // Passing the flag as an argument stops that; the boot script drops it again.
  const mark = process.env.APPIMAGE ? ' --no-sandbox' : '';
  const script = `#!/bin/sh
app=${shq(exe)}
if [ ! -x "$app" ]; then
  echo "Treeyard is no longer at $app. Start Treeyard once to repair the ty command." >&2
  exit 127
fi
export TREEYARD_DESKTOP=1 TREEYARD_TY=${shq(file)}
ELECTRON_RUN_AS_NODE=1 exec "$app" -e ${shq(boot)} --${mark} "$@"
`;
  await mkdir(join(paths.home(), 'bin'), { recursive: true });
  await writeFile(`${file}.tmp`, script, { mode: 0o755 });
  await chmod(`${file}.tmp`, 0o755);
  await rename(`${file}.tmp`, file);
  return file;
}

async function installTy() {
  const dest = join(LOCAL_BIN, 'ty');
  try {
    await mkdir(LOCAL_BIN, { recursive: true });
    const existing = await lstat(dest).catch(() => null);
    if (existing && !existing.isSymbolicLink()) throw new Error(`${dest} already exists and isn’t a link made by Treeyard. Remove it and try again.`);
    if (existing) await unlink(dest);
    await symlink(wrapper, dest);
  } catch (e) {
    dialog.showErrorBox('Can’t install the ty command', e.message);
    return;
  }
  await dialog.showMessageBox({
    type: 'info',
    message: 'The ty command is installed',
    detail: localBinOnPath
      ? `${dest} now runs this app. Open a new terminal and run: ty --help`
      : `${dest} now runs this app, but ${LOCAL_BIN} is not on your PATH.\nAdd this line to your shell profile and open a new terminal:\n\nexport PATH="$HOME/.local/bin:$PATH"`,
  });
}

function openExternal(url) {
  try {
    if (['http:', 'https:', 'mailto:'].includes(new URL(url).protocol)) void shell.openExternal(url);
  } catch {}
}

// A window stays on the origin it was opened for; everything else goes to the system browser.
function confine(contents, origin) {
  contents.setWindowOpenHandler(({ url }) => {
    if (URL.canParse(url) && new URL(url).origin === origin) return { action: 'allow', overrideBrowserWindowOptions: { icon: ICON, autoHideMenuBar: true, webPreferences: WEB } };
    openExternal(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (child) => confine(child.webContents, origin));
  contents.on('will-navigate', (e, url) => {
    if (URL.canParse(url) && new URL(url).origin === origin) return;
    e.preventDefault();
    openExternal(url);
  });
}

function createWindow() {
  win = new BrowserWindow({ width: 1360, height: 880, minWidth: 720, minHeight: 480, title: 'Treeyard', icon: ICON, backgroundColor: '#111315', webPreferences: WEB });
  confine(win.webContents, new URL(srv.link).origin);
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    const closing = win;
    readSettings()
      .catch(() => ({}))
      .then((s) => {
        if (s.network) {
          showTray();
          closing.hide();
        } else if (process.platform === 'darwin') closing.destroy();
        else quit();
      });
  });
  win.on('closed', () => (win = null));
  void win.loadURL(srv.link);
}

function showMain() {
  if (!srv) return;
  if (!win || win.isDestroyed()) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function showTray() {
  if (tray) return;
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: process.platform === 'darwin' ? 18 : 24 }));
  tray.setToolTip('Treeyard is serving on the network');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Treeyard', click: showMain },
      { label: 'Open in browser', click: () => openExternal(srv.link) },
      { type: 'separator' },
      { label: 'Quit', click: quit },
    ]),
  );
  tray.on('click', showMain);
}

function quit() {
  quitting = true;
  app.quit();
}

function connectTo(link) {
  let url;
  try {
    url = new URL(link.trim());
  } catch {}
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    dialog.showErrorBox('Not a Treeyard link', 'Paste the http or https link that the other Treeyard shows under Network.');
    return;
  }
  const remote = new BrowserWindow({ width: 1280, height: 840, title: `Treeyard on ${url.host}`, icon: ICON, backgroundColor: '#111315', webPreferences: { ...WEB, partition: 'persist:remote' } });
  confine(remote.webContents, url.origin);
  remote.on('page-title-updated', (e) => e.preventDefault());
  void remote.loadURL(url.href);
}

async function connectPrompt() {
  const pasted = String(await Promise.resolve(clipboard.readText()).catch(() => '')).trim();
  const value = /^https?:\/\/\S+$/.test(pasted) ? pasted.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`) : '';
  const html = `<!doctype html><meta charset="utf-8"><title>Connect to another Treeyard</title>
<style>body{font:14px system-ui,sans-serif;margin:20px;background:#111315;color:#e8eaed}label{display:block;margin-bottom:8px}
input{width:100%;box-sizing:border-box;padding:8px;border-radius:6px;border:1px solid #3a3f45;background:#1b1e21;color:inherit;font:inherit}
p{color:#9aa0a6;font-size:12px}button{float:right;padding:7px 16px;border-radius:6px;border:0;background:#7ddc9a;color:#0b1f15;font:inherit;font-weight:600}</style>
<form action="${CONNECT_URL}"><label for="u">Link from the other Treeyard</label>
<input id="u" name="u" type="url" required autofocus placeholder="http://host:7700/?t=…" value="${value}">
<p>The other machine shows this link under Network. It opens in its own window.</p><button>Connect</button></form>`;
  const prompt = new BrowserWindow({ width: 520, height: 210, resizable: false, minimizable: false, maximizable: false, parent: win ?? undefined, modal: !!win, autoHideMenuBar: true, icon: ICON, backgroundColor: '#111315', webPreferences: { ...WEB, partition: 'prompt' } });
  prompt.setMenuBarVisibility(false);
  prompt.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  prompt.webContents.on('will-navigate', (e, url) => {
    e.preventDefault();
    if (!url.startsWith(CONNECT_URL)) return;
    const link = new URL(url).searchParams.get('u') ?? '';
    prompt.destroy();
    connectTo(link);
  });
  void prompt.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function buildMenu() {
  const actions = [
    { id: 'browser', label: 'Open in browser', click: () => openExternal(srv.link) },
    { id: 'connect', label: 'Connect to another Treeyard…', click: connectPrompt },
    { id: 'ty', label: 'Install ty command', enabled: !!wrapper, click: installTy },
  ];
  const quitItem = { id: 'quit', label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: quit };
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'Treeyard', submenu: mac ? [{ role: 'about' }, { type: 'separator' }, ...actions, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, quitItem] : [...actions, { type: 'separator' }, quitItem] },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      ...(mac ? [{ role: 'windowMenu' }] : []),
    ]),
  );
}

async function start() {
  await fixPath();
  const config = await desktopConfig();
  wrapper = await writeWrapper();
  process.env.TREEYARD_DESKTOP = '1';
  if (wrapper) process.env.TREEYARD_TY = wrapper;
  const updater = createUpdater({
    beforeQuit: () => (quitting = true),
    // An AppImage update is written under the new version's file name, so ty must follow it.
    moved: (path) => {
      process.env.APPIMAGE = path;
      void writeWrapper().catch(() => {});
    },
  });
  srv = await serve(null, { machine: true, desktop: true, desktopUpdate: updater, port: (await portFree(config.port)) ? config.port : 0, token: config.token, open: false, quiet: true });
  for (const part of ['persist:remote', 'prompt']) session.fromPartition(part).setPermissionRequestHandler((_c, _p, done) => done(false));
  buildMenu();
  createWindow();
  if ((await readSettings().catch(() => ({}))).network) showTray();
  updater.start();
}

if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  app.on('second-instance', showMain);
  app.on('activate', showMain);
  app.on('before-quit', () => (quitting = true));
  app.on('window-all-closed', () => {});
  app.whenReady().then(start).catch((e) => {
    dialog.showErrorBox('Treeyard can’t start', e?.stack ?? String(e));
    app.exit(1);
  });
}
