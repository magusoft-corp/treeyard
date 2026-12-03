import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { TreeyardConfig } from './config.js';
import { paths } from './paths.js';
import { readJson, updateJson, writeJsonAtomic } from './fsutil.js';

export type Reader = (path: string) => Promise<string>;

export const fsReader =
  (root: string): Reader =>
  (p) =>
    readFile(resolve(root, p), 'utf8').catch(() => '');

/** Files from the repo that decide what Treeyard runs: the config (with its hooks), compose files and templates. */
export async function trustedFiles(read: Reader, configRel: string, c: TreeyardConfig): Promise<Record<string, string>> {
  const list = [configRel, ...(c.compose?.files ?? []), ...(c.files ?? []).map((f) => f.template).filter((t): t is string => !!t)];
  const out: Record<string, string> = {};
  for (const f of [...new Set(list)]) out[f] = await read(f);
  return out;
}

export function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Whether this exact config file text was part of a trusted version, so loading (executing) it is allowed. */
export async function configTrusted(projectRoot: string, text: string): Promise<boolean> {
  const s = await readJson<TrustStore>(paths.trust(), {});
  return s[projectRoot]?.configs?.includes(textHash(text)) ?? false;
}

export function trustHash(files: Record<string, string>): string {
  const h = createHash('sha256');
  for (const k of Object.keys(files).sort()) h.update(k).update('\0').update(files[k]).update('\0');
  return h.digest('hex');
}

interface TrustStore {
  [projectRoot: string]: { hashes: string[]; configs?: string[]; last?: string };
}

export async function isTrusted(projectRoot: string, hash: string): Promise<boolean> {
  const s = await readJson<TrustStore>(paths.trust(), {});
  return s[projectRoot]?.hashes.includes(hash) ?? false;
}

export async function trust(projectRoot: string, files: Record<string, string>, configRel: string): Promise<void> {
  const hash = trustHash(files);
  await writeJsonAtomic(join(paths.trustSnapshots(), `${hash}.json`), files);
  await updateJson<TrustStore>(paths.trust(), {}, (s) => {
    const e = (s[projectRoot] ??= { hashes: [] });
    if (!e.hashes.includes(hash)) e.hashes.push(hash);
    e.hashes = e.hashes.slice(-50);
    const ch = textHash(files[configRel] ?? '');
    e.configs = [...(e.configs ?? []).filter((x) => x !== ch), ch].slice(-50);
    e.last = hash;
    return s;
  });
}

export interface TrustReview {
  trusted: boolean;
  hash: string;
  firstTime: boolean;
  changes: Array<{ file: string; diff: DiffLine[] }>;
}

export type DiffLine = { t: '+' | '-' | ' '; s: string };

export async function review(projectRoot: string, files: Record<string, string>): Promise<TrustReview> {
  const hash = trustHash(files);
  const s = await readJson<TrustStore>(paths.trust(), {});
  const e = s[projectRoot];
  const trusted = e?.hashes.includes(hash) ?? false;
  const prev = e?.last ? await readJson<Record<string, string>>(join(paths.trustSnapshots(), `${e.last}.json`), {}) : {};
  const changes = Object.keys(files)
    .filter((f) => files[f] !== (prev[f] ?? ''))
    .map((f) => ({ file: f, diff: diffLines(prev[f] ?? '', files[f]) }));
  return { trusted, hash, firstTime: !e, changes };
}

/** Line diff (LCS) reduced to changed lines with one line of context. */
export function diffLines(a: string, b: string): DiffLine[] {
  const A = a ? a.split('\n') : [];
  const B = b ? b.split('\n') : [];
  const n = A.length;
  const m = B.length;
  if (n * m > 4_000_000) return [...A.map((s) => ({ t: '-' as const, s })), ...B.map((s) => ({ t: '+' as const, s }))];
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const full: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      full.push({ t: ' ', s: A[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) full.push({ t: '-', s: A[i++] });
    else full.push({ t: '+', s: B[j++] });
  }
  while (i < n) full.push({ t: '-', s: A[i++] });
  while (j < m) full.push({ t: '+', s: B[j++] });
  const keep = new Set<number>();
  full.forEach((l, k) => {
    if (l.t !== ' ') for (const d of [-1, 0, 1]) keep.add(k + d);
  });
  return full.filter((_, k) => keep.has(k));
}
