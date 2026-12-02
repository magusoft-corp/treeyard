import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, open as openFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { run } from './exec.js';

export interface HostProc {
  pid: number;
  /** The process's start time as the OS reports it; a pid reused by another program won't match. */
  started: string;
  log: string;
  argv: string[];
}

/** Start time of a process, or null when it doesn't exist. */
export async function processStart(pid: number): Promise<string | null> {
  const r = await run(['ps', '-o', 'lstart=', '-p', String(pid)]).catch(() => null);
  const t = r && r.code === 0 ? r.stdout.trim() : '';
  return t || null;
}

/** Whether the recorded process is still the one Treeyard started. */
export async function isOurs(p: HostProc | undefined): Promise<boolean> {
  if (!p) return false;
  return (await processStart(p.pid)) === p.started;
}

/** Starts a command in its own process group, detached, with output appended to a log file. */
export async function startHost(argv: string[], cwd: string, env: Record<string, string>, log: string): Promise<HostProc> {
  await mkdir(dirname(log), { recursive: true });
  const fd = openSync(log, 'a');
  try {
    const child = spawn(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', fd, fd] });
    const pid = await new Promise<number>((resolve, reject) => {
      child.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT' ? new Error(`${argv[0]} not found on PATH`) : e));
      child.once('spawn', () => resolve(child.pid!));
    });
    child.unref();
    let started: string | null = null;
    for (let i = 0; i < 20 && !started; i++) {
      started = await processStart(pid);
      if (!started) await new Promise((r) => setTimeout(r, 50));
    }
    if (!started) throw new Error(`${argv[0]} exited right after starting; see ${log}`);
    return { pid, started, log, argv };
  } finally {
    closeSync(fd);
  }
}

/** Waits until a host process accepts connections on one of its ports; fails early when it exits. */
export async function waitForPort(p: HostProc, port: number, timeoutMs = 60_000): Promise<void> {
  const { connect } = await import('node:net');
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const up = await new Promise<boolean>((resolve) => {
      const s = connect({ port, host: '127.0.0.1' });
      s.once('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => resolve(false));
    });
    if (up) return;
    if (!(await isOurs(p))) {
      let tail = '';
      await tailFile(p.log, { tail: 5 }, (l) => (tail += `\n  ${l}`));
      throw new Error(`${p.argv[0]} exited before listening on ${port}:${tail}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${p.argv[0]} didn’t listen on ${port} within ${Math.round(timeoutMs / 1000)} s; see ${p.log}`);
}

/** Stops a process Treeyard started (and its group); never touches a pid that now belongs to another program. */
export async function stopHost(p: HostProc | undefined, timeoutMs = 10_000): Promise<boolean> {
  if (!p || !(await isOurs(p))) return false;
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-p.pid, sig);
    } catch {
      try {
        process.kill(p.pid, sig);
      } catch {}
    }
  };
  signal('SIGTERM');
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (!(await processStart(p.pid))) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  signal('SIGKILL');
  return true;
}

/** Prints the end of a log file and, when following, new lines as they arrive. */
export async function tailFile(file: string, opts: { follow?: boolean; tail?: number }, onLine: (l: string) => void, signal?: AbortSignal): Promise<void> {
  const size = await stat(file).then((s) => s.size).catch(() => 0);
  const h = await openFile(file, 'r').catch(() => null);
  if (!h) return;
  try {
    const start = Math.max(0, size - 256 * 1024);
    const buf = Buffer.alloc(size - start);
    await h.read(buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    if (lines[lines.length - 1] === '') lines.pop();
    for (const l of lines.slice(-(opts.tail ?? 200))) onLine(l);
    if (!opts.follow) return;
    let pos = size;
    let rest = '';
    while (!signal?.aborted) {
      await new Promise((r) => setTimeout(r, 400));
      const now = await stat(file).then((s) => s.size).catch(() => pos);
      if (now < pos) pos = 0;
      if (now === pos) continue;
      const chunk = Buffer.alloc(now - pos);
      await h.read(chunk, 0, chunk.length, pos);
      pos = now;
      const parts = (rest + chunk.toString('utf8')).split('\n');
      rest = parts.pop() ?? '';
      for (const l of parts) onLine(l);
    }
  } finally {
    await h.close();
  }
}
