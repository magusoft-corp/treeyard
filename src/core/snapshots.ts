import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { run, runOk } from './exec.js';
import { LABEL, parseJsonLines } from './compose.js';
import { platformId } from './images.js';

/** Small image used only to copy volume contents; pinned so the copy behaves the same everywhere. */
export const HELPER_IMAGE = 'alpine:3.20';

export const SNAP_LABEL = {
  kind: 'dev.treeyard.kind',
  name: 'dev.treeyard.snapshot',
  key: 'dev.treeyard.snapshot-key',
  volume: 'dev.treeyard.volume',
  created: 'dev.treeyard.created',
} as const;

async function hashPath(h: ReturnType<typeof createHash>, root: string, rel: string): Promise<void> {
  const abs = resolve(root, rel);
  const st = await stat(abs).catch(() => null);
  if (!st) {
    h.update(`\0missing:${rel}`);
    return;
  }
  if (st.isDirectory()) {
    for (const e of (await readdir(abs)).sort()) await hashPath(h, root, join(rel, e));
    return;
  }
  h.update(`\0${rel}\0`).update(await readFile(abs));
}

/** Key of a seeded snapshot: the service image, the input files and folders, the command that seeds, and the platform. */
export async function snapshotKey(root: string, parts: { image: string; inputs: string[]; seed: unknown }): Promise<string> {
  const h = createHash('sha256');
  const inspect = () => run(['docker', 'image', 'inspect', '--format', '{{.Id}}', parts.image]).catch(() => null);
  let r = await inspect();
  // The key must not depend on whether the image happens to be pulled yet.
  if (!r || r.code !== 0) {
    await runOk(['docker', 'pull', '--quiet', parts.image]);
    r = await inspect();
  }
  const id = r?.stdout.trim() || parts.image;
  h.update(`image\0${id}`);
  for (const i of [...parts.inputs].sort()) await hashPath(h, root, i);
  h.update(`\0seed\0${JSON.stringify(parts.seed)}\0${platformId()}`);
  return h.digest('hex').slice(0, 16);
}

export function sharedSnapshotVolume(project: string, name: string, key: string): string {
  return `treeyard-snap-${project}-${name}-${key}`.toLowerCase();
}

export function workspaceSnapshotVolume(stack: string, snap: string, volume: string): string {
  return `treeyard-wsnap-${stack}-${snap}-${volume}`.toLowerCase().replace(/[^a-z0-9_.-]/g, '-');
}

export async function volumeExists(name: string): Promise<boolean> {
  return (await run(['docker', 'volume', 'inspect', name]).catch(() => ({ code: 1 }))).code === 0;
}

export async function createVolume(name: string, labels: Record<string, string>): Promise<void> {
  await runOk(['docker', 'volume', 'create', ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]), name]);
}

async function ensureHelper(): Promise<void> {
  if ((await run(['docker', 'image', 'inspect', HELPER_IMAGE])).code !== 0) await runOk(['docker', 'pull', '--quiet', HELPER_IMAGE]);
}

/** Replaces the contents of one volume with another's, file owners and modes included. */
export async function copyVolume(from: string, to: string): Promise<void> {
  await ensureHelper();
  await runOk(['docker', 'run', '--rm', '--network', 'none', '-v', `${from}:/from:ro`, '-v', `${to}:/to`, HELPER_IMAGE, 'sh', '-c', 'find /to -mindepth 1 -delete && cp -a /from/. /to/']);
}

export async function volumeSize(name: string): Promise<number> {
  await ensureHelper();
  const r = await run(['docker', 'run', '--rm', '--network', 'none', '-v', `${name}:/v:ro`, HELPER_IMAGE, 'du', '-sk', '/v']).catch(() => null);
  return r && r.code === 0 ? Number(r.stdout.trim().split(/\s+/)[0]) * 1024 : 0;
}

export interface SnapshotVolume {
  volume: string;
  kind: 'shared' | 'workspace';
  project: string;
  name: string;
  key?: string;
  workspace?: string;
  sourceVolume?: string;
  created: string;
}

export async function snapshotVolumes(filter: Record<string, string> = {}): Promise<SnapshotVolume[]> {
  const f = { [LABEL.owned]: 'true', ...filter };
  const r = await run(['docker', 'volume', 'ls', ...Object.entries(f).flatMap(([k, v]) => ['--filter', `label=${k}=${v}`]), '--format', '{{json .}}']).catch(() => null);
  if (!r || r.code !== 0) return [];
  const out: SnapshotVolume[] = [];
  for (const v of parseJsonLines(r.stdout)) {
    const labels = Object.fromEntries(
      String(v.Labels ?? '')
        .split(',')
        .filter(Boolean)
        .map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]),
    );
    const kind = labels[SNAP_LABEL.kind];
    if (kind !== 'snapshot' && kind !== 'workspace-snapshot') continue;
    out.push({
      volume: String(v.Name),
      kind: kind === 'snapshot' ? 'shared' : 'workspace',
      project: labels[LABEL.project] ?? '',
      name: labels[SNAP_LABEL.name] ?? '',
      key: labels[SNAP_LABEL.key],
      workspace: labels[LABEL.key],
      sourceVolume: labels[SNAP_LABEL.volume],
      created: labels[SNAP_LABEL.created] ?? '',
    });
  }
  return out;
}

export async function removeVolume(name: string): Promise<void> {
  const r = await run(['docker', 'volume', 'rm', name]);
  if (r.code !== 0 && !/no such volume/i.test(r.stderr)) throw new Error(r.stderr.trim());
}
