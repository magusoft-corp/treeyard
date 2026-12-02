import { link, mkdir, readFile, rename, writeFile, open, unlink, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw new Error(`Can't read ${file}: ${(e as Error).message}`);
  }
}

export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n');
  await rename(tmp, file);
}

export async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Removes a stale lock without ever removing a live one: the lock is moved aside atomically, and if what was
 * moved is not the stale content we saw (another process took over in between), it is put back.
 */
async function takeOverStale(lockFile: string, seen: string): Promise<void> {
  const aside = `${lockFile}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  try {
    await rename(lockFile, aside);
  } catch {
    return;
  }
  const moved = (await readFile(aside, 'utf8').catch(() => '')).trim();
  if (moved !== seen) await link(aside, lockFile).catch(() => {});
  await unlink(aside).catch(() => {});
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exclusive lock through an O_EXCL lock file holding the owner's pid; stale locks of dead processes are taken over. */
export async function withLock<T>(lockFile: string, fn: () => Promise<T>, timeoutMs = 15_000): Promise<T> {
  await mkdir(dirname(lockFile), { recursive: true });
  const t0 = Date.now();
  for (;;) {
    try {
      const h = await open(lockFile, 'wx');
      await h.writeFile(String(process.pid));
      await h.close();
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const seen = (await readFile(lockFile, 'utf8').catch(() => '')).trim();
      const pid = Number(seen);
      const age = await stat(lockFile).then((s) => Date.now() - s.mtimeMs).catch(() => 0);
      if ((pid && !alive(pid)) || (!pid && age > 5000)) {
        await takeOverStale(lockFile, seen);
        continue;
      }
      if (Date.now() - t0 > timeoutMs) throw new Error(`Registry is locked by process ${pid || 'unknown'} (${lockFile})`);
      await sleep(25 + Math.random() * 50);
    }
  }
  try {
    return await fn();
  } finally {
    await unlink(lockFile).catch(() => {});
  }
}
