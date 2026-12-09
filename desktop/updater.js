import { app } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import updater from 'electron-updater';
import { readSettings } from '../dist/core/machine.js';

const { autoUpdater } = updater;
const EVERY = 4 * 3600_000;

// How this copy was installed decides whether it can replace itself: the AppImage file, the .deb package or the macOS app.
function installKind() {
  if (!app.isPackaged) return null;
  if (process.env.APPIMAGE) return 'appimage';
  if (process.platform === 'darwin') return 'mac';
  const marker = join(process.resourcesPath, 'package-type');
  return existsSync(marker) && readFileSync(marker, 'utf8').trim() === 'deb' ? 'deb' : null;
}

/** Updates over the air: checks GitHub releases, downloads in the background and installs on restart. */
export function createUpdater() {
  const kind = installKind();
  const state = { supported: !!kind, kind, status: kind ? 'idle' : 'unsupported', version: null, percent: 0, error: null };
  let timer = null;
  let busy = null;

  if (kind) {
    autoUpdater.autoDownload = false;
    // A .deb installs with an administrator prompt, which must not appear while the app quits.
    autoUpdater.autoInstallOnAppQuit = kind !== 'deb';
    autoUpdater.logger = null;
    // For trying an update against a local feed: a folder with latest-linux.yml or latest-mac.yml and the files.
    if (process.env.TREEYARD_UPDATE_FEED) autoUpdater.setFeedURL({ provider: 'generic', url: process.env.TREEYARD_UPDATE_FEED });
    autoUpdater.on('update-available', (i) => Object.assign(state, { status: 'downloading', version: i.version, percent: 0, error: null }));
    autoUpdater.on('update-not-available', () => Object.assign(state, { status: 'current', version: null, error: null }));
    autoUpdater.on('download-progress', (p) => (state.percent = Math.round(p.percent)));
    autoUpdater.on('update-downloaded', (i) => Object.assign(state, { status: 'ready', version: i.version, percent: 100 }));
    autoUpdater.on('error', (e) => Object.assign(state, { status: 'error', error: String(e?.message ?? e).split('\n')[0] }));
  }

  const check = (force = false) => {
    if (!kind || state.status === 'ready') return Promise.resolve();
    if (busy) return busy;
    busy = (async () => {
      const s = await readSettings().catch(() => ({ updateCheck: true, channel: 'stable' }));
      if (!s.updateCheck && !force) return;
      // Beta also takes stable releases; each release names its own channel file (latest-*.yml or beta-*.yml).
      autoUpdater.allowPrerelease = s.channel === 'beta';
      autoUpdater.allowDowngrade = false;
      state.status = 'checking';
      const r = await autoUpdater.checkForUpdates();
      if (r?.isUpdateAvailable) await autoUpdater.downloadUpdate();
    })()
      .catch((e) => Object.assign(state, { status: 'error', error: String(e?.message ?? e).split('\n')[0] }))
      .finally(() => (busy = null));
    return busy;
  };

  return {
    state: () => ({ ...state }),
    check,
    install() {
      if (state.status !== 'ready') throw Object.assign(new Error('No update is downloaded yet'), { status: 409 });
      // Quit the app's own way first, so windows and the server close before the installer runs.
      setImmediate(() => autoUpdater.quitAndInstall(false, true));
    },
    start() {
      if (!kind) return;
      setTimeout(() => void check(), 10_000);
      timer = setInterval(() => void check(), EVERY);
      timer.unref?.();
    },
  };
}
