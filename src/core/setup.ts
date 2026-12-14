import { readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { parse as parseYaml } from 'yaml';
import { CONFIG_FILES, ConfigError, evalConfig, findConfigFile, type RepoConfig, type ServiceConfig } from './config.js';
import { exists } from './fsutil.js';
import * as G from './git.js';

export interface DirListing {
  dir: string;
  parent: string | null;
  entries: Array<{ name: string; path: string; git: boolean; config: boolean }>;
  truncated: boolean;
}

/** Subfolders of `dir` for the folder picker. Reads names only; never loads a project's config. */
export async function listDirs(dir?: string): Promise<DirListing> {
  const d = await realpath(resolve(dir || homedir()));
  const all = await readdir(d, { withFileTypes: true });
  // Links to folders count as folders; opening one goes through realpath.
  const isDir = async (e: (typeof all)[number]) => e.isDirectory() || (e.isSymbolicLink() && !!(await stat(join(d, e.name)).catch(() => null))?.isDirectory());
  const flags = await Promise.all(all.map((e) => (e.name.startsWith('.') ? false : isDir(e))));
  const dirs = all.filter((_, i) => flags[i]).sort((a, b) => a.name.localeCompare(b.name));
  const entries = await Promise.all(
    dirs.slice(0, 500).map(async (e) => {
      const p = join(d, e.name);
      return { name: e.name, path: p, git: await exists(join(p, '.git')), config: !!(await findConfigFile(p)) };
    }),
  );
  return { dir: d, parent: dirname(d) === d ? null : dirname(d), entries, truncated: dirs.length > 500 };
}

export interface DetectedService {
  name: string;
  /** Container ports the compose file publishes. */
  published: number[];
  /** Repo whose build context or volume holds this service's code, if one does. */
  repo: string | null;
}

export interface Detection {
  root: string;
  /** The folder already has a treeyard config; adding it loads that file. */
  hasConfig: string | null;
  name: string;
  base: string;
  bases: string[];
  repos: Array<{ name: string; path: string; initialized: boolean }>;
  composeFiles: string[];
  services: DetectedService[];
  warnings: string[];
}

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml', 'docker-compose.treeyard.yml', 'docker-compose.treeyard.yaml'];

const projectName = (dir: string) =>
  basename(dir)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 31) || 'project';

const repoName = (path: string) => {
  const n = basename(path).replace(/[^\w.-]+/g, '-').replace(/^[^a-zA-Z0-9]+/, '') || 'repo';
  return n === 'root' || n in Object.prototype ? `${n}-repo` : n;
};

function publishedPorts(svc: unknown): number[] {
  const ports = (svc as { ports?: unknown[] })?.ports;
  if (!Array.isArray(ports)) return [];
  const out: number[] = [];
  for (const p of ports) {
    if (typeof p === 'number') out.push(p);
    else if (typeof p === 'string') {
      const target = Number(p.split('/')[0].split(':').pop());
      if (Number.isInteger(target)) out.push(target);
    } else if (p && typeof p === 'object' && Number.isInteger((p as { target?: number }).target)) out.push((p as { target: number }).target);
  }
  return out;
}

/** Paths a compose service reads its code from: its build context and bind mounts, relative to `root`. */
function servicePaths(svc: unknown, composeDir: string, root: string): string[] {
  const s = svc as { build?: string | { context?: string }; volumes?: unknown[] };
  const out: string[] = [];
  const ctx = typeof s?.build === 'string' ? s.build : s?.build?.context;
  if (ctx) out.push(ctx);
  for (const v of s?.volumes ?? []) {
    const src = typeof v === 'string' ? v.split(':')[0] : (v as { source?: string })?.source;
    if (src && (src.startsWith('.') || src.startsWith('/'))) out.push(src);
  }
  return out.map((p) => resolve(composeDir, p)).filter((p) => p === root || p.startsWith(root + sep)).map((p) => p.slice(root.length + 1));
}

/**
 * Reads what a new project looks like without running any of its code: git's base branch and
 * submodules, compose files and their services.
 */
export async function detectProject(dir: string): Promise<Detection> {
  const root = await realpath(resolve(dir));
  if (!(await G.isGitRepo(root))) throw new ConfigError(`${root} isn’t a git repository; Treeyard needs the main checkout of one`);
  const top = (await G.gitOk(root, ['rev-parse', '--show-toplevel'])).trim();
  if ((await realpath(top)) !== root) throw new ConfigError(`${root} is inside the git repository ${top}; choose its top folder`);
  const gitDir = (await G.gitOk(root, ['rev-parse', '--path-format=absolute', '--git-dir'])).trim();
  const common = (await G.gitOk(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
  if (gitDir !== common) throw new ConfigError(`${root} is a git worktree; choose the main checkout`);
  const warnings: string[] = [];

  const head = (await G.git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).stdout.trim().replace(/^origin\//, '');
  const current = (await G.currentBranch(root).catch(() => null)) ?? '';
  const remotes = (await G.git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin'])).stdout
    .split('\n')
    .map((x) => x.trim().replace(/^origin\//, ''))
    .filter((x) => x && x !== 'HEAD' && x !== 'origin');
  const base = head || (['main', 'master', 'develop'].find((b) => remotes.includes(b)) ?? current) || 'main';
  const bases = [...new Set([base, ...['main', 'master', 'develop', 'dev'].filter((b) => remotes.includes(b) || b === current)])];
  if (!head) warnings.push('origin has no default branch set; check the base branch');

  const repos: Detection['repos'] = [];
  if (await exists(join(root, '.gitmodules'))) {
    const out = (await G.git(root, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'])).stdout;
    const taken = new Set<string>();
    for (const line of out.split('\n').filter(Boolean)) {
      const path = line.split(/\s+/).slice(1).join(' ');
      if (!path || path.split('/').includes('..')) continue;
      let name = repoName(path);
      for (let n = 2; taken.has(name); n++) name = `${repoName(path)}-${n}`;
      taken.add(name);
      repos.push({ name, path, initialized: await exists(join(root, path, '.git')) });
    }
    for (const r of repos.filter((x) => !x.initialized)) warnings.push(`${r.path} isn’t checked out; run git submodule update --init ${r.path} before a workspace includes it`);
  }

  // Treeyard's own compose file when there is one, else the first standard one: services come only from
  // the files the config will list, so it never names a service those files lack.
  const found: string[] = [];
  for (const f of COMPOSE_FILES) if (await exists(join(root, f))) found.push(f);
  const own = found.filter((f) => f.startsWith('docker-compose.treeyard'));
  const composeFiles = own.length ? own : found.slice(0, 1);
  const services: DetectedService[] = [];
  for (const f of composeFiles) {
    let doc: { services?: Record<string, unknown> };
    try {
      doc = parseYaml(await readFile(join(root, f), 'utf8'), { merge: true }) ?? {};
    } catch (e) {
      warnings.push(`${f} doesn’t parse: ${(e as Error).message.split('\n')[0]}`);
      continue;
    }
    for (const [name, svc] of Object.entries(doc.services ?? {})) {
      const paths = servicePaths(svc, root, root);
      const repo = repos.find((r) => paths.some((p) => p === r.path || p.startsWith(r.path + '/')))?.name ?? null;
      const prev = services.find((s) => s.name === name);
      if (prev) {
        prev.published = [...new Set([...prev.published, ...publishedPorts(svc)])];
        prev.repo ??= repo;
      } else services.push({ name, published: publishedPorts(svc), repo });
    }
  }
  return { root, hasConfig: await findConfigFile(root), name: projectName(root), base, bases, repos, composeFiles, services, warnings };
}

export interface NewProjectConfig {
  name: string;
  base?: string;
  repos?: Record<string, RepoConfig>;
  compose?: { files: string[]; services?: Record<string, ServiceConfig> } | null;
  tracker?: string;
}

const prune = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))) as T;

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** A value as TypeScript source: single quotes, trailing commas, short objects and lists on one line. */
function ts(v: unknown, indent = '', expand = 0): string {
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  if (typeof v !== 'object' || v === null) return String(v);
  const inner = indent + '  ';
  const items = Array.isArray(v) ? v.map((x) => ts(x, inner)) : Object.entries(v).map(([k, x]) => `${IDENT.test(k) ? k : ts(k)}: ${ts(x, inner, expand - 1)}`);
  const [open, close] = Array.isArray(v) ? ['[', ']'] : ['{ ', ' }'];
  if (!items.length) return Array.isArray(v) ? '[]' : '{}';
  const one = `${open}${items.join(', ')}${close}`;
  if (expand <= 0 && one.length + indent.length <= 100 && !one.includes('\n')) return one;
  return `${open.trim()}\n${items.map((x) => `${inner}${x},`).join('\n')}\n${indent}${close.trim()}`;
}

/** The text of a new treeyard.config.ts holding `c`. */
export function newConfigText(c: NewProjectConfig): string {
  const o: Record<string, unknown> = { name: c.name };
  if (c.base) o.base = c.base;
  if (c.repos && Object.keys(c.repos).length) o.repos = Object.fromEntries(Object.entries(c.repos).map(([n, r]) => [n, prune(r)]));
  if (c.compose?.files.length) o.compose = { files: c.compose.files, services: Object.fromEntries(Object.entries(c.compose.services ?? {}).map(([n, s]) => [n, prune(s)])) };
  if (c.tracker) o.tracker = c.tracker;
  const body = Object.entries(o)
    .map(([k, v]) => `  ${k}: ${ts(v, '  ', k === 'repos' ? 1 : k === 'compose' ? 2 : 0)},`)
    .join('\n');
  return `import { defineConfig } from 'treeyard';\n\nexport default defineConfig({\n${body}\n});\n`;
}

/** Writes a new treeyard.config.ts after checking it validates; never replaces an existing config. */
export async function writeNewConfig(dir: string, c: NewProjectConfig): Promise<string> {
  const root = await realpath(resolve(dir));
  for (const f of CONFIG_FILES) if (await exists(join(root, f))) throw new ConfigError(`${f} already exists in ${root}`);
  const file = join(root, 'treeyard.config.ts');
  const text = newConfigText(c);
  await evalConfig(text, file);
  await writeFile(file, text, { flag: 'wx' });
  return file;
}
