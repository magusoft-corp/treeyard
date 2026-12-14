import { copyFile, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { commandDescription, commandSteps, ConfigError, keyPattern, type Step, limits, loadConfig, portOffsets, workspacesDir, type LoadedConfig, type RunSpec, type TreeyardConfig } from './config.js';
import { exists, readJson, writeJsonAtomic } from './fsutil.js';
import * as G from './git.js';
import * as C from './compose.js';
import { assignPorts, block, canBind, nextFreeInBlock, portHolder, slotOfPort, type Block } from './ports.js';
import { dropWorkspace, findWorkspace, patchWorkspace, readRegistry, reserveWorkspace, usedSlots, type RepoRecord, type Runtime, type WorkspaceRecord } from './registry.js';
import { clearJournal, journalAlive, makeLogger, newJournal, readJournal, rollbackSteps, runSteps, saveJournal, type Journal, type Logger, type Progress, type StepDef } from './journal.js';
import { renderTemplate } from './templates.js';
import { isOurs, startHost, stopHost, tailFile, waitForPort } from './host.js';
import { copyVolume, createVolume, removeVolume, sharedSnapshotVolume, SNAP_LABEL, snapshotKey, snapshotVolumes, volumeExists, workspaceSnapshotVolume } from './snapshots.js';
import { LABEL } from './compose.js';
import { addProject } from './projects.js';
import { buildImage, imageExists, imageHash, imageTag } from './images.js';
import { configTrusted, fsReader, review, trust, trustedFiles, type Reader, type TrustReview } from './trust.js';
import { run, type RunResult, quote, which } from './exec.js';
import { platform } from 'node:os';
import { paths } from './paths.js';

export interface RepoChoice {
  name: string;
  branch?: string;
  base?: string;
  detached?: boolean;
}

export interface RolledBack {
  key: string;
  at: string;
  step: string | null;
  error: string | null;
  log: string;
}

export interface CreateInput {
  /** Workspace key; empty derives one from the title or the checked-out ref. */
  key: string;
  /** The key was derived by resolveKey (callers that resolve it first say so, so branches match the preview). */
  autoKey?: boolean;
  title?: string;
  root?: Omit<RepoChoice, 'name'>;
  repos?: RepoChoice[];
  runtimes?: Record<string, Runtime>;
  optional?: string[];
  ports?: boolean;
  cache?: boolean;
  start?: boolean;
}

export interface PlannedRepo {
  name: string;
  path: string;
  branch: string | null;
  base: string;
  detached: boolean;
  describe: string;
  /** Commit-ish the worktree starts at. */
  start?: string;
  /** The ref a detached worktree checks out. */
  ref?: string;
  error?: string;
}

export interface CreatePlan {
  key: string;
  title: string;
  folder: string;
  stack: string;
  slot: number | null;
  block: Block | null;
  root: PlannedRepo;
  repos: PlannedRepo[];
  services: string[];
  hostServices: string[];
  steps: string[];
  problems: string[];
  keyError?: string;
  /** The key was derived because none was given. */
  autoKey?: boolean;
  /** Whether the hooks, compose files and templates at the root's starting ref are trusted. */
  trusted: boolean;
  trustRef?: string;
  memoryNeeded: number;
}

export interface CommandInfo {
  name: string;
  description?: string;
  steps: string[];
  available: boolean;
  reason?: string;
  command: string;
}

export type WorkspaceState = 'running' | 'busy' | 'stopped' | 'none' | 'creating' | 'failed' | 'removing';

export interface ServiceStatus {
  name: string;
  runtime: Runtime;
  optional?: string;
  repo?: string;
  role: 'app' | 'infra' | 'optional';
  state?: string;
  health?: string;
  ports: Array<{ env: string; port: number; http: boolean }>;
  hostCommand?: string;
}

export interface RepoStatus extends RepoRecord {
  ahead?: number;
  behind?: number;
  baseRef?: string;
  changes: G.Change[];
  unpushed: number;
  merged?: 'merged' | 'gone' | null;
}

export interface WorkspaceStatus {
  key: string;
  title: string;
  path: string;
  state: WorkspaceState;
  stack: string | null;
  slot: number | null;
  block: Block | null;
  createdAt: string;
  lastActivity: string;
  lastTest?: WorkspaceRecord['lastTest'];
  root: RepoStatus;
  repos: RepoStatus[];
  services: ServiceStatus[];
  cache: boolean;
  images: Record<string, string>;
  snapshots?: Record<string, { key: string; restored: boolean }>;
  memory?: number;
  idleStopAt?: string;
  journal?: { op: string; failedStep?: string; error?: string; alive: boolean };
}

const ROOT = 'root';
const busyOps = new Map<string, string>();

const LAST_TEST_LINES = 2000;

/** One operation per workspace at a time in this process; other processes are kept out by the journal. */
function claim(key: string, op: string): void {
  const cur = busyOps.get(key);
  if (cur) throw new Error(`${key} is busy (${cur}); wait for it to finish`);
  busyOps.set(key, op);
}

async function holding<T>(key: string, op: string, fn: () => Promise<T>): Promise<T> {
  claim(key, op);
  try {
    return await fn();
  } finally {
    busyOps.delete(key);
  }
}

export function slugify(t: string): string {
  return (
    t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .split('-')
      .slice(0, 4)
      .join('-') || ''
  );
}

/** Pulls a ticket key out of a pasted URL or branch name and upper-cases ticket keys. */
export function normalizeKey(raw: string): string {
  const t = raw.trim();
  const m = /([A-Za-z][A-Za-z0-9]*-\d+)(?!.*[A-Za-z][A-Za-z0-9]*-\d+)/.exec(t);
  if (/[/\s]/.test(t) && m) return m[1].toUpperCase();
  return /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(t) ? t.toUpperCase() : t;
}

export function defaultBranch(key: string, title?: string): string {
  const s = title ? slugify(title) : '';
  return `feature/${key}${s ? `-${s}` : ''}`;
}

export class Project {
  private constructor(
    readonly root: string,
    readonly loaded: LoadedConfig | null,
    readonly configError: string | null,
  ) {}

  /** Opens the project of `cwd`; from inside a workspace it resolves the main checkout. */
  static async open(cwd: string): Promise<Project> {
    const root = await mainRoot(cwd);
    try {
      return new Project(root, await loadConfig(root), null);
    } catch (e) {
      if (e instanceof ConfigError) return new Project(root, null, e.message);
      throw e;
    }
  }

  get config(): TreeyardConfig {
    if (!this.loaded) throw new ConfigError(this.configError ?? 'treeyard.config.ts did not load');
    return this.loaded.config;
  }

  get name(): string {
    return this.loaded?.config.name ?? this.root.split('/').pop()!;
  }

  get wsDir(): string {
    return workspacesDir(this.config, this.root);
  }

  stackName(key: string): string {
    return C.stackName(this.config.name, key);
  }

  /** How to call ty in this project, for commands shown to people. */
  async ty(): Promise<string> {
    if (process.env.TREEYARD_DESKTOP) return 'ty';
    if (await exists(join(this.root, 'pnpm-lock.yaml'))) return 'pnpm ty';
    if (await exists(join(this.root, 'yarn.lock'))) return 'yarn ty';
    if (await exists(join(this.root, 'bun.lockb')) || (await exists(join(this.root, 'bun.lock')))) return 'bunx ty';
    return 'npx ty';
  }

  // ---------- records ----------

  async records(): Promise<WorkspaceRecord[]> {
    const r = await readRegistry();
    return r.workspaces.filter((w) => w.projectRoot === this.root);
  }

  async record(key: string): Promise<WorkspaceRecord> {
    const w = findWorkspace(await readRegistry(), this.root, key);
    if (!w) throw new Error(`No workspace ${key} in ${this.name}`);
    return w;
  }

  private get configRel(): string {
    return basename(this.loaded?.file ?? 'treeyard.config.ts');
  }

  private async mainConfigText(): Promise<string> {
    return readFile(join(this.root, this.configRel), 'utf8').catch(() => '');
  }

  /**
   * The workspace's own config (its branch may change it). A branch's config is code, so it is only loaded
   * when its text is the main checkout's or was trusted; otherwise strict callers get a TrustError and
   * others (status, lists) get the main checkout's config.
   */
  async configOf(w: WorkspaceRecord, strict = true): Promise<LoadedConfig> {
    const main = this.loaded ?? (await loadConfig(this.root));
    if (!(await exists(w.path))) return main;
    const text = await readFile(join(w.path, this.configRel), 'utf8').catch(() => null);
    if (text === null || text === (await this.mainConfigText())) return main;
    if (!(await configTrusted(this.root, text))) {
      if (!strict) return main;
      throw new TrustError(`${w.key}'s branch changes ${this.configRel}, which hasn’t been trusted yet. Review it with \`${await this.ty()} trust ${w.key}\` (or in \`ty ui\`).`);
    }
    try {
      return await loadConfig(w.path);
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      throw new ConfigError(`${w.key}: ${e.message}`);
    }
  }

  /** What to review: the main checkout, a workspace's files, or a git ref before it is checked out. */
  private async trustSource(target?: WorkspaceRecord | { ref: string }): Promise<{ read: Reader; config: TreeyardConfig }> {
    const main = this.loaded!;
    if (!target) return { read: fsReader(this.root), config: main.config };
    const own: Reader =
      'ref' in target
        ? async (path) => {
            const r = await G.git(this.root, ['show', `${target.ref}:${path}`]);
            return r.code === 0 ? r.stdout : '';
          }
        : (await exists(target.path))
          ? fsReader(target.path)
          : fsReader(this.root);
    // Only a config whose text is trusted (or unchanged) may be executed to learn its file list.
    const config = 'ref' in target ? main.config : (await this.configOf(target, false)).config;
    // What a branch lacks comes from the main checkout: its config when the branch has none, and the files
    // that `files` copies in from it.
    const fromMain = new Map<string, string>([[this.configRel, this.configRel]]);
    for (const f of config.files ?? []) if (f.copy) fromMain.set(f.target, typeof f.copy === 'string' ? f.copy : f.target);
    const mainRead = fsReader(this.root);
    const read: Reader = async (path) => {
      const text = await own(path);
      const src = fromMain.get(path);
      return text === '' && src ? mainRead(src) : text;
    };
    return { read, config };
  }

  async trustReview(target?: WorkspaceRecord | { ref: string }): Promise<TrustReview> {
    const { read, config } = await this.trustSource(target);
    return review(this.root, await trustedFiles(read, this.configRel, config));
  }

  async trust(target?: WorkspaceRecord | { ref: string }): Promise<void> {
    const { read, config } = await this.trustSource(target);
    await trust(this.root, await trustedFiles(read, this.configRel, config), this.configRel);
  }

  async assertTrusted(target?: WorkspaceRecord | { ref: string }): Promise<void> {
    const r = await this.trustReview(target);
    if (!r.trusted) {
      const what = r.firstTime ? 'This project’s hooks, compose files and templates' : `Changed files (${r.changes.map((c) => c.file).join(', ')})`;
      const key = target && 'key' in target ? ` ${target.key}` : '';
      throw new TrustError(`${what} haven’t been trusted yet. Review them with \`${await this.ty()} trust${key}\` (or in \`ty ui\`).`);
    }
  }

  /** The workspace's config after checking that everything it would run is trusted. */
  async trustedConfig(w: WorkspaceRecord): Promise<TreeyardConfig> {
    await this.assertTrusted(w);
    return (await this.configOf(w)).config;
  }

  // ---------- planning ----------

  private repoConf(name: string) {
    const r = this.config.repos?.[name];
    if (!r) throw new Error(`Unknown repo "${name}"; repos in treeyard.config.ts: ${Object.keys(this.config.repos ?? {}).join(', ') || 'none'}`);
    return r;
  }

  servicesFor(c: TreeyardConfig, repos: string[], runtimes: Record<string, Runtime>, optional: string[]): { compose: string[]; host: string[] } {
    const wanted = new Set<string>();
    for (const r of repos) for (const s of c.repos?.[r]?.services ?? []) wanted.add(s);
    for (const o of optional) if (c.compose?.services?.[o]) wanted.add(o);
    const compose: string[] = [];
    const host: string[] = [];
    for (const s of wanted) {
      const rt = runtimes[s] ?? 'docker';
      if (rt === 'docker') compose.push(s);
      else if (rt === 'host') host.push(s);
    }
    return { compose, host };
  }

  /**
   * The key a create uses: the given one, or, when none is given, one derived from the title, or from the
   * root's ref for a review (`review-develop`), with `-2`, `-3`… added until it is free. Empty when the
   * project's keyPattern accepts no derived key.
   */
  async resolveKey(input: Pick<CreateInput, 'key' | 'title' | 'root'>): Promise<string> {
    const given = normalizeKey(input.key ?? '');
    if (given) return given;
    const c = this.config;
    const root = input.root ?? {};
    const ref = G.normalizeBranch(root.branch ?? '');
    const seed =
      slugify(input.title ?? '') ||
      (root.detached || !ref ? `review-${slugify((root.detached ? ref : '') || root.base || c.base || 'main')}` : slugify(ref.split('/').pop() ?? '')) ||
      'workspace';
    const stem = seed.slice(0, 36).replace(/-+$/, '');
    const reg = await readRegistry();
    const owned = new Set((await C.ownedContainers()).map((o) => o.composeProject));
    const stacks = new Set(reg.workspaces.map((x) => C.stackName(x.project, x.key)));
    for (let n = 1; n <= 99; n++) {
      // Normalized, so the key shown in a preview is the key a later create gets (fix-2 reads as FIX-2).
      const k = normalizeKey(n === 1 ? stem : `${stem}-${n}`);
      if (!keyPattern(c).test(k)) return '';
      const stack = C.stackName(c.name, k);
      if (findWorkspace(reg, this.root, k) || stacks.has(stack) || owned.has(stack) || (await exists(join(this.wsDir, k)))) continue;
      if ((await this.volumesOf(stack)).length) continue;
      return k;
    }
    return '';
  }

  async plan(input: CreateInput): Promise<CreatePlan> {
    const c = this.config;
    const autoKey = input.autoKey ?? !normalizeKey(input.key ?? '');
    const key = await this.resolveKey(input);
    const title = input.title?.trim() || key;
    const problems: string[] = [];
    let keyError: string | undefined;
    const reg = await readRegistry();
    if (!key) keyError = autoKey ? 'Enter a key: this project’s key pattern needs one, such as ABC-123' : 'Enter the ticket key';
    else if (key === '.' || /[/\\]|\.\./.test(key)) keyError = 'A key can’t contain /, \\ or .., since it names the workspace folder';
    else if (!keyPattern(c).test(key)) keyError = `Use a ticket key like ABC-123 or a lowercase slug`;
    else if (findWorkspace(reg, this.root, key)) keyError = `${key} already has a workspace`;
    else if (await exists(join(this.wsDir, key))) keyError = `${join(this.wsDir, key)} already exists; remove or rename it first`;
    if (keyError) problems.push(keyError);

    const owned = await C.ownedContainers();
    const stack = C.stackName(c.name, key || 'key');
    const clash = reg.workspaces.find((x) => C.stackName(x.project, x.key) === stack && !(x.projectRoot === this.root && x.key === key));
    if (key && clash) problems.push(`The stack name ${stack} is already used by ${clash.key} in ${clash.projectRoot}; pick another key`);
    if (key && owned.some((o) => o.composeProject === stack)) problems.push(`An orphaned stack still uses ${stack}; remove it first (\`ty prune\`)`);
    else if (key && !keyError) {
      const vols = await this.volumesOf(stack);
      if (vols.length) problems.push(`Volumes of an earlier ${stack} stack still exist (${vols.join(', ')}); remove them first (\`docker volume rm ${vols.join(' ')}\`)`);
    }

    const wantPorts = input.ports !== false;
    const orphanSlots = owned.flatMap((o) => o.ports.map(slotOfPort)).filter((s): s is number => s !== null);
    let slot: number | null = null;
    if (wantPorts) {
      const used = new Set([...usedSlots(reg), ...orphanSlots]);
      slot = 1;
      while (used.has(slot)) slot++;
    }
    const folder = join(this.wsDir, key || 'KEY');
    const planRepo = async (name: string, cwd: string, path: string, ch: Omit<RepoChoice, 'name'>, defBase: string): Promise<PlannedRepo> => {
      const base = ch.base || defBase;
      const detached = !!ch.detached;
      const branch = G.normalizeBranch(ch.branch ?? (detached ? '' : defaultBranch(key || 'KEY', autoKey ? undefined : input.title)));
      const out: PlannedRepo = { name, path, branch: detached ? null : branch, base, detached, describe: '' };
      if (!detached) {
        const e = G.branchError(branch);
        if (e) return { ...out, error: e };
      }
      try {
        const p = await G.planBranch(cwd, branch, base, detached);
        out.describe = p.describe;
        out.start = p.start;
        if (detached && branch) out.ref = branch;
        if (p.branch) {
          const at = await G.checkedOutAt(cwd, p.branch);
          const gitDir = (await G.git(cwd, ['rev-parse', '--path-format=absolute', '--git-dir'])).stdout.trim();
          if (at) out.error = `${p.branch} is checked out in ${at === cwd || at === gitDir ? 'the main checkout' : at}, and Git won’t check a branch out twice. Choose “detached”.`;
        }
        if (detached && !branch) out.describe = `Detached at ${p.start}`;
      } catch (e) {
        out.error = (e as Error).message;
      }
      return out;
    };
    const root = await planRepo(ROOT, this.root, '', input.root ?? {}, c.base ?? 'main');
    const repos: PlannedRepo[] = [];
    for (const ch of input.repos ?? []) {
      let rc;
      try {
        rc = this.repoConf(ch.name);
      } catch (e) {
        problems.push((e as Error).message);
        continue;
      }
      const cwd = join(this.root, rc.path);
      if (!(await G.isGitRepo(cwd)) || resolve(cwd) === resolve(this.root) || (await G.gitOk(cwd, ['rev-parse', '--show-toplevel'])).trim() !== realpathSync(cwd)) {
        problems.push(`${ch.name}: ${rc.path} has no checkout in the main project; run \`git submodule update --init ${rc.path}\` there first`);
        continue;
      }
      repos.push(await planRepo(ch.name, cwd, rc.path, ch, rc.base ?? c.base ?? 'main'));
    }
    for (const r of [root, ...repos]) if (r.error) problems.push(`${r.name}: ${r.error}`);

    const svc = this.servicesFor(
      c,
      repos.map((r) => r.name),
      input.runtimes ?? {},
      input.optional ?? [],
    );
    const hasStack = svc.compose.length > 0 || svc.host.length > 0;
    const memoryNeeded = svc.compose.reduce((a, s) => a + (c.compose?.services?.[s]?.memory ?? 0), 0) || (hasStack ? limits(c).memoryPerStack : 0);
    if (hasStack && input.start !== false) {
      const info = await C.dockerInfo();
      if (!info.ok) problems.push(`Docker isn’t running (${info.error}). Start Docker Desktop, OrbStack or Colima, or create without starting the stack`);
    }
    const blk = slot ? block(slot) : null;
    const steps = this.createSteps({ hasStack, start: input.start !== false, block: blk, root, repos, services: svc.compose, cache: input.cache ?? c.cache ?? true }).map((s) => s.label);
    let trusted = true;
    if (root.start && !root.error && this.loaded) {
      trusted = (await this.trustReview({ ref: root.start })).trusted;
      if (!trusted) problems.unshift(`Review the hooks, compose files and templates on ${root.start} before Treeyard runs them (\`${await this.ty()} trust\`, or --trust)`);
    }
    return { key, title, folder, stack, slot, block: blk, root, repos, services: svc.compose, hostServices: svc.host, steps, problems, keyError, autoKey: autoKey && !!key, memoryNeeded, trusted, trustRef: root.start };
  }

  private createSteps(p: { hasStack: boolean; start: boolean; block: Block | null; root: PlannedRepo; repos: PlannedRepo[]; services: string[]; cache?: boolean }): Array<{ id: string; label: string }> {
    const c = this.config;
    const s: Array<{ id: string; label: string }> = [];
    s.push({ id: 'reserve', label: p.block ? `Reserve ports ${p.block.lo}–${p.block.hi} in the registry` : 'Register the workspace (internal only, no host ports)' });
    s.push({ id: 'fetch', label: 'Fetch origin' });
    s.push({ id: 'root', label: `Create root worktree (${p.root.detached ? p.root.describe.toLowerCase() : p.root.branch})` });
    for (const r of p.repos) s.push({ id: `repo:${r.name}`, label: `Add ${r.name} worktree (${r.detached ? r.describe.toLowerCase() : r.branch})` });
    if (c.files?.length) s.push({ id: 'files', label: 'Fill config templates and copy local secrets' });
    if (p.hasStack) {
      s.push({ id: 'check', label: 'Check the resolved compose config' });
      if (p.start && p.services.length) {
        if (Object.keys(c.images ?? {}).length) s.push({ id: 'images', label: 'Build or reuse service images' });
        const snaps = Object.keys(c.snapshots ?? {});
        if (snaps.length && p.cache !== false) s.push({ id: 'restore', label: `Restore cached snapshots (${snaps.join(', ')}) when their inputs match` });
        s.push({ id: 'start', label: `Start ${p.services.join(', ')}` });
        if (c.commands?.seed) s.push({ id: 'seed', label: snaps.length ? 'Seed the test data, unless restored' : 'Seed the test data' });
        if (snaps.length && p.cache !== false) s.push({ id: 'snapshot', label: 'Save snapshots of the seeded data for reuse' });
        if (c.hooks?.postCreate?.length) s.push({ id: 'postCreate', label: 'Run postCreate hooks' });
      }
    }
    return s;
  }

  // ---------- environment ----------

  envFor(w: WorkspaceRecord, c: TreeyardConfig): Record<string, string> {
    const name = C.stackName(c.name, w.key);
    const env: Record<string, string> = {
      TY_KEY: w.key,
      TY_PROJECT: c.name,
      TY_STACK: name,
      TY_ROOT: w.path,
      TY_MAIN_ROOT: this.root,
      TY_NO_CACHE: w.cache ? '' : '1',
      COMPOSE_PROJECT_NAME: name,
    };
    if (w.slot) {
      const b = block(w.slot);
      env.TY_PORT_LO = String(b.lo);
      env.TY_PORT_HI = String(b.hi);
      for (const [k, v] of Object.entries(assignPorts(w.slot, portOffsets(c), w.portOverrides))) env[k] = String(v);
    } else for (const k of Object.keys(portOffsets(c))) env[k] = '0';
    for (const [n, img] of Object.entries(c.images ?? {})) env[img.env] = w.images[n] ?? imageTag(c.name, n, 'unbuilt');
    for (const r of w.repos) env[`TY_REPO_${r.name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`] = join(w.path, r.path);
    if (c.compose) env.COMPOSE_FILE = [...c.compose.files.map((f) => resolve(w.path, f)), C.overridePath(name)].join(':');
    return env;
  }

  stackRef(w: WorkspaceRecord, c: TreeyardConfig): C.StackRef {
    return { name: C.stackName(c.name, w.key), dir: w.path, files: c.compose?.files ?? [], env: this.envFor(w, c) };
  }

  // ---------- create ----------

  async create(input: CreateInput, progress?: Progress, signal?: AbortSignal): Promise<WorkspaceRecord> {
    if (!this.loaded) throw new ConfigError(this.configError ?? 'Config did not load');
    const p = await this.plan(input);
    if (!p.trusted) throw new TrustError(p.problems[0]);
    if (p.problems.length) throw new Error(p.problems.join('\n'));
    const now = new Date().toISOString();
    const toRec = (r: PlannedRepo): RepoRecord => ({ name: r.name, path: r.path, branch: r.branch, base: r.base, detached: r.detached, ref: r.ref });
    const owned = await C.ownedContainers();
    const orphanSlots = owned.flatMap((o) => o.ports.map(slotOfPort)).filter((s): s is number => s !== null);
    const rec = await reserveWorkspace(
      {
        project: this.config.name,
        projectRoot: this.root,
        key: p.key,
        title: p.title,
        ...(p.autoKey ? { autoKey: true } : {}),
        path: p.folder,
        createdAt: now,
        lastActivity: now,
        status: 'creating',
        root: toRec(p.root),
        repos: p.repos.map(toRec),
        runtimes: input.runtimes ?? {},
        optional: input.optional ?? [],
        cache: input.cache ?? this.config.cache ?? true,
        portOverrides: {},
        generated: [],
        images: {},
      },
      input.ports !== false,
      orphanSlots,
    );
    const steps = this.createSteps({
      hasStack: p.services.length + p.hostServices.length > 0,
      start: input.start !== false,
      block: rec.slot ? block(rec.slot) : null,
      root: p.root,
      repos: p.repos,
      services: p.services,
      cache: rec.cache,
    });
    await addProject(this.root, this.config.name).catch(() => {});
    await rm(paths.logs(this.config.name, p.key), { recursive: true, force: true });
    const j = newJournal('create', this.config.name, p.key, steps, { start: input.start !== false });
    await saveJournal(j);
    return holding(p.key, 'create', () => this.runCreate(j, progress, signal));
  }

  private async runCreate(j: Journal, progress?: Progress, signal?: AbortSignal): Promise<WorkspaceRecord> {
    const log = await makeLogger(this.config.name, j.key, 'create', progress);
    try {
      await runSteps(j, this.createDefs(j), { key: j.key }, log, progress, signal);
      const w = await patchWorkspace(this.root, j.key, (w) => {
        w.status = 'ready';
      });
      await clearJournal(this.config.name, j.key);
      progress?.({ type: 'done', ok: true, logFile: log.file });
      return w;
    } catch (e) {
      await patchWorkspace(this.root, j.key, (w) => {
        w.status = 'failed';
      }).catch(() => {});
      progress?.({ type: 'done', ok: false, error: (e as Error).message, logFile: log.file });
      throw e;
    }
  }

  async resumeCreate(key: string, progress?: Progress, signal?: AbortSignal): Promise<WorkspaceRecord> {
    return holding(key, 'create', async () => {
      const j = await this.pendingJournal(key, 'create');
      await patchWorkspace(this.root, key, (w) => {
        w.status = 'creating';
      });
      return this.runCreate(j, progress, signal);
    });
  }

  /** `record` keeps the log and a note of the failure, so a rollback nobody watched (an agent, a script) still shows in Treeyard. */
  async rollbackCreate(key: string, progress?: Progress, opts: { record?: boolean } = {}): Promise<void> {
    claim(key, 'rollback');
    const j = await this.pendingJournal(key, 'create').catch((e) => {
      busyOps.delete(key);
      throw e;
    });
    const failed = j.steps.find((s) => s.status === 'failed');
    const log = await makeLogger(this.config.name, key, 'create', progress);
    try {
      await rollbackSteps(j, this.createDefs(j), { key }, log, progress);
      await clearJournal(this.config.name, key);
      if (opts.record) {
        const rec: RolledBack = { key, at: new Date().toISOString(), step: failed?.label ?? null, error: failed?.error ?? null, log: log.file };
        await writeJsonAtomic(paths.rolledBack(this.config.name, key), rec);
      } else await rm(paths.logs(this.config.name, key), { recursive: true, force: true });
      progress?.({ type: 'done', ok: true, logFile: log.file });
    } catch (e) {
      progress?.({ type: 'done', ok: false, error: (e as Error).message, logFile: log.file });
      throw e;
    } finally {
      busyOps.delete(key);
    }
  }

  /** Creates that failed and were rolled back on their own, newest first. */
  async rolledBack(): Promise<RolledBack[]> {
    const dir = join(paths.home(), 'logs', this.config.name);
    const keys = await readdir(dir).catch(() => [] as string[]);
    const live = new Set((await this.records()).map((w) => w.key));
    const out: RolledBack[] = [];
    for (const k of keys) {
      if (live.has(k)) continue;
      const r = await readJson<RolledBack | null>(paths.rolledBack(this.config.name, k), null);
      if (r) out.push(r);
    }
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }

  async rolledBackLog(key: string): Promise<string[]> {
    const r = await readJson<RolledBack | null>(paths.rolledBack(this.config.name, key), null);
    if (!r) throw new Error(`No rolled-back create for ${key}`);
    return (await readFile(r.log, 'utf8').catch(() => '')).split('\n').filter(Boolean);
  }

  async dismissRolledBack(key: string): Promise<void> {
    if ((await this.records()).some((w) => w.key === key)) throw new Error(`${key} has a workspace; nothing to dismiss`);
    await rm(paths.logs(this.config.name, key), { recursive: true, force: true });
  }

  private async pendingJournal(key: string, op: Journal['op']): Promise<Journal> {
    const j = await readJournal(this.config.name, key);
    if (!j || j.op !== op) throw new Error(`Nothing to resume: ${key} has no unfinished ${op}`);
    if (Project.heldElsewhere(j)) throw new Error(`${key} is being changed by process ${j.pid}`);
    return j;
  }

  private static heldElsewhere(j: Journal): boolean {
    return j.pid !== process.pid && journalAlive(j) && j.steps.some((s) => s.status === 'running');
  }

  /** The record of a workspace that is ready and that no other process is creating or removing. */
  private async readyRecord(key: string): Promise<WorkspaceRecord> {
    const w = await this.record(key);
    const j = await readJournal(this.config.name, key);
    if (j && Project.heldElsewhere(j)) throw new Error(`${key} is busy (${j.op === 'create' ? 'being created' : 'being removed'} by process ${j.pid}); wait for it to finish`);
    if (w.status !== 'ready') throw new Error(`${key} ${w.status === 'removing' ? 'is being removed or its removal stopped partway; finish it with `ty rm`' : 'hasn’t finished creating; resume or roll it back first'}`);
    return w;
  }

  /** Repo step names come from the journal, so a later config change can't strand a workspace. */
  private static repoSteps(j: Journal): string[] {
    return j.steps.filter((s) => s.id.startsWith('repo:')).map((s) => s.id.slice(5));
  }

  private createDefs(j: Journal): StepDef<{ key: string }>[] {
    const self = this;
    const rec = (k: string) => self.record(k);
    const addRepo = async (w: WorkspaceRecord, r: RepoRecord, log: Logger, created: Record<string, unknown>, persist: () => Promise<void>) => {
      const mainCwd = r.name === ROOT ? self.root : join(self.root, r.path);
      const target = r.name === ROOT ? w.path : join(w.path, r.path);
      const already = (await exists(join(target, '.git'))) && (await G.listWorktrees(mainCwd)).some((x) => x.path === target);
      if (already) log(`${target} is already a worktree; continuing`);
      else {
        const plan = await G.planBranch(mainCwd, r.branch ?? r.ref ?? '', r.base, r.detached);
        if (r.name === ROOT) await mkdir(dirname(target), { recursive: true });
        created.path = target;
        created.mainCwd = mainCwd;
        // A retry after git made the branch but not the worktree sees it as existing; it is still Treeyard's.
        created.newBranch ??= plan.mode === 'new' || plan.mode === 'tracking' ? plan.branch : null;
        created.start ??= (await G.gitOk(mainCwd, ['rev-parse', `${plan.start}^{commit}`])).trim();
        await persist();
        log(`git -C ${mainCwd} worktree add … ${target} (${plan.describe})`);
        await G.addWorktree(mainCwd, target, plan);
      }
      created.path ??= target;
      created.mainCwd ??= mainCwd;
      created.start ??= (await G.gitOk(target, ['rev-parse', 'HEAD'])).trim();
      await patchWorkspace(self.root, w.key, (x) => {
        const t = r.name === ROOT ? x.root : x.repos.find((y) => y.name === r.name)!;
        t.startCommit = created.start as string;
      });
    };
    const undoRepo = async (log: Logger, created: Record<string, unknown>, isRoot: boolean, w: WorkspaceRecord | null) => {
      const path = created.path as string | undefined;
      const mainCwd = created.mainCwd as string | undefined;
      if (!path || !mainCwd) return;
      const listed = (await G.listWorktrees(mainCwd)).some((x) => x.path === path);
      if (listed && (await exists(path))) {
        const dirty = await G.changes(path, isRoot && w ? self.ownFiles(w) : []);
        if (dirty.length) throw new Error(`${path} has uncommitted changes (${dirty.map((d) => d.file).slice(0, 5).join(', ')}); commit, stash or discard them, then roll back again`);
        if ((await G.currentBranch(path)) === null) {
          const lost = await G.unpushed(path, true);
          if (lost) throw new Error(`${path} has ${lost} commit${lost > 1 ? 's' : ''} on a detached HEAD that no branch or remote has; create a branch for them, then roll back again`);
        }
        if (isRoot && w) await self.prepareRootRemoval(w, log);
        await self.removeWorktree(mainCwd, path, log, isRoot);
      } else if (listed) await G.forgetMissingWorktree(mainCwd, path);
      else log(`${path} was never added as a worktree; nothing to remove`);
      const nb = created.newBranch as string | null;
      if (nb) {
        const tip = (await G.git(mainCwd, ['rev-parse', `refs/heads/${nb}`])).stdout.trim();
        if (tip && tip === created.start) {
          await G.git(mainCwd, ['branch', '-D', nb]);
          log(`deleted branch ${nb}, which Treeyard created and which has no new commits`);
        } else if (tip) log(`kept branch ${nb}: it has commits`);
      }
    };
    return [
      {
        id: 'reserve',
        label: '',
        run: async () => {},
        undo: async (ctx) => {
          await dropWorkspace(self.root, ctx.key);
          await rm(paths.stack(self.stackName(ctx.key)), { recursive: true, force: true });
        },
      },
      {
        id: 'fetch',
        label: '',
        run: async (ctx, log) => {
          const w = await rec(ctx.key);
          for (const r of [w.root, ...w.repos]) {
            const cwd = r.name === ROOT ? self.root : join(self.root, r.path);
            if (await G.fetch(cwd)) log(`fetched origin for ${r.name}`);
            else log(`${r.name} has no origin remote; using local branches`);
          }
        },
      },
      {
        id: 'root',
        label: '',
        run: async (ctx, log, created, persist) => {
          const w = await rec(ctx.key);
          await addRepo(w, w.root, log, created, persist);
        },
        undo: async (ctx, log, created) => undoRepo(log, created, true, await rec(ctx.key).catch(() => null)),
      },
      ...Project.repoSteps(j).map(
        (name): StepDef<{ key: string }> => ({
          id: `repo:${name}`,
          label: '',
          run: async (ctx, log, created, persist) => {
            const w = await rec(ctx.key);
            const r = w.repos.find((x) => x.name === name)!;
            await addRepo(w, r, log, created, persist);
          },
          undo: async (_ctx, log, created) => undoRepo(log, created, false, null),
        }),
      ),
      {
        id: 'files',
        label: '',
        run: async (ctx, log) => {
          const w = await rec(ctx.key);
          await self.writeFiles(w, (await self.trustedConfig(w)), log);
        },
        undo: async (ctx) => {
          const w = await rec(ctx.key).catch(() => null);
          if (w) for (const f of w.generated) await rm(join(w.path, f), { force: true });
        },
      },
      {
        id: 'check',
        label: '',
        run: async (ctx, log) => {
          const w = await rec(ctx.key);
          await self.checkStack(w, (await self.trustedConfig(w)), log);
        },
      },
      {
        id: 'images',
        label: '',
        run: async (ctx, log) => {
          const w = await rec(ctx.key);
          await self.prepareImages(w, (await self.trustedConfig(w)), log);
        },
        undo: async (ctx, log) => self.removeKeyImages(ctx.key, log),
      },
      {
        id: 'start',
        label: '',
        run: async (ctx, log) => {
          await self.startStack(await rec(ctx.key), log, { skipImages: false });
        },
        undo: async (ctx, log) => {
          const w = await rec(ctx.key).catch(() => null);
          if (w) await self.downStack(w, log);
        },
      },
      {
        id: 'seed',
        label: '',
        run: async (ctx, log) => {
          const w = await rec(ctx.key);
          const c = await self.trustedConfig(w);
          const active = self.activeSnapshots(w, c);
          if (active.length && active.every((n) => w.snapshots?.[n]?.restored)) return log('the seeded data was restored from snapshots; seeding skipped');
          if (c.commands?.seed) await self.runStepOk(w, c, 'seed', log);
        },
      },
      {
        id: 'restore',
        label: '',
        run: async (ctx, log) => self.restoreShared(await rec(ctx.key), await self.trustedConfig(await rec(ctx.key)), log, false),
        // plan() refuses a key whose stack already has volumes, so every one of them came from this create.
        undo: async (ctx, log) => {
          for (const v of await self.volumesOf(self.stackName(ctx.key))) {
            await removeVolume(v);
            log(`removed volume ${v}`);
          }
        },
      },
      {
        id: 'snapshot',
        label: '',
        run: async (ctx, log) => self.saveShared(await rec(ctx.key), await self.trustedConfig(await rec(ctx.key)), log),
      },
      {
        id: 'postCreate',
        label: '',
        run: async (ctx, log) => {
          const w = await rec(ctx.key);
          const c = (await self.trustedConfig(w));
          for (const s of c.hooks?.postCreate ?? []) await self.runStepOk(w, c, s, log);
        },
      },
    ];
  }

  /** Paths Treeyard wrote into the root worktree, excluded from the cleanliness check. */
  ownFiles(w: WorkspaceRecord): string[] {
    return [...w.generated, `${w.key}.code-workspace`];
  }

  private async writeFiles(w: WorkspaceRecord, c: TreeyardConfig, log: Logger): Promise<void> {
    const env = this.envFor(w, c);
    const generated = new Set(w.generated);
    for (const f of c.files ?? []) {
      const owner = w.repos.find((r) => f.target === r.path || f.target.startsWith(r.path + '/'));
      const inSkippedRepo = Object.values(c.repos ?? {}).some((r) => f.target.startsWith(r.path + '/')) && !owner;
      if (inSkippedRepo) {
        log(`skipped ${f.target}: its repo isn't in this workspace`);
        continue;
      }
      const repoCwd = owner ? join(w.path, owner.path) : w.path;
      const rel = owner ? relative(owner.path, f.target) : f.target;
      if (!(await G.isIgnored(repoCwd, rel))) throw new Error(`${f.target} must be git-ignored (and not tracked) before Treeyard writes it; add it to .gitignore`);
      const dest = join(w.path, f.target);
      await mkdir(dirname(dest), { recursive: true });
      if (f.template) {
        const text = await readFile(join(w.path, f.template), 'utf8');
        await writeFile(dest, renderTemplate(text, env, f.template), { mode: 0o600 });
        log(`wrote ${f.target} from ${f.template}`);
      } else {
        const src = join(this.root, typeof f.copy === 'string' ? f.copy : f.target);
        if (!(await exists(src))) throw new Error(`${relative(this.root, src)} doesn't exist in the main checkout, so it can't be copied`);
        await copyFile(src, dest);
        log(`copied ${f.target} from the main checkout`);
      }
      generated.add(f.target);
    }
    await patchWorkspace(this.root, w.key, (x) => {
      x.generated = [...generated];
    });
  }

  private async checkStack(w: WorkspaceRecord, c: TreeyardConfig, log: Logger): Promise<C.ResolvedConfig> {
    const ref = this.stackRef(w, c);
    const cfg = await C.resolvedConfig(ref);
    const errs = C.checkConfig(cfg, {
      project: ref.name,
      root: w.path,
      block: w.slot ? block(w.slot) : null,
      readOnlyMounts: c.compose?.readOnlyMounts ?? [],
    });
    if (errs.length) throw new Error(`The compose config isn't safe to run:\n  ${errs.join('\n  ')}`);
    await C.writeOverride(ref, cfg, { project: c.name, key: w.key }, !w.slot);
    log(`compose config ok: ${Object.keys(cfg.services).length} services, ports bind 127.0.0.1${w.slot ? ` in ${block(w.slot).lo}–${block(w.slot).hi}` : ' (internal only)'}`);
    return cfg;
  }

  private async prepareImages(w: WorkspaceRecord, c: TreeyardConfig, log: Logger): Promise<void> {
    const images: Record<string, string> = {};
    for (const [name, img] of Object.entries(c.images ?? {})) {
      if (!(await exists(join(w.path, img.dockerfile)))) {
        log(`skipped image ${name}: ${img.dockerfile} isn't in this workspace`);
        continue;
      }
      const hash = await imageHash(w.path, img, log);
      const tag = imageTag(c.name, name, hash, w.cache ? undefined : w.key);
      if (w.cache && (await imageExists(tag))) log(`reusing image ${tag}`);
      else await buildImage(w.path, img, tag, { project: c.name, key: w.key, hash, noCache: !w.cache }, log);
      images[name] = tag;
    }
    await patchWorkspace(this.root, w.key, (x) => {
      x.images = images;
    });
  }

  /** Moves ports held by other processes to the next free port in the block. Returns true when something moved. */
  private async resolvePortConflicts(w: WorkspaceRecord, c: TreeyardConfig, cfg: C.ResolvedConfig, services: string[], log: Logger): Promise<boolean> {
    if (!w.slot) return false;
    const ref = this.stackRef(w, c);
    const ours = new Set((await C.ps(ref)).filter((x) => x.state === 'running').flatMap((x) => x.publishers.map((p) => p.published)));
    const ports = assignPorts(w.slot, portOffsets(c), w.portOverrides);
    const published = new Set(services.flatMap((s) => (cfg.services[s]?.ports ?? []).map((p) => Number(p.published))));
    const overrides = { ...w.portOverrides };
    let moved = false;
    for (const [env, port] of Object.entries(ports)) {
      if (!published.has(port) || ours.has(port) || (await canBind(port))) continue;
      const holder = await portHolder(port);
      const taken = [...Object.values(ports), ...Object.values(overrides)];
      const next = nextFreeInBlock(w.slot, taken, Object.values(portOffsets(c)));
      if (!next) throw new Error(`Port ${port} is taken and the block has no free port left`);
      log(`port ${port} (${env}) is in use by ${holder?.process ?? 'another process'}${holder?.pid ? ` (pid ${holder.pid})` : ''}, not started by Treeyard; moving ${env} to ${next}`);
      overrides[env] = next;
      ports[env] = next;
      moved = true;
    }
    if (moved)
      await patchWorkspace(this.root, w.key, (x) => {
        x.portOverrides = overrides;
      });
    return moved;
  }

  async startStack(w0: WorkspaceRecord, log: Logger, opts: { skipImages?: boolean; force?: boolean } = {}): Promise<string[]> {
    const c = await this.trustedConfig(w0);
    const { compose: wanted } = this.servicesFor(
      c,
      w0.repos.map((r) => r.name),
      w0.runtimes,
      w0.optional,
    );
    if (!wanted.length && !this.servicesFor(c, w0.repos.map((r) => r.name), w0.runtimes, w0.optional).host.length) throw new Error(`${w0.key} has no services to start`);
    if (!opts.force) await this.assertCapacity(w0);
    if (!opts.skipImages && Object.keys(c.images ?? {}).length) await this.prepareImages(w0, c, log);
    let w = await this.record(w0.key);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (c.files?.length) await this.writeFiles(w, c, log);
      w = await this.record(w.key);
      const cfg = await this.checkStack(w, c, log);
      const services = C.withDependencies(
        cfg,
        wanted.length ? wanted : this.hostDeps(c, cfg, w),
      );
      if (await this.resolvePortConflicts(w, c, cfg, services, log)) {
        w = await this.record(w.key);
        continue;
      }
      const ref = this.stackRef(w, c);
      log(`docker compose up ${services.join(' ')}`);
      const r = await C.compose(ref, ['up', '-d', '--wait', '--wait-timeout', '600', ...services], { onLine: (l) => l.trim() && log(l), timeoutMs: 15 * 60_000 });
      if (r.code !== 0) {
        if (/address already in use|port is already allocated|bind: /i.test(r.stderr) && attempt < 2) {
          log('a port was taken at bind time; looking for a free one');
          await this.resolvePortConflicts(w, c, cfg, services, log);
          w = await this.record(w.key);
          continue;
        }
        throw new Error(`docker compose up failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-4).join(' ')}`);
      }
      const extra = (await C.ps(ref)).filter((x) => x.state === 'running' && !services.includes(x.service)).map((x) => x.service);
      if (extra.length) {
        log(`stopping services no longer selected: ${extra.join(', ')}`);
        await C.compose(ref, ['rm', '--stop', '--force', ...extra]);
      }
      await this.syncHosts(await this.record(w.key), c, log);
      await this.touch(w.key);
      for (const h of c.hooks?.postStart ?? []) await this.runStepOk(w, c, h, log);
      return services;
    }
    throw new Error('Could not find free ports for the stack');
  }

  /** Starts host-mode services that aren't running and stops the ones no longer set to run on the host. */
  async syncHosts(w: WorkspaceRecord, c: TreeyardConfig, log: Logger | ((l: string) => void)): Promise<void> {
    const { host } = this.servicesFor(c, w.repos.map((r) => r.name), w.runtimes, w.optional);
    const hosts = { ...(w.hosts ?? {}) };
    for (const [svc, proc] of Object.entries(hosts)) {
      if (host.includes(svc) && (await isOurs(proc))) continue;
      if (await stopHost(proc)) log(`stopped ${svc} on the host (pid ${proc.pid})`);
      delete hosts[svc];
    }
    const env = this.envFor(w, c);
    for (const svc of host) {
      if (hosts[svc]) continue;
      const sc = c.compose!.services![svc];
      const repo = sc.host!.repo ? w.repos.find((r) => r.name === sc.host!.repo) : null;
      const cwd = repo ? join(w.path, repo.path) : w.path;
      const extra = Object.fromEntries(Object.entries(sc.host!.env ?? {}).map(([k, v]) => [k, renderTemplate(v, env, `compose.services.${svc}.host.env.${k}`)]));
      const argv = sc.host!.run.map((a) => renderTemplate(a, env, `compose.services.${svc}.host.run`));
      for (const p of Object.keys(sc.ports ?? {}).map((e) => Number(env[e]))) if (p && !(await canBind(p))) throw new Error(`${svc} can't start on the host: port ${p} is in use`);
      const proc = await startHost(argv, cwd, { ...env, ...extra }, join(paths.logs(c.name, w.key), `${svc}.host.log`));
      log(`started ${svc} on the host: ${quote(argv)} (pid ${proc.pid})`);
      hosts[svc] = proc;
      await patchWorkspace(this.root, w.key, (x) => {
        x.hosts = { ...hosts };
      });
      const port = Number(env[sc.http ?? Object.keys(sc.ports ?? {})[0] ?? '']);
      if (port) {
        await waitForPort(proc, port);
        log(`${svc} answers on ${port}`);
      }
    }
    await patchWorkspace(this.root, w.key, (x) => {
      x.hosts = hosts;
    });
  }

  private async stopHosts(w: WorkspaceRecord, log?: (l: string) => void): Promise<void> {
    for (const [svc, proc] of Object.entries(w.hosts ?? {})) if (await stopHost(proc)) log?.(`stopped ${svc} on the host (pid ${proc.pid})`);
    await patchWorkspace(this.root, w.key, (x) => {
      x.hosts = {};
    }).catch(() => {});
  }

  /** Infrastructure a host-run service needs: everything its compose twin depends on. */
  private hostDeps(c: TreeyardConfig, cfg: C.ResolvedConfig, w: WorkspaceRecord): string[] {
    const { host } = this.servicesFor(c, w.repos.map((r) => r.name), w.runtimes, w.optional);
    return host.flatMap((h) => Object.keys(cfg.services[h]?.depends_on ?? {}));
  }

  async downStack(w: WorkspaceRecord, log: Logger): Promise<void> {
    await this.stopHosts(w, log);
    const c = (await this.configOf(w).catch(() => null))?.config ?? this.loaded?.config;
    if (!c?.compose) return;
    if (!(await which('docker'))) {
      log('docker isn’t installed, so this workspace has no containers or volumes to remove');
      return;
    }
    const ref = this.stackRef(w, c);
    const ov = C.overridePath(ref.name);
    if (!(await exists(ov))) await mkdir(dirname(ov), { recursive: true }).then(() => writeFile(ov, 'services: {}\n'));
    log(`docker compose down --volumes ${ref.name}`);
    const files = (await exists(w.path)) ? ref : { ...ref, files: [] };
    let r = await C.compose(files, ['down', '--volumes', '--remove-orphans', '--timeout', '20'], { onLine: (l) => l.trim() && log(l) });
    if (r.code !== 0) {
      log('compose files unavailable; removing by project label');
      r = await run(['docker', 'compose', '-p', ref.name, 'down', '--volumes', '--remove-orphans', '--timeout', '20']);
      if (r.code !== 0) throw new Error(`docker compose down failed: ${r.stderr.trim().split('\n').pop()}`);
    }
    for (const tag of Object.values(w.images)) if (tag.includes(`:${w.key.toLowerCase()}-`)) await run(['docker', 'image', 'rm', tag]);
    for (const v of await snapshotVolumes({ [LABEL.project]: c.name, [LABEL.key]: w.key, [SNAP_LABEL.kind]: 'workspace-snapshot' })) {
      await removeVolume(v.volume);
      log(`removed snapshot volume ${v.volume}`);
    }
  }

  /** Removes the images built only for this workspace (cache off); shared, hash-tagged images stay. */
  private async removeKeyImages(key: string, log: Logger): Promise<void> {
    const name = this.config.name;
    const r = await run(['docker', 'images', '--filter', `label=${LABEL.project}=${name}`, '--filter', `label=${LABEL.key}=${key}`, '--format', '{{.Repository}}:{{.Tag}}']).catch(() => null);
    for (const tag of r && r.code === 0 ? [...new Set(r.stdout.split('\n').filter(Boolean))] : []) {
      const rm = await run(['docker', 'image', 'rm', tag]);
      if (rm.code !== 0 && !/no such image/i.test(rm.stderr)) throw new Error(`Couldn’t remove image ${tag}: ${rm.stderr.trim()}`);
      log(`removed image ${tag}`);
    }
  }

  private async assertCapacity(w: WorkspaceRecord): Promise<void> {
    const c = this.config;
    const max = limits(c).maxRunning;
    const running = new Set((await C.ownedContainers()).filter((x) => x.state === 'running').map((x) => x.composeProject));
    running.delete(this.stackName(w.key));
    if (max > 0 && running.size >= max)
      throw new Error(`${running.size} stacks are already running (limit ${max}: ${[...running].join(', ')}). Stop one first, or pass --force`);
  }

  // ---------- add a repo later ----------

  async addRepo(key: string, choice: RepoChoice, progress?: Progress): Promise<WorkspaceRecord> {
    return holding(key, 'add-repo', async () => {
      const w = await this.readyRecord(key);
      if (w.repos.some((r) => r.name === choice.name)) throw new Error(`${key} already has ${choice.name}`);
      const rc = this.repoConf(choice.name);
      // Without its own checkout, git -C would run in the root repo and add a root worktree in the repo's folder.
      if (!(await this.repoAvailable(choice.name))) throw new Error(`${choice.name}: ${rc.path} has no checkout in the main project; run \`git submodule update --init ${rc.path}\` there first`);
      const cwd = join(this.root, rc.path);
      const base = choice.base || rc.base || this.config.base || 'main';
      const branch = G.normalizeBranch(choice.branch ?? (choice.detached ? '' : defaultBranch(key, w.autoKey || w.title === key ? undefined : w.title)));
      if (!choice.detached && G.branchError(branch)) throw new Error(G.branchError(branch));
      const log = await makeLogger(this.config.name, key, 'add-repo', progress);
      await G.fetch(cwd).catch((e) => log(`fetch failed: ${(e as Error).message}`));
      const plan = await G.planBranch(cwd, branch, base, !!choice.detached);
      if (plan.branch && (await G.checkedOutAt(cwd, plan.branch))) throw new Error(`${plan.branch} is already checked out; choose “detached”`);
      const target = join(w.path, rc.path);
      const newBranch = plan.mode === 'new' || plan.mode === 'tracking' ? plan.branch : null;
      const startAt = (await G.gitOk(cwd, ['rev-parse', `${plan.start}^{commit}`])).trim();
      progress?.({ type: 'plan', steps: [{ id: 'repo', label: `Add ${choice.name} worktree (${plan.describe})`, status: 'running' }] });
      try {
        await G.addWorktree(cwd, target, plan);
        const start = (await G.gitOk(target, ['rev-parse', 'HEAD'])).trim();
        const out = await patchWorkspace(this.root, key, (x) => {
          x.repos.push({ name: choice.name, path: rc.path, branch: plan.branch, base, detached: !!choice.detached, startCommit: start });
        });
        progress?.({ type: 'step', index: 0, id: 'repo', status: 'done' });
        progress?.({ type: 'done', ok: true, logFile: log.file });
        return out;
      } catch (e) {
        await G.forgetMissingWorktree(cwd, target).catch((x) => log(`couldn’t remove the worktree ${target}: ${(x as Error).message}`));
        if (newBranch && (await G.git(cwd, ['rev-parse', `refs/heads/${newBranch}`])).stdout.trim() === startAt) {
          await G.git(cwd, ['branch', '-D', newBranch]);
          log(`deleted branch ${newBranch}, which Treeyard created`);
        }
        const error = (e as Error).message;
        progress?.({ type: 'step', index: 0, id: 'repo', status: 'failed', error });
        progress?.({ type: 'done', ok: false, error, logFile: log.file });
        throw e;
      }
    });
  }

  // ---------- remove ----------

  async removePlan(key: string) {
    const w = await this.record(key);
    const dirty: Array<{ repo: string; changes: G.Change[] }> = [];
    const unpushedList: Array<{ repo: string; count: number }> = [];
    for (const r of [w.root, ...w.repos]) {
      const p = r.name === ROOT ? w.path : join(w.path, r.path);
      if (!(await exists(join(p, '.git')))) continue;
      const ch = await G.changes(p, r.name === ROOT ? this.ownFiles(w) : []);
      const detached = (await G.currentBranch(p)) === null;
      if (detached) {
        const lost = await G.unpushed(p, true);
        if (lost) ch.push({ code: '!', file: `${lost} commit${lost > 1 ? 's' : ''} on a detached HEAD that no branch or remote has; create a branch for them` });
      } else {
        const n = await G.unpushed(p).catch(() => 0);
        if (n) unpushedList.push({ repo: r.name, count: n });
      }
      if (r.name === ROOT) for (const x of await G.initialisedSubmoduleWork(p, w.repos.map((y) => y.path))) ch.push({ code: '!', file: `submodule ${x}` });
      if (ch.length) dirty.push({ repo: r.name, changes: ch });
    }
    const merged = await this.mergedState(w);
    const steps = this.removeSteps(w).map((s) => s.label);
    const volumes = await this.stackVolumes(w);
    return { key, title: w.title, path: w.path, stack: this.hasStackConfig(w) ? this.stackName(key) : null, volumes, dirty, unpushed: unpushedList, merged, steps };
  }

  private hasStackConfig(w: WorkspaceRecord): boolean {
    const c = this.loaded?.config;
    if (!c?.compose) return false;
    const s = this.servicesFor(c, w.repos.map((r) => r.name), w.runtimes, w.optional);
    return s.compose.length + s.host.length > 0;
  }

  private async stackVolumes(w: WorkspaceRecord): Promise<string[]> {
    return this.volumesOf(this.stackName(w.key));
  }

  private async volumesOf(stack: string): Promise<string[]> {
    const r = await run(['docker', 'volume', 'ls', '--filter', `label=com.docker.compose.project=${stack}`, '--format', '{{.Name}}']).catch(() => null);
    return r && r.code === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  }

  private removeSteps(w: WorkspaceRecord): Array<{ id: string; label: string }> {
    const s: Array<{ id: string; label: string }> = [];
    if (this.loaded?.config.hooks?.preRemove?.length) s.push({ id: 'preRemove', label: 'Run preRemove hooks' });
    if (this.hasStackConfig(w) || this.loaded?.config.compose) s.push({ id: 'stack', label: `Stop ${this.stackName(w.key)} and remove its volumes` });
    for (const r of w.repos) s.push({ id: `repo:${r.name}`, label: `Remove ${r.name} worktree` });
    s.push({ id: 'root', label: 'Remove root worktree' });
    s.push({ id: 'ports', label: w.slot ? `Free ports ${block(w.slot).lo}–${block(w.slot).hi}` : 'Unregister the workspace' });
    return s;
  }

  async remove(key: string, opts: { resume?: boolean } = {}, progress?: Progress): Promise<void> {
    return holding(key, 'remove', () => this.removeHeld(key, opts, progress));
  }

  private async removeHeld(key: string, opts: { resume?: boolean }, progress?: Progress): Promise<void> {
    const existing = await readJournal(this.config.name, key);
    let j: Journal;
    if (existing && existing.op === 'remove') j = await this.pendingJournal(key, 'remove');
    else if (existing && existing.op === 'create' && !opts.resume) {
      const w = await this.record(key);
      if (w.status === 'creating' && journalAlive(existing)) throw new Error(`${key} is still being created by process ${existing.pid}`);
      await this.assertClean(key);
      j = newJournal('remove', this.config.name, key, this.removeSteps(w));
    } else {
      if (opts.resume) throw new Error(`Nothing to resume: ${key} has no unfinished removal`);
      const w = await this.record(key);
      await this.assertClean(key);
      j = newJournal('remove', this.config.name, key, this.removeSteps(w));
    }
    await saveJournal(j);
    await patchWorkspace(this.root, key, (w) => {
      w.status = 'removing';
    });
    const log = await makeLogger(this.config.name, key, 'remove', progress);
    try {
      await runSteps(j, this.removeDefs(j), { key }, log, progress);
      await clearJournal(this.config.name, key);
      progress?.({ type: 'done', ok: true, logFile: log.file });
      await rm(paths.logs(this.config.name, key), { recursive: true, force: true });
    } catch (e) {
      progress?.({ type: 'done', ok: false, error: (e as Error).message, logFile: log.file });
      throw e;
    }
  }

  /** Refuses before any step runs, so `down --volumes` never happens for a removal that later steps would stop. */
  private async assertClean(key: string): Promise<void> {
    const plan = await this.removePlan(key);
    if (plan.dirty.length)
      throw new Error(
        `Can’t remove ${key}: uncommitted changes. Commit, stash or discard them first (submodule pointers in the root are ignored):\n${plan.dirty.flatMap((d) => d.changes.map((c) => `  ${c.code} ${d.repo === ROOT ? '' : d.repo + '/'}${c.file}`)).join('\n')}`,
      );
  }

  private async prepareRootRemoval(w: WorkspaceRecord, log: Logger): Promise<void> {
    for (const f of this.ownFiles(w)) await rm(join(w.path, f), { force: true });
    for (const sp of await G.submodulePaths(w.path)) {
      const p = join(w.path, sp);
      if (!(await exists(p))) {
        await mkdir(p, { recursive: true });
        log(`restored the empty submodule folder ${sp}`);
      }
    }
  }

  private async removeWorktree(mainCwd: string, path: string, log: Logger, isRoot: boolean): Promise<void> {
    const r = await G.git(mainCwd, ['worktree', 'remove', path]);
    if (r.code === 0) {
      log(`removed worktree ${path}`);
      return;
    }
    if (isRoot && /containing submodules/.test(r.stderr)) {
      log('git refused: the root has submodules initialised inside it; checking them before deleting the folder');
      const work = await G.initialisedSubmoduleWork(path);
      if (work.length) throw new Error(`Submodules initialised inside the root hold work that would be lost: ${work.join('; ')}. Commit and push it, or remove those submodules' changes first`);
      await rm(path, { recursive: true, force: true });
      await G.forgetMissingWorktree(mainCwd, path);
      log(`deleted ${path} after checks and dropped its worktree record`);
      return;
    }
    throw new Error(`git refused: ${r.stderr.trim()}`);
  }

  private removeDefs(j: Journal): StepDef<{ key: string }>[] {
    const self = this;
    const rec = (k: string) => self.record(k);
    return [
      {
        id: 'preRemove',
        label: '',
        run: async (ctx, log) => {
          const w = await rec(ctx.key);
          const c = await self.trustedConfig(w).catch(() => null);
          if (!c) return log('skipped preRemove hooks: they aren’t trusted');
          for (const h of c.hooks?.preRemove ?? []) {
            const r = await self.runStep(w, c, h, log).catch((e: Error) => ({ code: 1, stdout: '', stderr: e.message }));
            if (r.code !== 0) log(`preRemove hook failed (continuing): ${r.stderr.trim().split('\n').pop()}`);
          }
        },
      },
      {
        id: 'stack',
        label: '',
        run: async (ctx, log) => self.downStack(await rec(ctx.key), log),
      },
      ...Project.repoSteps(j).map(
        (name): StepDef<{ key: string }> => ({
          id: `repo:${name}`,
          label: '',
          run: async (ctx, log) => {
            const w = await rec(ctx.key);
            const r = w.repos.find((x) => x.name === name);
            if (!r) return;
            const mainCwd = join(self.root, r.path);
            const p = join(w.path, r.path);
            if (!(await exists(join(p, '.git')))) {
              await G.forgetMissingWorktree(mainCwd, p);
              log(`${p} is already gone`);
              return;
            }
            const dirty = await G.changes(p);
            if (dirty.length) throw new Error(`${name} has uncommitted changes: ${dirty.map((d) => d.file).slice(0, 8).join(', ')}`);
            if ((await G.currentBranch(p)) === null && (await G.unpushed(p, true))) throw new Error(`${name} has commits on a detached HEAD that no branch or remote has; create a branch for them first`);
            await self.removeWorktree(mainCwd, p, log, false);
          },
        }),
      ),
      {
        id: 'root',
        label: '',
        run: async (ctx, log) => {
          const w = await rec(ctx.key);
          if (!(await exists(w.path))) {
            await G.forgetMissingWorktree(self.root, w.path);
            log(`${w.path} is already gone`);
            return;
          }
          const dirty = await G.changes(w.path, self.ownFiles(w));
          if (dirty.length) throw new Error(`The root has uncommitted changes: ${dirty.map((d) => d.file).slice(0, 8).join(', ')}`);
          if ((await G.currentBranch(w.path)) === null && (await G.unpushed(w.path, true))) throw new Error('The root has commits on a detached HEAD that no branch or remote has; create a branch for them first');
          await self.prepareRootRemoval(w, log);
          await self.removeWorktree(self.root, w.path, log, true);
          const parent = dirname(w.path);
          if ((await readdir(parent).catch(() => ['x'])).length === 0) await rm(parent, { recursive: true, force: true });
        },
      },
      {
        id: 'ports',
        label: '',
        run: async (ctx) => {
          await dropWorkspace(self.root, ctx.key);
          await rm(paths.stack(self.stackName(ctx.key)), { recursive: true, force: true });
        },
      },
    ];
  }

  // ---------- stack commands ----------

  async start(key: string, opts: { cache?: boolean; force?: boolean } = {}, onLine?: (l: string) => void): Promise<string[]> {
    return holding(key, 'start', async () => {
      let w = await this.readyRecord(key);
      await this.assertTrusted(w);
      if (opts.cache !== undefined && opts.cache !== w.cache)
        w = await patchWorkspace(this.root, key, (x) => {
          x.cache = opts.cache!;
        });
      const log = await makeLogger(this.config.name, key, 'start', onLine ? (e) => e.type === 'log' && onLine(e.line) : undefined);
      return this.startStack(w, log, { force: opts.force });
    });
  }

  async stop(key: string, onLine?: (l: string) => void): Promise<void> {
    return holding(key, 'stop', async () => {
      const w = await this.readyRecord(key);
      const c = (await this.configOf(w, false)).config;
      const ref = this.stackRef(w, c);
      await this.stopHosts(w, onLine);
      const r = await C.compose(ref, ['stop'], { onLine: onLine ? (l) => onLine(l) : undefined });
      if (r.code !== 0) throw new Error(`docker compose stop failed: ${r.stderr.trim().split('\n').pop()}`);
    });
  }

  async touch(key: string): Promise<void> {
    await patchWorkspace(this.root, key, (w) => {
      w.lastActivity = new Date().toISOString();
    }).catch(() => {});
  }

  /** Runs a command spec: in a service with `docker compose exec`, or on the host in the repo's worktree. */
  async runSpec(w: WorkspaceRecord, c: TreeyardConfig, s: RunSpec, log: Logger | ((l: string) => void), extraArgs: string[] = [], signal?: AbortSignal): Promise<RunResult> {
    const env = { ...this.envFor(w, c), ...s.env };
    // {{VAR}} in arguments is filled from the workspace environment, since no shell expands $VAR.
    const argv = [...s.run.map((a, i) => renderTemplate(a, env, `argument ${i + 1} of ${s.run[0]}`)), ...extraArgs];
    const onLine = (l: string) => log(l);
    if (s.service) {
      if (!this.serviceActive(w, c, s.service)) return { code: 0, stdout: '', stderr: `skipped: ${s.service} doesn't run in Docker in this workspace` };
      const ref = this.stackRef(w, c);
      const envArgs = Object.entries(s.env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
      log(`$ docker compose exec ${s.service} ${quote(argv)}`);
      if (!signal) return C.compose(ref, ['exec', '-T', ...envArgs, s.service, ...argv], { onLine });
      // Killing the docker client leaves the process running in the container, so record its pid and signal it on cancel.
      const pidFile = `/tmp/.treeyard-${randomBytes(6).toString('hex')}.pid`;
      const wrapped = ['sh', '-c', 'echo $$ > "$0"; exec "$@"', pidFile, ...argv];
      const svc = s.service;
      const onAbort = () => {
        void C.compose(ref, ['exec', '-T', svc, 'sh', '-c', 'kill -TERM "$(cat "$0")" 2>/dev/null; rm -f "$0"', pidFile]);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const r = await C.compose(ref, ['exec', '-T', ...envArgs, s.service, ...wrapped], { onLine });
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) return { ...r, code: r.code || 130 };
      await C.compose(ref, ['exec', '-T', s.service, 'rm', '-f', pidFile]);
      return r;
    }
    const repo = s.repo ? w.repos.find((r) => r.name === s.repo) : null;
    if (s.repo && !repo) return { code: 0, stdout: '', stderr: `skipped: ${s.repo} isn't in this workspace` };
    const cwd = repo ? join(w.path, repo.path) : w.path;
    log(`$ ${quote(argv)}${repo ? `  (in ${repo.name})` : ''}`);
    return run(argv, { cwd, env, onLine, signal });
  }

  /** Expands a step (inline or a command name) into the commands it runs, in order. */
  expandStep(c: TreeyardConfig, step: Step, seen: string[] = []): RunSpec[] {
    if (typeof step !== 'string') return [step];
    const def = c.commands?.[step];
    if (!def) throw new Error(`Unknown command "${step}"; commands in treeyard.config.ts: ${Object.keys(c.commands ?? {}).join(', ') || 'none'}`);
    if (seen.includes(step)) throw new Error(`Command "${step}" refers to itself`);
    return (commandSteps(def) ?? []).flatMap((x) => this.expandStep(c, x, [...seen, step]));
  }

  /** Runs a step's commands in order and stops at the first failure; extra arguments go to the last command. */
  async runStep(w: WorkspaceRecord, c: TreeyardConfig, step: Step, log: Logger | ((l: string) => void), extraArgs: string[] = [], signal?: AbortSignal, defaults: Partial<RunSpec> = {}): Promise<RunResult> {
    const specs = this.expandStep(c, step).map((x) => (typeof step === 'string' ? x : { ...defaults, ...x }));
    let last: RunResult = { code: 0, stdout: '', stderr: '' };
    let out = '';
    for (const [i, spec] of specs.entries()) {
      if (signal?.aborted) return { ...last, code: last.code || 130 };
      last = await this.runSpec(w, c, spec, log, i === specs.length - 1 ? extraArgs : [], signal);
      if (last.code === 0 && last.stderr.startsWith('skipped:')) log(last.stderr);
      out += last.stdout;
      if (last.code !== 0) break;
    }
    return { ...last, stdout: out };
  }

  async runStepOk(w: WorkspaceRecord, c: TreeyardConfig, step: Step, log: Logger | ((l: string) => void)): Promise<void> {
    const r = await this.runStep(w, c, step, log);
    if (r.code !== 0) throw new Error(`${typeof step === 'string' ? step : quote(step.run)} exited with ${r.code}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  }

  /** Whether a compose service runs in this workspace's stack (app services by repo, optional ones by choice, infrastructure when any app runs). */
  serviceActive(w: WorkspaceRecord, c: TreeyardConfig, service: string): boolean {
    const sv = this.servicesFor(c, w.repos.map((r) => r.name), w.runtimes, w.optional);
    if (sv.compose.includes(service)) return true;
    const sc = c.compose?.services?.[service];
    if (!sc || sc.optional) return false;
    const isApp = Object.values(c.repos ?? {}).some((r) => r.services?.includes(service));
    return !isApp && sv.compose.length + sv.host.length > 0;
  }

  /** Why a command can't run in this workspace, or null when it can. */
  commandBlocker(w: WorkspaceRecord, c: TreeyardConfig, name: string): string | null {
    let specs: RunSpec[];
    try {
      specs = this.expandStep(c, name);
    } catch (e) {
      return (e as Error).message;
    }
    for (const s of specs) {
      if (s.service && !this.serviceActive(w, c, s.service)) return `runs in ${s.service}, which isn't part of this workspace`;
      if (s.repo && !w.repos.some((r) => r.name === s.repo)) return `runs in ${s.repo}, which isn't part of this workspace`;
    }
    return null;
  }

  /** Every named command with what it runs and whether it can run in this workspace. */
  async commandsOf(key: string): Promise<CommandInfo[]> {
    const w = await this.record(key);
    const c = (await this.configOf(w, false)).config;
    const ty = await this.ty();
    return Object.entries(c.commands ?? {}).map(([name, def]) => {
      const blocker = this.commandBlocker(w, c, name);
      let steps: string[] = [];
      try {
        steps = this.expandStep(c, name).map((x) => `${x.service ? `[${x.service}] ` : x.repo ? `[${x.repo}] ` : ''}${quote(x.run)}`);
      } catch {}
      return { name, description: commandDescription(def), steps, available: !blocker, reason: blocker ?? undefined, command: `${ty} run ${w.key} ${name}` };
    });
  }

  /** Runs a named command from `commands`; `test` also records the result, like `ty test`. */
  async runCommand(key: string, name: string, args: string[], onLine: (l: string) => void, signal?: AbortSignal): Promise<{ ok: boolean; code: number; summary?: string }> {
    if (name === 'test') return this.test(key, args.join(' '), onLine, signal, args);
    return holding(key, name, async () => {
      const w = await this.readyRecord(key);
      const c = await this.trustedConfig(w);
      if (!c.commands?.[name]) throw new Error(`No command "${name}" in treeyard.config.ts; commands: ${Object.keys(c.commands ?? {}).join(', ') || 'none'}`);
      const blocker = this.commandBlocker(w, c, name);
      if (blocker) throw new Error(`${name} ${blocker}`);
      const r = await this.runStep(w, c, name, onLine, args, signal);
      await this.touch(key);
      return { ok: r.code === 0 && !signal?.aborted, code: r.code };
    });
  }

  async test(key: string, pattern: string, onLine: (l: string) => void, signal?: AbortSignal, args?: string[]): Promise<{ ok: boolean; code: number; summary: string }> {
    claim(key, 'test');
    try {
      const w = await this.readyRecord(key);
      const c = await this.trustedConfig(w);
      if (!c.commands?.test) throw new Error('No test command in treeyard.config.ts (set `commands: { test: { run: [...] } }`)');
      const blocker = this.commandBlocker(w, c, 'test');
      if (blocker) throw new Error(`Tests ${blocker}; add its repo with ty add-repo`);
      const lines: string[] = [];
      const r = await this.runStep(
        w,
        c,
        'test',
        (l) => {
          lines.push(l);
          if (lines.length > LAST_TEST_LINES) lines.shift();
          onLine(l);
        },
        args ?? (pattern ? [pattern] : []),
        signal,
      );
      const cancelled = signal?.aborted ?? false;
      const summary = cancelled ? 'cancelled' : summarizeTests(r.stdout + '\n' + r.stderr, r.code === 0);
      if (!cancelled) {
        const dir = paths.logs(this.config.name, key);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'last-test.log'), lines.join('\n') + '\n');
      }
      if (!cancelled)
        await patchWorkspace(this.root, key, (x) => {
          x.lastTest = { pattern, ok: r.code === 0, summary, at: new Date().toISOString() };
          x.lastActivity = new Date().toISOString();
        });
      return { ok: r.code === 0 && !cancelled, code: r.code, summary };
    } finally {
      busyOps.delete(key);
    }
  }

  /** The output of the last finished test run, as the UI's Tests tab shows it. */
  async lastTestOutput(key: string): Promise<string[]> {
    const text = await readFile(join(paths.logs(this.config.name, key), 'last-test.log'), 'utf8').catch(() => '');
    return text ? text.replace(/\n$/, '').split('\n') : [];
  }

  async check(key: string, onLine: (l: string) => void, signal?: AbortSignal): Promise<{ ok: boolean; results: Array<{ repo: string; name: string; ok: boolean; ms: number }> }> {
    claim(key, 'check');
    try {
      const w = await this.readyRecord(key);
      const c = await this.trustedConfig(w);
      const results: Array<{ repo: string; name: string; ok: boolean; ms: number }> = [];
      if (c.compose) {
        const t0 = Date.now();
        try {
          const log = Object.assign((l: string) => onLine(`  ${l}`), { file: '' }) as Logger;
          await this.checkStack(w, c, log);
          results.push({ repo: ROOT, name: 'compose config check', ok: true, ms: Date.now() - t0 });
          onLine(`root · compose config check  ✓`);
        } catch (e) {
          results.push({ repo: ROOT, name: 'compose config check', ok: false, ms: Date.now() - t0 });
          onLine(`root · compose config check  ✕ ${(e as Error).message}`);
        }
      }
      const groups: Array<[string, Record<string, Step>]> = [[ROOT, c.checks ?? {}], ...w.repos.map((r): [string, Record<string, Step>] => [r.name, c.repos?.[r.name]?.checks ?? {}])];
      for (const [repo, checks] of groups) {
        for (const [name, step] of Object.entries(checks)) {
          if (signal?.aborted) break;
          const t0 = Date.now();
          const r = await this.runStep(w, c, step, (l) => onLine(`  ${l}`), [], signal, repo === ROOT ? {} : { repo });
          const ok = r.code === 0;
          results.push({ repo, name, ok, ms: Date.now() - t0 });
          onLine(`${repo} · ${name}  ${ok ? '✓' : '✕'}  ${Math.round((Date.now() - t0) / 1000)} s`);
        }
      }
      await this.touch(key);
      return { ok: results.every((r) => r.ok) && !signal?.aborted, results };
    } finally {
      busyOps.delete(key);
    }
  }

  /**
   * Resets the test data: restores the cached snapshot of the seeded data when its inputs still match
   * ("reset to seed"), otherwise runs the seed command and saves a snapshot for next time.
   */
  async seed(key: string, onLine: (l: string) => void, opts: { fresh?: boolean } = {}): Promise<'restored' | 'seeded'> {
    claim(key, 'seed');
    try {
      const w = await this.readyRecord(key);
      const c = await this.trustedConfig(w);
      if (!c.commands?.seed && !this.activeSnapshots(w, c).length) throw new Error('No seed command in treeyard.config.ts (set `commands: { seed: … }`)');
      if (!opts.fresh && w.cache && this.activeSnapshots(w, c).length) {
        await this.restoreShared(w, c, onLine, true);
        const after = await this.record(key);
        if (this.activeSnapshots(after, c).every((n) => after.snapshots?.[n]?.restored)) return 'restored';
      }
      if (c.commands?.seed) await this.runStepOk(w, c, 'seed', onLine);
      if (w.cache) await this.saveShared(await this.record(key), c, onLine);
      return 'seeded';
    } finally {
      busyOps.delete(key);
    }
  }

  // ---------- snapshots ----------

  /** Snapshots whose service runs in this workspace. */
  activeSnapshots(w: WorkspaceRecord, c: TreeyardConfig): string[] {
    return Object.entries(c.snapshots ?? {})
      .filter(([, s]) => this.serviceActive(w, c, s.service))
      .map(([n]) => n);
  }

  private async snapshotKeyOf(w: WorkspaceRecord, c: TreeyardConfig, name: string): Promise<string> {
    const snap = c.snapshots![name];
    const cfg = await C.resolvedConfig(this.stackRef(w, c));
    const seedName = snap.after ?? 'seed';
    const seed = c.commands?.[seedName] ? this.expandStep(c, seedName) : null;
    return snapshotKey(w.path, { image: cfg.services[snap.service]?.image ?? snap.service, inputs: snap.inputs ?? [], seed });
  }

  private stackVolume(w: WorkspaceRecord, volume: string): string {
    return `${this.stackName(w.key)}_${volume}`;
  }

  /** Restores each active snapshot whose key matches into the stack's volume; with `running`, stops and restarts its service. */
  async restoreShared(w: WorkspaceRecord, c: TreeyardConfig, log: Logger | ((l: string) => void), running: boolean): Promise<void> {
    const ref = this.stackRef(w, c);
    const state: NonNullable<WorkspaceRecord['snapshots']> = {};
    for (const name of this.activeSnapshots(w, c)) {
      const snap = c.snapshots![name];
      const key = await this.snapshotKeyOf(w, c, name);
      const from = sharedSnapshotVolume(c.name, name, key);
      if (!w.cache || !(await volumeExists(from))) {
        log(`no cached ${name} snapshot for key ${key}; it will be seeded`);
        state[name] = { key, restored: false };
        continue;
      }
      const to = this.stackVolume(w, snap.volume);
      if (running) await C.composeOk(ref, ['stop', snap.service]);
      if (!(await volumeExists(to)))
        await createVolume(to, { 'com.docker.compose.project': ref.name, 'com.docker.compose.volume': snap.volume, [LABEL.owned]: 'true', [LABEL.project]: c.name, [LABEL.key]: w.key, [LABEL.root]: w.path });
      await copyVolume(from, to);
      if (running) await C.composeOk(ref, ['up', '-d', '--wait', snap.service]);
      log(`restored ${name} from snapshot ${key}`);
      state[name] = { key, restored: true };
    }
    await patchWorkspace(this.root, w.key, (x) => {
      x.snapshots = { ...x.snapshots, ...state };
    });
  }

  /** Saves the seeded data of each active snapshot that wasn't restored, so the next stack with the same inputs reuses it. */
  async saveShared(w: WorkspaceRecord, c: TreeyardConfig, log: Logger | ((l: string) => void)): Promise<void> {
    if (!w.cache) return;
    const ref = this.stackRef(w, c);
    for (const name of this.activeSnapshots(w, c)) {
      const snap = c.snapshots![name];
      const key = w.snapshots?.[name]?.key ?? (await this.snapshotKeyOf(w, c, name));
      const to = sharedSnapshotVolume(c.name, name, key);
      if (await volumeExists(to)) continue;
      log(`saving ${name} snapshot ${key}`);
      await C.composeOk(ref, ['stop', snap.service]);
      try {
        await createVolume(to, { [LABEL.owned]: 'true', [LABEL.project]: c.name, [SNAP_LABEL.kind]: 'snapshot', [SNAP_LABEL.name]: name, [SNAP_LABEL.key]: key, [SNAP_LABEL.created]: new Date().toISOString() });
        await copyVolume(this.stackVolume(w, snap.volume), to);
      } catch (e) {
        await removeVolume(to).catch(() => {});
        throw e;
      } finally {
        await C.composeOk(ref, ['up', '-d', '--wait', snap.service]);
      }
      await patchWorkspace(this.root, w.key, (x) => {
        x.snapshots = { ...x.snapshots, [name]: { key, restored: false } };
      });
    }
  }

  /** The image and snapshot keys this stack runs now and the ones its next start would use, so changed inputs show. */
  async cacheKeys(key: string): Promise<Array<{ kind: 'image' | 'snapshot'; name: string; current: string | null; next: string | null }>> {
    const w = await this.record(key);
    const c = (await this.configOf(w, false)).config;
    const out: Array<{ kind: 'image' | 'snapshot'; name: string; current: string | null; next: string | null }> = [];
    const quiet = Object.assign(() => {}, { file: '' }) as Logger;
    for (const [name, img] of Object.entries(c.images ?? {})) {
      if (!(await exists(join(w.path, img.dockerfile)))) continue;
      const hash = await imageHash(w.path, img, quiet).catch(() => null);
      out.push({ kind: 'image', name, current: w.images[name]?.split(':')[1]?.split('-').pop() ?? null, next: hash });
    }
    for (const name of this.activeSnapshots(w, c)) out.push({ kind: 'snapshot', name, current: w.snapshots?.[name]?.key ?? null, next: await this.snapshotKeyOf(w, c, name).catch(() => null) });
    return out;
  }

  /** Saves every volume of the stack under a name, pausing the stack while it copies. */
  async saveSnapshot(key: string, name: string, onLine: (l: string) => void = () => {}): Promise<void> {
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Error('Use a lowercase snapshot name of letters, digits and dashes');
    claim(key, 'snapshot');
    try {
      const w = await this.readyRecord(key);
      const c = await this.trustedConfig(w);
      const ref = this.stackRef(w, c);
      const vols = await this.stackVolumes(w);
      if (!vols.length) throw new Error(`${key} has no volumes to snapshot; start its stack first`);
      const wasRunning = (await C.ps(ref)).filter((x) => x.state === 'running').map((x) => x.service);
      await C.composeOk(ref, ['stop']);
      try {
        for (const v of vols) {
          const short = v.slice(ref.name.length + 1);
          const to = workspaceSnapshotVolume(ref.name, name, short);
          if (await volumeExists(to)) await removeVolume(to);
          await createVolume(to, { [LABEL.owned]: 'true', [LABEL.project]: c.name, [LABEL.key]: w.key, [SNAP_LABEL.kind]: 'workspace-snapshot', [SNAP_LABEL.name]: name, [SNAP_LABEL.volume]: short, [SNAP_LABEL.created]: new Date().toISOString() });
          await copyVolume(v, to);
          onLine(`saved ${short}`);
        }
      } finally {
        if (wasRunning.length) await C.composeOk(ref, ['up', '-d', '--wait', ...wasRunning]);
      }
    } finally {
      busyOps.delete(key);
    }
  }

  async listSnapshots(key: string): Promise<Array<{ name: string; volumes: string[]; created: string }>> {
    const w = await this.record(key);
    const vols = await snapshotVolumes({ [LABEL.project]: this.config.name, [LABEL.key]: w.key, [SNAP_LABEL.kind]: 'workspace-snapshot' });
    const by = new Map<string, { name: string; volumes: string[]; created: string }>();
    for (const v of vols) {
      const e = by.get(v.name) ?? { name: v.name, volumes: [], created: v.created };
      e.volumes.push(v.sourceVolume ?? v.volume);
      by.set(v.name, e);
    }
    return [...by.values()].sort((a, b) => a.created.localeCompare(b.created));
  }

  async restoreSnapshot(key: string, name: string, onLine: (l: string) => void = () => {}): Promise<void> {
    claim(key, 'restore');
    try {
      const w = await this.readyRecord(key);
      const c = await this.trustedConfig(w);
      const ref = this.stackRef(w, c);
      const vols = (await snapshotVolumes({ [LABEL.project]: c.name, [LABEL.key]: w.key, [SNAP_LABEL.kind]: 'workspace-snapshot', [SNAP_LABEL.name]: name })).filter((v) => v.name === name);
      if (!vols.length) throw new Error(`${key} has no snapshot "${name}"`);
      const wasRunning = (await C.ps(ref)).filter((x) => x.state === 'running').map((x) => x.service);
      await C.composeOk(ref, ['stop']);
      try {
        for (const v of vols) {
          const to = this.stackVolume(w, v.sourceVolume!);
          if (!(await volumeExists(to)))
            await createVolume(to, { 'com.docker.compose.project': ref.name, 'com.docker.compose.volume': v.sourceVolume!, [LABEL.owned]: 'true', [LABEL.project]: c.name, [LABEL.key]: w.key, [LABEL.root]: w.path });
          await copyVolume(v.volume, to);
          onLine(`restored ${v.sourceVolume}`);
        }
      } finally {
        if (wasRunning.length) await C.composeOk(ref, ['up', '-d', '--wait', ...wasRunning]);
      }
    } finally {
      busyOps.delete(key);
    }
  }

  async removeSnapshot(key: string, name: string): Promise<void> {
    return holding(key, 'snapshot', async () => {
      const w = await this.readyRecord(key);
      const vols = (await snapshotVolumes({ [LABEL.project]: this.config.name, [LABEL.key]: w.key, [SNAP_LABEL.kind]: 'workspace-snapshot' })).filter((v) => v.name === name);
      if (!vols.length) throw new Error(`${key} has no snapshot "${name}"`);
      for (const v of vols) await removeVolume(v.volume);
    });
  }

  async logs(key: string, service: string | undefined, opts: { follow?: boolean; tail?: number }, onLine: (l: string) => void, signal?: AbortSignal): Promise<number> {
    const w = await this.record(key);
    const c = (await this.configOf(w, false)).config;
    const proc = service ? w.hosts?.[service] : undefined;
    if (proc) {
      await tailFile(proc.log, opts, onLine, signal);
      return 0;
    }
    const args = ['logs', '--no-color', '--timestamps', '--tail', String(opts.tail ?? 200)];
    if (opts.follow) args.push('--follow');
    if (service) args.push(service);
    const r = await C.compose(this.stackRef(w, c), args, { onLine, signal });
    return r.code;
  }

  async setRuntime(key: string, service: string, runtime: Runtime): Promise<WorkspaceRecord> {
    const w = await this.readyRecord(key);
    const c = (await this.configOf(w, false)).config;
    const s = c.compose?.services?.[service];
    if (!s) throw new Error(`Unknown service "${service}"`);
    if (runtime === 'host' && !s.host) throw new Error(`${service} has no host command in treeyard.config.ts, so it can only run in Docker`);
    return patchWorkspace(this.root, key, (x) => {
      if (s.optional) {
        x.optional = x.optional.filter((o) => o !== service);
        if (runtime !== 'off') x.optional.push(service);
      }
      if (runtime === 'docker') delete x.runtimes[service];
      else x.runtimes[service] = runtime;
    });
  }

  /** A repo can join a workspace only when its main checkout exists (an initialised submodule or nested repo). */
  async repoAvailable(name: string): Promise<boolean> {
    const cwd = join(this.root, this.repoConf(name).path);
    if (!(await G.isGitRepo(cwd))) return false;
    const top = await G.git(cwd, ['rev-parse', '--show-toplevel']);
    return top.code === 0 && top.stdout.trim() === realpathSync(cwd);
  }

  /** Moves one of the workspace's host ports to another free port in its block. */
  async setPort(key: string, env: string, port: number): Promise<WorkspaceRecord> {
    const w = await this.readyRecord(key);
    const c = (await this.configOf(w, false)).config;
    const offsets = portOffsets(c);
    if (!(env in offsets)) throw new Error(`Unknown port "${env}"; ports: ${Object.keys(offsets).join(', ')}`);
    if (!w.slot) throw new Error(`${key} is internal only and has no host ports`);
    const b = block(w.slot);
    if (!Number.isInteger(port) || port < b.lo || port > b.hi) throw new Error(`Pick a port in this workspace’s block, ${b.lo}–${b.hi}`);
    const current = assignPorts(w.slot, offsets, w.portOverrides);
    const other = Object.entries(current).find(([k, v]) => v === port && k !== env);
    if (other) throw new Error(`:${port} is already used by ${other[0]}`);
    if (current[env] !== port && !(await canBind(port))) {
      const h = await portHolder(port);
      throw new Error(`:${port} is in use by ${h?.process ?? 'another process'}${h?.pid ? ` (pid ${h.pid})` : ''}`);
    }
    return patchWorkspace(this.root, key, (x) => {
      if (port === b.lo + offsets[env]) delete x.portOverrides[env];
      else x.portOverrides[env] = port;
    });
  }

  async setCache(key: string, cache: boolean): Promise<WorkspaceRecord> {
    await this.readyRecord(key);
    return patchWorkspace(this.root, key, (x) => {
      x.cache = cache;
    });
  }

  /** Bases worth offering: the configured one plus common long-lived branches that exist on origin. */
  async bases(repo: string): Promise<string[]> {
    const cwd = repo === ROOT ? this.root : join(this.root, this.repoConf(repo).path);
    const def = repo === ROOT ? (this.config.base ?? 'main') : (this.repoConf(repo).base ?? this.config.base ?? 'main');
    const r = await G.git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin', 'refs/heads']);
    const names = new Set(r.stdout.split('\n').map((x) => x.replace(/^origin\//, '')).filter(Boolean));
    const common = [...names].filter((n) => /^(main|master|develop|development|dev|staging|release(\/.*)?|next)$/.test(n));
    return [def, ...common.filter((n) => n !== def).sort()];
  }

  async fetch(key: string): Promise<Array<{ repo: string; behind: number; base: string }>> {
    const w = await this.record(key);
    const out: Array<{ repo: string; behind: number; base: string }> = [];
    for (const r of [w.root, ...w.repos]) {
      const main = r.name === ROOT ? this.root : join(this.root, r.path);
      await G.fetch(main);
      const p = r.name === ROOT ? w.path : join(w.path, r.path);
      const base = await G.resolveBase(main, r.base).catch(() => r.base);
      const ab = await G.aheadBehind(p, base);
      out.push({ repo: r.name, behind: ab?.behind ?? 0, base });
    }
    return out;
  }

  // ---------- status ----------

  async mergedState(w: WorkspaceRecord): Promise<boolean> {
    const branches = [w.root, ...w.repos].filter((r) => r.branch && !r.detached);
    if (!branches.length) return false;
    for (const r of branches) {
      const main = r.name === ROOT ? this.root : join(this.root, r.path);
      if (!(await G.mergedOrGone(main, r.branch!, r.base, r.startCommit))) return false;
    }
    return true;
  }

  async status(key: string, opts: { git?: boolean } = { git: true }): Promise<WorkspaceStatus> {
    const w = await this.record(key);
    return this.statusOf(w, opts, await this.stackStates());
  }

  async list(opts: { git?: boolean } = {}): Promise<WorkspaceStatus[]> {
    const states = await this.stackStates();
    const recs = await this.records();
    return Promise.all(recs.map((w) => this.statusOf(w, opts, states)));
  }

  /** Compose state of every Treeyard stack, from one docker call. */
  async stackStates(): Promise<Map<string, C.OwnedContainer[]>> {
    const m = new Map<string, C.OwnedContainer[]>();
    for (const c of await C.ownedContainers()) {
      const a = m.get(c.composeProject) ?? [];
      a.push(c);
      m.set(c.composeProject, a);
    }
    return m;
  }

  async statusOf(w: WorkspaceRecord, opts: { git?: boolean }, states: Map<string, C.OwnedContainer[]>): Promise<WorkspaceStatus> {
    const c = (this.loaded && (await this.configOf(w, false).catch(() => this.loaded)))?.config ?? this.loaded?.config;
    const name = c ? C.stackName(c.name, w.key) : '';
    const containers = states.get(name) ?? [];
    const sv = c ? this.servicesFor(c, w.repos.map((r) => r.name), w.runtimes, w.optional) : { compose: [], host: [] };
    const hasStack = sv.compose.length + sv.host.length > 0;
    const j = await readJournal(c?.name ?? this.name, w.key);
    const hostAlive: Record<string, boolean> = {};
    for (const [svc, proc] of Object.entries(w.hosts ?? {})) hostAlive[svc] = await isOurs(proc);
    let state: WorkspaceState = !hasStack ? 'none' : containers.some((x) => x.state === 'running') || Object.values(hostAlive).some(Boolean) ? 'running' : 'stopped';
    if (busyOps.has(w.key) || (j && Project.heldElsewhere(j))) state = 'busy';
    if (w.status === 'creating' || w.status === 'failed' || w.status === 'removing') {
      if (!(j && journalAlive(j) && j.steps.some((s) => s.status === 'running')) && !busyOps.has(w.key)) state = w.status === 'creating' ? 'failed' : w.status;
      else state = 'busy';
    }
    const repoStatus = async (r: RepoRecord): Promise<RepoStatus> => {
      const p = r.name === ROOT ? w.path : join(w.path, r.path);
      const out: RepoStatus = { ...r, changes: [], unpushed: 0 };
      if (!opts.git || !(await exists(p))) return out;
      const main = r.name === ROOT ? this.root : join(this.root, r.path);
      out.baseRef = await G.resolveBase(main, r.base).catch(() => undefined);
      if (out.baseRef) Object.assign(out, await G.aheadBehind(p, out.baseRef));
      out.changes = await G.changes(p, r.name === ROOT ? this.ownFiles(w) : []).catch(() => []);
      out.unpushed = await G.unpushed(p, r.detached).catch(() => 0);
      if (r.branch) out.merged = await G.mergedOrGone(main, r.branch, r.base, r.startCommit).catch(() => null);
      return out;
    };
    const services: ServiceStatus[] = [];
    if (c) {
      const ports = w.slot ? assignPorts(w.slot, portOffsets(c), w.portOverrides) : {};
      const appOf = new Map<string, string>();
      for (const [rn, rc] of Object.entries(c.repos ?? {})) for (const s of rc.services ?? []) appOf.set(s, rn);
      const inWs = new Set(w.repos.map((r) => r.name));
      const env = this.envFor(w, c);
      for (const [sn, sc] of Object.entries(c.compose?.services ?? {})) {
        const repo = appOf.get(sn);
        if (repo && !inWs.has(repo)) continue;
        if (!hasStack) continue;
        const role = sc.optional ? 'optional' : repo ? 'app' : 'infra';
        const runtime: Runtime = sc.optional && !w.optional.includes(sn) ? 'off' : (w.runtimes[sn] ?? 'docker');
        const ct = runtime === 'host' ? (hostAlive[sn] ? { state: 'running' } : w.hosts?.[sn] ? { state: 'exited' } : undefined) : containers.find((x) => x.service === sn);
        services.push({
          name: sn,
          runtime,
          optional: sc.optional,
          repo,
          role,
          state: ct?.state,
          ports: Object.keys(sc.ports ?? {}).map((e) => ({ env: e, port: ports[e] ?? 0, http: sc.http === e })),
          hostCommand: runtime === 'host' && sc.host ? `cd ${join(w.path, sc.host.repo ? (w.repos.find((r) => r.name === sc.host!.repo)?.path ?? '') : '')} && ${Object.entries(env).filter(([k]) => /^[A-Z_]+_PORT$|^TY_KEY$/.test(k)).map(([k, v]) => `${k}=${v}`).join(' ')} ${quote(sc.host.run)}` : undefined,
        });
      }
    }
    const lim = c ? limits(c) : { idleStopMinutes: 0 };
    return {
      key: w.key,
      title: w.title,
      path: w.path,
      state,
      stack: hasStack ? name : null,
      slot: w.slot,
      block: w.slot ? block(w.slot) : null,
      createdAt: w.createdAt,
      lastActivity: w.lastActivity,
      lastTest: w.lastTest,
      root: await repoStatus(w.root),
      repos: await Promise.all(w.repos.map(repoStatus)),
      services,
      cache: w.cache,
      images: w.images,
      snapshots: w.snapshots,
      idleStopAt: state === 'running' && lim.idleStopMinutes ? new Date(Date.parse(w.lastActivity) + lim.idleStopMinutes * 60_000).toISOString() : undefined,
      journal: j ? { op: j.op, failedStep: j.steps.find((s) => s.status === 'failed')?.label, error: j.steps.find((s) => s.status === 'failed')?.error, alive: journalAlive(j) && j.pid !== process.pid } : undefined,
    };
  }

  async env(key: string) {
    const w = await this.record(key);
    const c = (await this.configOf(w, false)).config;
    const st = await this.status(key, { git: false });
    const ty = await this.ty();
    const ports = w.slot ? assignPorts(w.slot, portOffsets(c), w.portOverrides) : {};
    const urls: Record<string, string> = {};
    for (const s of st.services) for (const p of s.ports) if (p.http && s.runtime !== 'off' && p.port) urls[s.name] = `http://127.0.0.1:${p.port}`;
    await this.touch(key);
    return {
      key: w.key,
      title: w.title,
      root: w.path,
      repos: Object.fromEntries(w.repos.map((r) => [r.name, join(w.path, r.path)])),
      branches: Object.fromEntries([w.root, ...w.repos].map((r) => [r.name, r.branch ?? `(detached)`])),
      stack: st.stack,
      state: st.state,
      ports,
      urls,
      env: Object.fromEntries(Object.entries(this.envFor(w, c)).filter(([k]) => !k.startsWith('COMPOSE_FILE'))),
      run: await this.commandsOf(key),
      commands: {
        test: `${ty} test ${w.key} <pattern>`,
        check: `${ty} check ${w.key}`,
        logs: `${ty} logs ${w.key} <service> -f`,
        start: `${ty} start ${w.key}`,
        stop: `${ty} stop ${w.key}`,
      },
    };
  }

  // ---------- editor and agent ----------

  async codeWorkspaceFile(key: string): Promise<string> {
    const w = await this.record(key);
    const file = join(w.path, `${w.key}.code-workspace`);
    const folders = [{ name: `${w.key} (root)`, path: '.' }, ...w.repos.map((r) => ({ name: `${w.key}/${r.name}`, path: r.path }))];
    const configurations = await this.launchConfigs(key);
    const ws: Record<string, unknown> = { folders, settings: { 'git.detectSubmodules': false } };
    if (configurations.length) ws.launch = { version: '0.2.0', configurations };
    await writeFile(file, JSON.stringify(ws, null, 2) + '\n');
    return file;
  }

  async codeCommand(key: string, mode: 'workspace' | 'folder', reuse: boolean, repo?: string): Promise<string[]> {
    const w = await this.record(key);
    const target = mode === 'folder' ? join(w.path, (w.repos.find((r) => r.name === repo) ?? w.repos[0])?.path ?? '') : join(w.path, `${w.key}.code-workspace`);
    return ['code', ...(reuse ? ['-r'] : []), target];
  }

  /** One diff of every repo against its base: committed work since the merge base plus uncommitted changes. */
  async diff(key: string, opts: { stat?: boolean } = {}): Promise<Array<{ repo: string; base: string; patch: string }>> {
    const w = await this.record(key);
    const out: Array<{ repo: string; base: string; patch: string }> = [];
    for (const r of [w.root, ...w.repos]) {
      const p = r.name === ROOT ? w.path : join(w.path, r.path);
      if (!(await exists(p))) continue;
      const main = r.name === ROOT ? this.root : join(this.root, r.path);
      const base = await G.resolveBase(main, r.base).catch(() => r.base);
      const mb = (await G.git(p, ['merge-base', base, 'HEAD'])).stdout.trim() || base;
      const args = ['diff', '--no-color', ...(opts.stat ? ['--stat'] : []), ...(r.name === ROOT ? ['--ignore-submodules=all'] : []), mb];
      const res = await G.git(p, args);
      const untracked = (await G.git(p, ['ls-files', '--others', '--exclude-standard'])).stdout.split('\n').filter(Boolean);
      const extra = untracked.filter((f) => !(r.name === ROOT && this.ownFiles(w).includes(f))).map((f) => (opts.stat ? ` ${f} | new, untracked` : `new untracked file: ${f}`));
      out.push({ repo: r.name, base, patch: [res.stdout.trimEnd(), ...extra].filter(Boolean).join('\n') });
    }
    return out;
  }

  /** Pull request of each repo's branch, read-only through the GitHub CLI; null where gh is missing or no PR exists. */
  async pullRequests(key: string): Promise<Array<{ repo: string; branch: string; pr: null | { number: number; state: string; title: string; url: string; checks: string; review: string } }>> {
    const w = await this.record(key);
    const out: Array<{ repo: string; branch: string; pr: null | { number: number; state: string; title: string; url: string; checks: string; review: string } }> = [];
    const gh = await which('gh');
    for (const r of [w.root, ...w.repos]) {
      if (!r.branch) continue;
      if (!gh) {
        out.push({ repo: r.name, branch: r.branch, pr: null });
        continue;
      }
      const cwd = r.name === ROOT ? this.root : join(this.root, r.path);
      const res = await run(['gh', 'pr', 'view', r.branch, '--json', 'number,state,title,url,statusCheckRollup,reviewDecision'], { cwd, timeoutMs: 15_000 }).catch(() => null);
      if (!res || res.code !== 0) {
        out.push({ repo: r.name, branch: r.branch, pr: null });
        continue;
      }
      const j = JSON.parse(res.stdout) as { number: number; state: string; title: string; url: string; statusCheckRollup?: Array<{ conclusion?: string; state?: string; status?: string }>; reviewDecision?: string };
      const rollup = j.statusCheckRollup ?? [];
      const failing = rollup.filter((x) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED'].includes(String(x.conclusion ?? x.state))).length;
      const pending = rollup.filter((x) => x.status && x.status !== 'COMPLETED').length;
      const checks = !rollup.length ? 'no checks' : failing ? `${failing} failing` : pending ? 'checks running' : 'checks passing';
      out.push({ repo: r.name, branch: r.branch, pr: { number: j.number, state: j.state.toLowerCase(), title: j.title, url: j.url, checks, review: (j.reviewDecision ?? '').toLowerCase().replace(/_/g, ' ') } });
    }
    return out;
  }

  /** Debugger attach configurations for this workspace's ports, as VS Code launch entries. */
  async launchConfigs(key: string): Promise<Array<Record<string, unknown>>> {
    const w = await this.record(key);
    const c = (await this.configOf(w, false)).config;
    const env = this.envFor(w, c);
    return (c.debug ?? []).map((d) => {
      const port = Number(env[d.port]);
      const base: Record<string, unknown> = { name: `${d.name} (${w.key})`, type: d.type, request: 'attach' };
      if (/python|debugpy/.test(d.type)) base.connect = { host: '127.0.0.1', port };
      else Object.assign(base, { address: '127.0.0.1', port });
      return { ...base, ...(d.extra ?? {}) };
    });
  }

  /** The terminal command for "Open terminal here", or null when none is found. */
  async terminalCommand(key: string): Promise<{ argv: string[]; cwd: string } | null> {
    const w = await this.record(key);
    const c = (await this.configOf(w, false)).config;
    if (c.terminal) return { argv: c.terminal.run.map((a) => renderTemplate(a, this.envFor(w, c), 'terminal.run')), cwd: w.path };
    if (platform() === 'darwin') return { argv: ['open', '-a', 'Terminal', w.path], cwd: w.path };
    const candidates: Array<[string, string[]]> = [
      ['gnome-terminal', [`--working-directory=${w.path}`]],
      ['konsole', ['--workdir', w.path]],
      ['kitty', ['--directory', w.path]],
      ['wezterm', ['start', '--cwd', w.path]],
      ['alacritty', ['--working-directory', w.path]],
      ['xfce4-terminal', [`--working-directory=${w.path}`]],
      ['foot', [`--working-directory=${w.path}`]],
      ['x-terminal-emulator', []],
    ];
    for (const [bin, args] of candidates) if (await which(bin)) return { argv: [bin, ...args], cwd: w.path };
    return null;
  }

  async agentCommand(key: string): Promise<{ argv: string[]; cwd: string }> {
    const w = await this.record(key);
    return { argv: this.loaded?.config.agent?.run ?? ['claude'], cwd: w.path };
  }
}

export class TrustError extends Error {}

export function summarizeTests(out: string, ok: boolean): string {
  const jest = /Tests:\s+(?:(\d+) failed, )?(?:(\d+) skipped, )?(?:(\d+) passed, )?(\d+) total/.exec(out);
  if (jest) {
    const [, f, , p, t] = jest;
    return f ? `${f} failed · ${p ?? 0} passed` : `${p ?? t} / ${t} passed`;
  }
  const node = /# pass (\d+)[\s\S]*?# fail (\d+)/.exec(out);
  if (node) {
    const p = Number(node[1]);
    const f = Number(node[2]);
    return f ? `${f} failed · ${p} passed` : `${p} / ${p} passed`;
  }
  const vitest = /Tests\s+(?:(\d+) failed \| )?(\d+) passed \((\d+)\)/.exec(out);
  if (vitest) return vitest[1] ? `${vitest[1]} failed · ${vitest[2]} passed` : `${vitest[2]} / ${vitest[3]} passed`;
  return ok ? 'passed' : 'failed';
}

/** The main checkout of the repo holding `cwd`, so commands work from inside a workspace too. */
export async function mainRoot(cwd: string): Promise<string> {
  const r = await G.git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel']);
  if (r.code !== 0) throw new Error(`${cwd} is not inside a git repository`);
  const [common, top] = r.stdout.trim().split('\n');
  let root = common.endsWith('/.git') ? dirname(common) : top;
  if (/\/\.git\/modules\//.test(common)) root = top;
  // From inside a repo worktree of a workspace, climb to the project that has the config.
  const { findProjectRoot } = await import('./config.js');
  const found = await findProjectRoot(root);
  if (found && found !== root) return mainRoot(found);
  return realpathSync(found ?? root);
}
