import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exists } from './fsutil.js';

/** A command as an argument list; never a shell string. */
export type Argv = string[];

export interface RunSpec {
  /** Command and arguments. */
  run: Argv;
  /** Run inside this compose service (`docker compose exec`); otherwise on the host. */
  service?: string;
  /** Host working directory: a repo name from `repos`, or the root (default). */
  repo?: string;
  env?: Record<string, string>;
}

export interface RepoConfig {
  /** Path inside the root repo: a submodule, or a nested repo with its own main checkout. */
  path: string;
  /** Default base branch for new branches. */
  base?: string;
  /** Compose services this repo turns on when it is part of a workspace. */
  services?: string[];
  /** Checks run by `ty check`, in order, e.g. { lint: {...}, typecheck: {...}, test: {...} }. */
  checks?: Record<string, RunSpec>;
}

export interface ServiceConfig {
  /** Opt-in per workspace; the text is shown as its label (e.g. "Background worker"). */
  optional?: string;
  /** Environment variables holding this service's host ports, with their offset in the workspace's block (1–99). */
  ports?: Record<string, number>;
  /** Port env var whose URL is a web page or API to link to. */
  http?: string;
  /** Expected memory in GB, for the "will it fit" check. */
  memory?: number;
  /** Lets the service run on the host instead; phase 1 prints this command and its environment. */
  host?: { run: Argv; repo?: string };
}

export interface ImageConfig {
  /** Dockerfile, relative to the root worktree. */
  dockerfile: string;
  /** Build context, relative to the root worktree (default: the Dockerfile's folder). */
  context?: string;
  /** Files that change the image: package manifest, lock file and similar. */
  inputs?: string[];
  /** Environment variable that receives the image tag, used in the compose file as `image: ${VAR}`. */
  env: string;
}

export interface FileConfig {
  /** Git-ignored file to write, relative to the root worktree. */
  target: string;
  /** Template relative to the root worktree; `{{VAR}}` is replaced with the workspace environment. */
  template?: string;
  /** Copy this file from the main checkout (relative to the main root); `true` copies `target`. */
  copy?: string | boolean;
}

export interface TreeyardConfig {
  /** Short project name used in stack names (`ty-<name>-<key>`). */
  name: string;
  /** Base branch for the root repo. Default: main. */
  base?: string;
  workspaces?: {
    /** Where workspaces live, relative to the main checkout. Default: ../treeyard/<name>. */
    dir?: string;
    /** Regular expression a workspace key must match. Default: a ticket key (ABC-123) or a lowercase slug. */
    keyPattern?: string;
  };
  repos?: Record<string, RepoConfig>;
  compose?: {
    /** Compose files relative to the root worktree, in merge order. */
    files: string[];
    services?: Record<string, ServiceConfig>;
    /** Host paths outside the workspace that services may mount read-only. */
    readOnlyMounts?: string[];
    /** Compose project name of the main stack, read only to keep its ports in view. Default: the main folder's name. */
    mainProject?: string;
  };
  images?: Record<string, ImageConfig>;
  files?: FileConfig[];
  test?: RunSpec;
  seed?: RunSpec[];
  /** Checks for the root repo, run before each repo's checks. */
  checks?: Record<string, RunSpec>;
  hooks?: {
    postCreate?: RunSpec[];
    postStart?: RunSpec[];
    preRemove?: RunSpec[];
  };
  limits?: {
    /** GB per stack when services declare no memory. Default 2. */
    memoryPerStack?: number;
    /** Most stacks running at once. Default 3. */
    maxRunning?: number;
    /** Stop stacks idle this long. Default 120; 0 turns it off. */
    idleStopMinutes?: number;
  };
  /** Reuse shared caches (images). Default true; `--no-cache` turns it off per command. */
  cache?: boolean;
  /** Command for "Open agent here", run in the root worktree. */
  agent?: { run: Argv };
  /** Link to a ticket; `{key}` is replaced. */
  tracker?: string;
}

export function defineConfig(c: TreeyardConfig): TreeyardConfig {
  return c;
}

export const CONFIG_FILES = ['treeyard.config.ts', 'treeyard.config.mts', 'treeyard.config.js', 'treeyard.config.mjs'];

export class ConfigError extends Error {}

export interface LoadedConfig {
  config: TreeyardConfig;
  file: string;
  root: string;
}

export async function findConfigFile(dir: string): Promise<string | null> {
  for (const f of CONFIG_FILES) if (await exists(join(dir, f))) return join(dir, f);
  return null;
}

/** Walks up from `start` to the nearest folder holding a treeyard config. */
export async function findProjectRoot(start: string): Promise<string | null> {
  let d = resolve(start);
  for (;;) {
    if (await findConfigFile(d)) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

export async function loadConfig(root: string): Promise<LoadedConfig> {
  const file = await findConfigFile(root);
  if (!file) throw new ConfigError(`No treeyard.config.ts in ${root}`);
  const { createJiti } = await import('jiti');
  const self = fileURLToPath(new URL('../index.js', import.meta.url));
  const alias = { treeyard: (await exists(self)) ? self : self.replace(/\.js$/, '.ts') };
  const jiti = createJiti(import.meta.url, { moduleCache: false, fsCache: false, interopDefault: true, alias });
  let mod: unknown;
  try {
    mod = await jiti.import(file, { default: true });
  } catch (e) {
    throw new ConfigError(`${file.split('/').pop()} doesn't load: ${(e as Error).message.split('\n')[0]}`);
  }
  const config = validateConfig(mod);
  return { config, file, root };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isArgv = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string');

export function validateConfig(raw: unknown): TreeyardConfig {
  const errs: string[] = [];
  const at = (p: string, m: string) => errs.push(`${p}: ${m}`);
  if (!isObj(raw)) throw new ConfigError('treeyard.config must export an object (use defineConfig)');
  const c = raw as unknown as TreeyardConfig;

  if (typeof c.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,30}$/.test(c.name)) at('name', 'expected a lowercase name of letters, digits and dashes');
  if (c.base !== undefined && typeof c.base !== 'string') at('base', 'expected a branch name');

  const checkRun = (p: string, r: unknown, services: Set<string>, repos: Set<string>) => {
    if (!isObj(r)) return at(p, 'expected { run: [...] }');
    if (!isArgv(r.run)) at(`${p}.run`, 'expected a non-empty list of strings (no shell strings)');
    if (r.service !== undefined && (typeof r.service !== 'string' || (services.size && !services.has(r.service)))) at(`${p}.service`, `unknown service "${String(r.service)}"`);
    if (r.repo !== undefined && (typeof r.repo !== 'string' || !repos.has(r.repo))) at(`${p}.repo`, `unknown repo "${String(r.repo)}"`);
  };

  const repos = new Set<string>();
  if (c.repos !== undefined) {
    if (!isObj(c.repos)) at('repos', 'expected an object');
    else
      for (const [n, r] of Object.entries(c.repos)) {
        if (!/^[a-zA-Z0-9][\w.-]*$/.test(n) || n === 'root') at(`repos.${n}`, 'invalid repo name ("root" is reserved)');
        repos.add(n);
        if (!isObj(r) || typeof r.path !== 'string' || !r.path || isAbsolute(r.path) || r.path.split('/').includes('..')) at(`repos.${n}.path`, 'expected a relative path inside the root repo');
      }
  }

  const services = new Set<string>();
  const usedOffsets = new Map<number, string>();
  const usedEnv = new Set<string>();
  if (c.compose !== undefined) {
    if (!isObj(c.compose) || !Array.isArray(c.compose.files) || !c.compose.files.length || !c.compose.files.every((f) => typeof f === 'string'))
      at('compose.files', 'expected a list of compose files');
    for (const [n, s] of Object.entries(c.compose?.services ?? {})) {
      services.add(n);
      if (!isObj(s)) {
        at(`compose.services.${n}`, 'expected an object');
        continue;
      }
      for (const [env, off] of Object.entries(s.ports ?? {})) {
        if (!/^[A-Z_][A-Z0-9_]*$/.test(env)) at(`compose.services.${n}.ports.${env}`, 'expected an UPPER_CASE environment variable name');
        if (!Number.isInteger(off) || off < 1 || off > 99) at(`compose.services.${n}.ports.${env}`, `expected an offset from 1 to 99, got ${JSON.stringify(off)}`);
        else if (usedOffsets.has(off)) at(`compose.services.${n}.ports.${env}`, `offset ${off} is also used by ${usedOffsets.get(off)}`);
        else usedOffsets.set(off, env);
        if (usedEnv.has(env)) at(`compose.services.${n}.ports.${env}`, 'declared twice');
        usedEnv.add(env);
      }
      if (s.http !== undefined && !(isObj(s.ports) && typeof s.http === 'string' && s.http in s.ports)) at(`compose.services.${n}.http`, 'must name one of its ports');
      if (s.memory !== undefined && !(typeof s.memory === 'number' && s.memory >= 0)) at(`compose.services.${n}.memory`, 'expected GB as a number');
      if (s.host !== undefined && (!isObj(s.host) || !isArgv(s.host.run))) at(`compose.services.${n}.host.run`, 'expected a list of strings');
    }
  }
  for (const [n, r] of Object.entries(c.repos ?? {})) {
    for (const s of (r as RepoConfig).services ?? []) if (!services.has(s)) at(`repos.${n}.services`, `"${s}" is not in compose.services`);
    for (const [k, v] of Object.entries((r as RepoConfig).checks ?? {})) checkRun(`repos.${n}.checks.${k}`, v, services, repos);
  }
  for (const [n, img] of Object.entries(c.images ?? {})) {
    if (!isObj(img) || typeof img.dockerfile !== 'string') at(`images.${n}.dockerfile`, 'expected a path');
    if (!isObj(img) || typeof img.env !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(img.env)) at(`images.${n}.env`, 'expected an UPPER_CASE environment variable name');
  }
  for (const [i, f] of (c.files ?? []).entries()) {
    if (!isObj(f) || typeof f.target !== 'string' || isAbsolute(f.target) || f.target.split('/').includes('..')) at(`files[${i}].target`, 'expected a relative path');
    else if (!f.template === !f.copy) at(`files[${i}]`, 'set exactly one of template or copy');
  }
  if (c.test !== undefined) checkRun('test', c.test, services, repos);
  for (const [i, s] of (c.seed ?? []).entries()) checkRun(`seed[${i}]`, s, services, repos);
  for (const [k, v] of Object.entries(c.checks ?? {})) checkRun(`checks.${k}`, v, services, repos);
  for (const h of ['postCreate', 'postStart', 'preRemove'] as const) for (const [i, s] of (c.hooks?.[h] ?? []).entries()) checkRun(`hooks.${h}[${i}]`, s, services, repos);
  if (c.agent !== undefined && !isArgv(c.agent.run)) at('agent.run', 'expected a list of strings');
  if (c.workspaces?.keyPattern !== undefined) {
    try {
      new RegExp(c.workspaces.keyPattern);
    } catch {
      at('workspaces.keyPattern', 'not a valid regular expression');
    }
  }
  if (errs.length) throw new ConfigError(errs.join('\n'));
  return c;
}

export const DEFAULT_KEY_PATTERN = '^(?:[A-Z][A-Z0-9]*-\\d+|[a-z0-9][a-z0-9-]{0,40})$';

export function keyPattern(c: TreeyardConfig): RegExp {
  return new RegExp(c.workspaces?.keyPattern ?? DEFAULT_KEY_PATTERN);
}

export function limits(c: TreeyardConfig) {
  return {
    memoryPerStack: c.limits?.memoryPerStack ?? 2,
    maxRunning: c.limits?.maxRunning ?? 3,
    idleStopMinutes: c.limits?.idleStopMinutes ?? 120,
  };
}

export function portOffsets(c: TreeyardConfig): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of Object.values(c.compose?.services ?? {})) Object.assign(out, s.ports ?? {});
  return out;
}

export function workspacesDir(c: TreeyardConfig, mainRoot: string): string {
  return resolve(mainRoot, c.workspaces?.dir ?? join('..', 'treeyard', c.name));
}

export async function readConfigText(file: string): Promise<string> {
  return readFile(file, 'utf8');
}
