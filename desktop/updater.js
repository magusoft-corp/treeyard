import { app, autoUpdater as nativeUpdater } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import updater from 'electron-updater';
import { readSettings } from '../dist/core/machine.js';

const { autoUpdater } = updater;
const EVERY = 4 * 3600_000;

// macOS installs an update only when it carries the running app's Developer ID; an ad hoc signed build has none.
const developerSigned = () =>
  new Promise((resolve) =>
    execFile('codesign', ['-dv', join(process.execPath, '..', '..', '..')], { timeout: 10_000 }, (_e, _out, err) => {
      const team = /^TeamIdentifier=(.+)$/m.exec(String(err ?? ''))?.[1]?.trim();
      resolve(!!team && team !== 'not set');
    }),
  );

// How this copy was installed decides whether it can replace itself: the AppImage file, the .deb package or the signed macOS app.
async function installKind() {
  if (!app.isPackaged) return null;
  if (process.env.APPIMAGE) return 'appimage';
  if (process.platform === 'darwin') return (await developerSigned()) ? 'mac' : null;
  const marker = join(process.resourcesPath, 'package-type');
  return existsSync(marker) && readFileSync(marker, 'utf8').trim() === 'deb' ? 'deb' : null;
}

const message = (e) => String(e?.message ?? e).split('\n')[0];

/**
 * Updates over the air: checks GitHub releases, downloads in the background and installs on restart.
 * `beforeQuit` runs before the updater quits the app, so window close handlers let the windows close.
 * `moved` gets the new path when an AppImage update was written under a new file name.
 */
export function createUpdater({ beforeQuit, moved }) {
  const state = { supported: false, kind: null, status: 'unsupported', version: null, percent: 0, error: null };
  let timer = null;
  let busy = null;

  const ready = installKind().then((kind) => {
    if (!kind) return false;
    Object.assign(state, { supported: true, kind, status: 'idle' });
    autoUpdater.autoDownload = false;
    // A .deb installs with an administrator prompt, which must not appear while the app quits.
    autoUpdater.autoInstallOnAppQuit = kind !== 'deb';
    autoUpdater.logger = null;
    // For trying an update against a local feed: a folder with latest-linux.yml or latest-mac.yml and the files.
    if (process.env.TREEYARD_UPDATE_FEED) autoUpdater.setFeedURL({ provider: 'generic', url: process.env.TREEYARD_UPDATE_FEED });
    autoUpdater.on('update-available', (i) => Object.assign(state, { status: 'downloading', version: i.version, percent: 0, error: null }));
    autoUpdater.on('update-not-available', () => Object.assign(state, { status: 'current', version: null, error: null }));
    autoUpdater.on('download-progress', (p) => (state.percent = Math.round(p.percent)));
    autoUpdater.on('update-downloaded', (i) => Object.assign(state, { status: 'ready', version: i.version, percent: 100, error: null }));
    autoUpdater.on('appimage-filename-updated', (path) => moved?.(path));
    // Both electron-updater on Linux and Squirrel on macOS announce the quit here, before they close the windows.
    nativeUpdater.on('before-quit-for-update', () => beforeQuit?.());
    return true;
  });

  const check = (force = false) => {
    if (state.status === 'ready') return Promise.resolve();
    if (busy) return busy;
    if (force && state.supported) Object.assign(state, { status: 'checking', error: null });
    busy = (async () => {
      if (!(await ready)) return;
      const s = await readSettings().catch(() => ({ updateCheck: true, channel: 'stable' }));
      if (!s.updateCheck && !force) return;
      // Beta also takes stable releases.
      autoUpdater.allowPrerelease = s.channel === 'beta';
      autoUpdater.allowDowngrade = false;
      Object.assign(state, { status: 'checking', error: null });
      const r = await autoUpdater.checkForUpdates();
      if (r?.isUpdateAvailable) await autoUpdater.downloadUpdate();
      else if (state.status === 'checking') state.status = 'current';
    })()
      .catch((e) => {
        // A release whose installers are still uploading has no update file yet; the next check finds it.
        if (e?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') Object.assign(state, { status: 'current', error: null });
        else Object.assign(state, { status: 'error', error: message(e) });
      })
      .finally(() => (busy = null));
    return busy;
  };

  return {
    state: () => ({ ...state }),
    check,
    install() {
      if (state.status !== 'ready') throw Object.assign(new Error('No update is downloaded yet'), { status: 409 });
      beforeQuit?.();
      setImmediate(() => autoUpdater.quitAndInstall(false, true));
    },
    start() {
      setTimeout(() => void check(), 10_000);
      timer = setInterval(() => void check(), EVERY);
      timer.unref?.();
    },
  };
}
