import { createServer } from 'node:net';
import { platform } from 'node:os';
import { run } from './exec.js';

export const PORT_BASE = 20000;
export const BLOCK_SIZE = 100;
export const EPHEMERAL_START = 32768;
export const MAX_SLOT = Math.floor((EPHEMERAL_START - PORT_BASE) / BLOCK_SIZE) - 1;

export interface Block {
  slot: number;
  lo: number;
  hi: number;
}

export function block(slot: number): Block {
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_SLOT) throw new Error(`Port slot ${slot} is outside 1–${MAX_SLOT}`);
  const lo = PORT_BASE + slot * BLOCK_SIZE;
  return { slot, lo, hi: lo + BLOCK_SIZE - 1 };
}

export function slotOfPort(port: number): number | null {
  if (port < PORT_BASE + BLOCK_SIZE || port >= EPHEMERAL_START) return null;
  return Math.floor((port - PORT_BASE) / BLOCK_SIZE);
}

export function firstFreeSlot(used: Iterable<number>): number {
  const u = new Set(used);
  for (let s = 1; s <= MAX_SLOT; s++) if (!u.has(s)) return s;
  throw new Error(`All ${MAX_SLOT} port blocks are in use; remove a workspace first`);
}

/** Ports for a workspace: each declared env var gets its offset in the block, unless an override moved it. */
export function assignPorts(slot: number, offsets: Record<string, number>, overrides: Record<string, number> = {}): Record<string, number> {
  const b = block(slot);
  const out: Record<string, number> = {};
  for (const [env, off] of Object.entries(offsets)) {
    const o = overrides[env];
    out[env] = o !== undefined && o >= b.lo && o <= b.hi ? o : b.lo + off;
  }
  return out;
}

export function nextFreeInBlock(slot: number, taken: Iterable<number>, reservedOffsets: Iterable<number> = []): number | null {
  const b = block(slot);
  const t = new Set(taken);
  const reserved = new Set([...reservedOffsets].map((o) => b.lo + o));
  for (let p = b.lo + 1; p <= b.hi; p++) if (!t.has(p) && !reserved.has(p)) return p;
  return null;
}

export function canBind(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(true)));
  });
}

export interface PortHolder {
  pid?: number;
  process?: string;
  raw: string;
}

/** Shows which process holds a port. Treeyard never stops it. */
export async function portHolder(port: number): Promise<PortHolder | null> {
  if (platform() === 'darwin') {
    const r = await run(['lsof', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']).catch(() => null);
    if (!r || !r.stdout.trim()) return null;
    const pid = Number(/^p(\d+)/m.exec(r.stdout)?.[1]);
    return { pid: pid || undefined, process: /^c(.+)$/m.exec(r.stdout)?.[1], raw: r.stdout.trim() };
  }
  const r = await run(['ss', '-ltnpH', `sport = :${port}`]).catch(() => null);
  if (!r || !r.stdout.trim()) return null;
  const m = /users:\(\("([^"]+)",pid=(\d+)/.exec(r.stdout);
  return { pid: m ? Number(m[2]) : undefined, process: m?.[1], raw: r.stdout.trim() };
}
