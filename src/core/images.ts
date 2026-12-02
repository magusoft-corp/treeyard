import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { arch } from 'node:os';
import { dirname, resolve } from 'node:path';
import type { ImageConfig } from './config.js';
import { run, runOk } from './exec.js';
import { LABEL, parseJsonLines } from './compose.js';
import type { Logger } from './journal.js';

export function platformId(): string {
  return `linux/${arch() === 'x64' ? 'amd64' : arch()}`;
}

export function baseImages(dockerfile: string): string[] {
  const stages = new Set<string>();
  const out: string[] = [];
  for (const line of dockerfile.split('\n')) {
    const m = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (!m) continue;
    if (!stages.has(m[1].toLowerCase()) && m[1] !== 'scratch') out.push(m[1]);
    if (m[2]) stages.add(m[2].toLowerCase());
  }
  return out;
}

async function baseDigest(image: string, log: Logger): Promise<string> {
  if (image.includes('@sha256:')) return image;
  const inspect = () => run(['docker', 'image', 'inspect', '--format', '{{json .RepoDigests}}', image]);
  let r = await inspect();
  if (r.code !== 0) {
    log(`pulling ${image}`);
    await runOk(['docker', 'pull', '--quiet', image]);
    r = await inspect();
  }
  const digests = r.code === 0 ? (JSON.parse(r.stdout) as string[]) : [];
  return digests[0] ?? image;
}

/** Hash of the Dockerfile, its input files, base image digests and platform. */
export async function imageHash(root: string, img: ImageConfig, log: Logger): Promise<string> {
  const h = createHash('sha256');
  const df = await readFile(resolve(root, img.dockerfile), 'utf8');
  h.update('dockerfile\0').update(df);
  for (const f of img.inputs ?? []) h.update(`\0${f}\0`).update(await readFile(resolve(root, f)).catch(() => Buffer.from('missing')));
  for (const b of baseImages(df)) h.update(`\0from\0${await baseDigest(b, log)}`);
  h.update(`\0${platformId()}`);
  return h.digest('hex').slice(0, 16);
}

export function imageTag(project: string, name: string, hash: string, privateKey?: string): string {
  const repo = `treeyard/${project}-${name}`.toLowerCase();
  return `${repo}:${privateKey ? `${privateKey.toLowerCase()}-` : ''}${hash}`;
}

export async function imageExists(tag: string): Promise<boolean> {
  return (await run(['docker', 'image', 'inspect', tag])).code === 0;
}

export async function buildImage(root: string, img: ImageConfig, tag: string, meta: { project: string; key: string; hash: string; noCache: boolean }, log: Logger): Promise<void> {
  const context = resolve(root, img.context ?? dirname(img.dockerfile));
  const args = ['docker', 'build', '--quiet', '-t', tag, '-f', resolve(root, img.dockerfile), '--label', `${LABEL.owned}=true`, '--label', `${LABEL.project}=${meta.project}`, '--label', `dev.treeyard.hash=${meta.hash}`];
  if (meta.noCache) args.push('--no-cache', '--label', `${LABEL.key}=${meta.key}`);
  args.push(context);
  log(`building ${tag}`);
  await runOk(args, { onLine: (l) => l.trim() && log(l), timeoutMs: 30 * 60_000 });
}

export interface OwnedImage {
  id: string;
  tag: string;
  size: number;
  created: string;
  createdAt: string;
  project: string;
  key?: string;
}

export async function ownedImages(): Promise<OwnedImage[]> {
  const r = await run(['docker', 'images', '--filter', `label=${LABEL.owned}=true`, '--format', '{{json .}}']).catch(() => null);
  if (!r || r.code !== 0) return [];
  const rows = parseJsonLines(r.stdout);
  const out: OwnedImage[] = [];
  for (const i of rows) {
    const tag = `${i.Repository}:${i.Tag}`;
    const ins = await run(['docker', 'image', 'inspect', '--format', '{{json .Config.Labels}}|{{.Size}}|{{.Created}}', String(i.ID)]);
    const [labelsJson, size, createdAt] = ins.stdout.trim().split('|');
    const labels = (JSON.parse(labelsJson || '{}') ?? {}) as Record<string, string>;
    out.push({ id: String(i.ID), tag, size: Number(size) || 0, created: String(i.CreatedSince ?? ''), createdAt: createdAt ?? '', project: labels[LABEL.project] ?? '', key: labels[LABEL.key] });
  }
  return out;
}
