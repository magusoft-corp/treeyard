import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, writeFile, unlink, stat, link } from 'node:fs/promises';
import { basename, dirname, relative, isAbsolute } from 'node:path';
import { treeyardHome } from './paths.js';

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw new Error(`Can't read ${file}: ${(e as Error).message}`);
  }
}

/** Creates a folder; the Treeyard home it lives in is created private (0700). */
export async function ensureDir(dir: string): Promise<void> {
  const home = treeyardHome();
  const rel = relative(home, dir);
  if (!rel.startsWith('..') && !isAbsolute(rel)) await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(dir, { recursive: true });
}

const rand = () => randomBytes(6).toString('hex');

export async function writeJsonAtomic(file: string, data: unknown, opts: { mode?: number } = {}): Promise<void> {
  await writeTextAtomic(file, JSON.stringify(data, null, 2) + '\n', opts);
}

/** Writes a file through a temporary sibling and a rename, so readers never see half of it. */
export async function writeTextAtomic(file: string, text: string, opts: { mode?: number } = {}): Promise<void> {
  await ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.${rand()}.tmp`;
  try {
    await writeFile(tmp, text, { mode: opts.mode ?? 0o666, flag: 'wx' });
    // writeFile's mode is masked by the umask; an explicit mode is kept as given.
    if (opts.mode !== undefined) await chmod(tmp, opts.mode);
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

/** Read-modify-write of a JSON file under its own lock file. */
export async function updateJson<T>(file: string, fallback: T, fn: (v: T) => T | Promise<T>, opts: { mode?: number } = {}): Promise<T> {
  return withLock(`${file}.lock`, async () => {
    const next = await fn(await readJson<T>(file, fallback));
    await writeJsonAtomic(file, next, opts);
    return next;
  });
}

export async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * When a process started, as a string that differs for a later process reusing its pid; null when it doesn't
 * exist or the OS can't say. Locale and time zone are fixed so every Treeyard process writes the same text.
 */
export function processStartSync(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'linux') {
    try {
      const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const t = s.slice(s.lastIndexOf(')') + 2).split(' ')[19];
      return t ? `t${t}` : null;
    } catch {
      return null;
    }
  }
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
  const t = r.status === 0 ? r.stdout.trim() : '';
  return t || null;
}

let selfStart: string | null | undefined;
export function ownStart(): string | null {
  if (selfStart === undefined) selfStart = processStartSync(process.pid);
  return selfStart;
}

/** Whether a recorded process still runs: the pid exists and, when its start time was recorded, it matches. */
export function pidAlive(pid: number, started?: string | null): boolean {
  if (!pid) return false;
  if (pid === process.pid) return !started || started === ownStart();
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  if (!started) return true;
  const now = processStartSync(pid);
  return now === null ? true : now === started;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function guardName(lockFile: string, seen: string, n: number): string {
  let h = 0;
  for (const ch of seen) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return `${lockFile}.takeover-${(h >>> 0).toString(36)}-${seen.length}.${n}`;
}

/**
 * Removes a stale lock without ever removing a live one. A takeover of the stale content `seen` is guarded by
 * an exclusive file named after that content; under it the lock is read again and deleted only while it still
 * holds `seen`. Lock contents are unique, so a later lock never matches, and nothing is ever restored.
 */
async function takeOverStale(lockFile: string, seen: string): Promise<void> {
  const me = `${process.pid}\n${ownStart() ?? ''}`;
  for (let n = 0; n < 8; n++) {
    const guard = guardName(lockFile, seen, n);
    let fh;
    try {
      fh = await open(guard, 'wx');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return;
      const g = (await readFile(guard, 'utf8').catch(() => '')).split('\n');
      const age = await stat(guard).then((s) => Date.now() - s.mtimeMs).catch(() => 0);
      if ((g[0] && pidAlive(Number(g[0]), g[1] || null) && age < 10_000) || (!g[0] && age < 10_000)) return;
      continue;
    }
    try {
      await fh.writeFile(me);
      await fh.close();
      if ((await readFile(lockFile, 'utf8').catch(() => '')).trim() === seen) await unlink(lockFile).catch(() => {});
    } finally {
      for (let k = 0; k <= n; k++) await unlink(guardName(lockFile, seen, k)).catch(() => {});
    }
    return;
  }
}

function owner(seen: string): { pid: number; started: string | null } {
  const [head, started] = seen.split('\n');
  return { pid: Number(head.split(':')[0]), started: started?.trim() || null };
}

/**
 * Exclusive lock through a lock file holding "<pid>:<token>" and the owner's start time on a second line. The
 * file appears complete in one step (written aside, then hard-linked into place, which fails when it exists),
 * so nobody reads a half-written owner; locks of dead processes are taken over.
 */
export async function withLock<T>(lockFile: string, fn: () => Promise<T>, timeoutMs = 15_000): Promise<T> {
  await ensureDir(dirname(lockFile));
  const t0 = Date.now();
  const start = ownStart();
  const mine = `${process.pid}:${rand()}${start ? `\n${start}` : ''}`;
  const draft = `${lockFile}.${process.pid}.${rand()}.new`;
  await writeFile(draft, mine);
  let verified = '';
  try {
    for (;;) {
      try {
        await link(draft, lockFile);
        if ((await readFile(lockFile, 'utf8').catch(() => '')).trim() === mine) break;
        continue;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const seen = (await readFile(lockFile, 'utf8').catch(() => '')).trim();
        const { pid, started } = owner(seen);
        const age = await stat(lockFile).then((s) => Date.now() - s.mtimeMs).catch(() => 0);
        const dead = pid ? !pidAlive(pid, verified === seen ? null : started) : (seen !== '' && age > 5000) || (seen === '' && age > 30_000);
        if (dead) {
          await takeOverStale(lockFile, seen);
          continue;
        }
        if (pid) verified = seen;
        if (Date.now() - t0 > timeoutMs) throw new Error(`${basename(lockFile)} is locked by process ${pid || 'unknown'} (${lockFile})`);
        await sleep(25 + Math.random() * 50);
      }
    }
  } finally {
    await unlink(draft).catch(() => {});
  }
  try {
    return await fn();
  } finally {
    // Release only our own lock.
    if ((await readFile(lockFile, 'utf8').catch(() => '')).trim() === mine) await unlink(lockFile).catch(() => {});
  }
}
