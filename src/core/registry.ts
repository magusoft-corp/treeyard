import { paths } from './paths.js';
import { readJson, withLock, writeJsonAtomic } from './fsutil.js';
import { firstFreeSlot } from './ports.js';

export const REGISTRY_FORMAT = 1;

export type Runtime = 'docker' | 'host' | 'off';

export interface RepoRecord {
  name: string;
  path: string;
  branch: string | null;
  base: string;
  detached: boolean;
  /** The ref a detached worktree checks out. */
  ref?: string;
  startCommit?: string;
}

export interface TestRecord {
  pattern: string;
  ok: boolean;
  summary: string;
  at: string;
}

export interface WorkspaceRecord {
  project: string;
  projectRoot: string;
  key: string;
  title: string;
  /** The key was derived (from the title or the base), so branch names leave the title out. */
  autoKey?: boolean;
  path: string;
  /** Port slot, or null for "internal only" workspaces without host ports. */
  slot: number | null;
  createdAt: string;
  lastActivity: string;
  status: 'creating' | 'ready' | 'failed' | 'removing';
  root: RepoRecord;
  repos: RepoRecord[];
  /** Per-service runtime choices; services not listed run in Docker when their repo is in the workspace. */
  runtimes: Record<string, Runtime>;
  optional: string[];
  cache: boolean;
  /** Ports moved away from their default offset after a failed bind. */
  portOverrides: Record<string, number>;
  /** Files Treeyard wrote into the root worktree. */
  generated: string[];
  images: Record<string, string>;
  lastTest?: TestRecord;
  /** Snapshot keys this stack uses, and whether its data came from a cached snapshot. */
  snapshots?: Record<string, { key: string; restored: boolean }>;
  /** Host processes Treeyard started for services set to run on the host. */
  hosts?: Record<string, { pid: number; started: string; log: string; argv: string[] }>;
}

export interface Registry {
  format: number;
  workspaces: WorkspaceRecord[];
}

export async function readRegistry(): Promise<Registry> {
  const r = await readJson<Registry>(paths.registry(), { format: REGISTRY_FORMAT, workspaces: [] });
  if (r.format > REGISTRY_FORMAT) throw new Error(`The registry was written by a newer Treeyard (format ${r.format}); upgrade this project's treeyard`);
  return r;
}

/** Read-modify-write under the machine-wide file lock, so two processes never take the same ports. */
export async function updateRegistry<T>(fn: (r: Registry) => T | Promise<T>): Promise<T> {
  return withLock(paths.lock(), async () => {
    const r = await readRegistry();
    const out = await fn(r);
    await writeJsonAtomic(paths.registry(), r);
    return out;
  });
}

export function findWorkspace(r: Registry, projectRoot: string, key: string): WorkspaceRecord | undefined {
  return r.workspaces.find((w) => w.projectRoot === projectRoot && w.key === key);
}

export function usedSlots(r: Registry): number[] {
  return r.workspaces.map((w) => w.slot).filter((s): s is number => s !== null);
}

export async function reserveWorkspace(rec: Omit<WorkspaceRecord, 'slot'>, wantPorts: boolean, extraUsedSlots: number[] = []): Promise<WorkspaceRecord> {
  return updateRegistry((r) => {
    if (findWorkspace(r, rec.projectRoot, rec.key)) throw new Error(`${rec.key} already has a workspace`);
    const slot = wantPorts ? firstFreeSlot([...usedSlots(r), ...extraUsedSlots]) : null;
    const w = { ...rec, slot } as WorkspaceRecord;
    r.workspaces.push(w);
    return w;
  });
}

export async function patchWorkspace(projectRoot: string, key: string, fn: (w: WorkspaceRecord) => void): Promise<WorkspaceRecord> {
  return updateRegistry((r) => {
    const w = findWorkspace(r, projectRoot, key);
    if (!w) throw new Error(`No workspace ${key}`);
    fn(w);
    return w;
  });
}

export async function dropWorkspace(projectRoot: string, key: string): Promise<void> {
  await updateRegistry((r) => {
    r.workspaces = r.workspaces.filter((w) => !(w.projectRoot === projectRoot && w.key === key));
  });
}
