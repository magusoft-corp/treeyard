import { spawn, type ChildProcess } from 'node:child_process';

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  input?: string;
  timeoutMs?: number;
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
  signal?: AbortSignal;
  inherit?: boolean;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export class CommandError extends Error {
  constructor(
    readonly command: string[],
    readonly result: RunResult,
  ) {
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(-6).join('\n');
    super(`${command.join(' ')} exited with ${result.code}${detail ? `: ${detail}` : ''}`);
  }
}

export function quote(args: string[]): string {
  return args.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}

export function start(command: string[], opts: RunOptions = {}): ChildProcess {
  const [cmd, ...args] = command;
  if (!cmd) throw new Error('Empty command');
  return spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    stdio: opts.inherit ? 'inherit' : ['pipe', 'pipe', 'pipe'],
    signal: opts.signal,
  });
}

export function run(command: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = start(command, opts);
    } catch (e) {
      reject(e);
      return;
    }
    let stdout = '';
    let stderr = '';
    const buffers = { stdout: '', stderr: '' };
    const feed = (stream: 'stdout' | 'stderr', chunk: string) => {
      if (!opts.onLine) return;
      buffers[stream] += chunk;
      const lines = buffers[stream].split('\n');
      buffers[stream] = lines.pop() ?? '';
      for (const l of lines) opts.onLine(l, stream);
    };
    child.stdout?.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
      feed('stdout', d);
    });
    child.stderr?.setEncoding('utf8').on('data', (d: string) => {
      stderr += d;
      feed('stderr', d);
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, opts.timeoutMs)
      : undefined;
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (e.name === 'AbortError') resolve({ code: 130, stdout, stderr: stderr + '\nCancelled' });
      else reject(e.code === 'ENOENT' ? new Error(`${command[0]} not found on PATH`) : e);
    });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      for (const s of ['stdout', 'stderr'] as const) if (buffers[s] && opts.onLine) opts.onLine(buffers[s], s);
      if (timedOut) {
        const msg = `Timed out after ${opts.timeoutMs! / 1000} s`;
        opts.onLine?.(msg, 'stderr');
        resolve({ code: 124, stdout, stderr: stderr ? `${stderr.replace(/\n?$/, '\n')}${msg}` : msg, timedOut });
      } else resolve({ code: code ?? (sig ? 130 : 1), stdout, stderr });
    });
  });
}

export async function runOk(command: string[], opts: RunOptions = {}): Promise<string> {
  const r = await run(command, opts);
  if (r.code !== 0) throw new CommandError(command, r);
  return r.stdout;
}

export async function which(name: string): Promise<string | null> {
  const { access, constants } = await import('node:fs/promises');
  const { join, delimiter } = await import('node:path');
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    try {
      await access(p, constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}
