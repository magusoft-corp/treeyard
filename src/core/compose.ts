import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { realpathSync } from 'node:fs';
import { run, runOk, type RunOptions, type RunResult } from './exec.js';
import { paths } from './paths.js';

export const LABEL = {
  owned: 'dev.treeyard.owned',
  project: 'dev.treeyard.project',
  key: 'dev.treeyard.key',
  root: 'dev.treeyard.root',
} as const;

export interface StackRef {
  /** Compose project name, `ty-<project>-<key>`. */
  name: string;
  /** Root worktree; compose's project directory. */
  dir: string;
  files: string[];
  env: Record<string, string>;
}

export function stackName(project: string, key: string): string {
  return `ty-${project}-${key}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
}

export function overridePath(name: string): string {
  return join(paths.stack(name), 'treeyard.override.yml');
}

function baseArgs(s: StackRef, withOverride = true): string[] {
  const files = s.files.map((f) => resolve(s.dir, f));
  if (withOverride) files.push(overridePath(s.name));
  return ['docker', 'compose', '-p', s.name, '--project-directory', s.dir, ...files.flatMap((f) => ['-f', f])];
}

export function compose(s: StackRef, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return run([...baseArgs(s), ...args], { ...opts, env: { ...s.env, ...opts.env } });
}

export async function composeOk(s: StackRef, args: string[], opts: RunOptions = {}): Promise<string> {
  return runOk([...baseArgs(s), ...args], { ...opts, env: { ...s.env, ...opts.env } });
}

export function composeArgv(s: StackRef, args: string[]): string[] {
  return [...baseArgs(s), ...args];
}

export interface ResolvedService {
  image?: string;
  container_name?: string;
  ports?: Array<{ host_ip?: string; published?: string | number; target: number; protocol?: string }>;
  volumes?: Array<{ type: string; source?: string; target: string; read_only?: boolean }>;
  depends_on?: Record<string, unknown>;
  network_mode?: string;
  privileged?: boolean;
  devices?: unknown[];
  cap_add?: string[];
  security_opt?: string[];
  pid?: string;
  ipc?: string;
  uts?: string;
  userns_mode?: string;
  cgroup?: string;
  build?: { context?: string; additional_contexts?: Record<string, string> };
  labels?: Record<string, string>;
}

export interface ResolvedConfig {
  name?: string;
  services: Record<string, ResolvedService>;
  volumes?: Record<string, { name?: string; external?: boolean; driver_opts?: Record<string, string> }>;
  networks?: Record<string, { name?: string; external?: boolean }>;
  secrets?: Record<string, { file?: string; external?: boolean }>;
  configs?: Record<string, { file?: string; external?: boolean }>;
}

/** The compose config as Docker resolves it, without Treeyard's override. */
export async function resolvedConfig(s: StackRef): Promise<ResolvedConfig> {
  const out = await runOk([...baseArgs(s, false), 'config', '--format', 'json'], { env: s.env });
  return JSON.parse(out) as ResolvedConfig;
}

/** Labels every service and volume as owned by Treeyard; "internal only" workspaces also drop every published port. */
export async function writeOverride(s: StackRef, cfg: ResolvedConfig, meta: { project: string; key: string }, noPorts: boolean): Promise<string> {
  const labels = { [LABEL.owned]: 'true', [LABEL.project]: meta.project, [LABEL.key]: meta.key, [LABEL.root]: s.dir };
  const lines = ['# Written by Treeyard; regenerated on every start.', 'services:'];
  for (const name of Object.keys(cfg.services)) {
    lines.push(`  ${JSON.stringify(name)}:`, `    labels: ${JSON.stringify(labels)}`);
    if (noPorts) lines.push('    ports: !reset []');
  }
  const vols = Object.entries(cfg.volumes ?? {}).filter(([, v]) => !v.external);
  if (vols.length) {
    lines.push('volumes:');
    for (const [name] of vols) lines.push(`  ${JSON.stringify(name)}:`, `    labels: ${JSON.stringify(labels)}`);
  }
  const file = overridePath(s.name);
  await mkdir(paths.stack(s.name), { recursive: true });
  await writeFile(file, lines.join('\n') + '\n');
  return file;
}

export interface CheckInput {
  project: string;
  root: string;
  block: { lo: number; hi: number } | null;
  readOnlyMounts: string[];
}

/** Resolves symlinks of the longest existing prefix, so a link inside the workspace can't point out of it. */
function real(p: string): string {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return resolve(p);
      rest.push(basename(cur));
      cur = up;
    }
  }
}

const inside = (p: string, dir: string) => {
  const a = real(p);
  const b = real(dir);
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
};

/**
 * Safety check of the resolved compose config: published ports bind 127.0.0.1 inside the block,
 * no bind mounts, secret or config files outside the workspace except declared read-only ones,
 * no host namespaces, devices or extra privileges, build contexts inside the workspace,
 * no fixed container, volume or network names.
 */
export function checkConfig(cfg: ResolvedConfig, inp: CheckInput): string[] {
  const errs: string[] = [];
  const blk = inp.block;
  const declared = (p: string) => inp.readOnlyMounts.some((m) => inside(p, resolve(inp.root, m)));
  for (const [name, svc] of Object.entries(cfg.services ?? {})) {
    if (svc.container_name) errs.push(`${name}: container_name "${svc.container_name}" is fixed; remove it so each workspace gets its own container`);
    if (svc.network_mode === 'host') errs.push(`${name}: network_mode "host" shares the host's ports; use published ports instead`);
    if (svc.network_mode?.startsWith('container:')) errs.push(`${name}: network_mode "${svc.network_mode}" joins a container outside the stack; use "service:<name>" instead`);
    if (svc.privileged) errs.push(`${name}: privileged gives the container full access to the host; remove it`);
    if (svc.devices?.length) errs.push(`${name}: devices expose host devices; remove them`);
    if (svc.cap_add?.length) errs.push(`${name}: cap_add ${svc.cap_add.join(', ')} grants extra privileges; remove it`);
    for (const opt of svc.security_opt ?? []) {
      if (/unconfined|^label[:=]disable$/.test(opt)) errs.push(`${name}: security_opt "${opt}" turns off the container's confinement; remove it`);
    }
    for (const ns of ['pid', 'ipc', 'uts', 'userns_mode', 'cgroup'] as const) {
      const v = svc[ns];
      if (v === 'host' || v?.startsWith('container:')) errs.push(`${name}: ${ns} "${v}" shares a namespace outside the stack; remove it`);
    }
    const contexts = [svc.build?.context, ...Object.values(svc.build?.additional_contexts ?? {})];
    for (const ctx of contexts) {
      if (ctx && isAbsolute(ctx) && !inside(ctx, inp.root)) errs.push(`${name}: build context ${ctx} is outside the workspace`);
    }
    for (const p of blk ? (svc.ports ?? []) : []) {
      if (p.published === undefined || p.published === '' || p.published === null) {
        errs.push(`${name}: port ${p.target} is published on a random host port on every interface; use "127.0.0.1:\${PORT}:${p.target}", or "expose" for internal ports`);
        continue;
      }
      const pub = Number(p.published);
      if (p.host_ip !== '127.0.0.1') errs.push(`${name}: port ${p.published}:${p.target} binds ${p.host_ip || 'every interface'}; use "127.0.0.1:\${PORT}:${p.target}"`);
      if (String(p.published).includes('-')) errs.push(`${name}: port range ${p.published} isn't allowed; publish single ports`);
      else if (blk && !(pub >= blk.lo && pub <= blk.hi)) errs.push(`${name}: port ${pub} is outside the workspace's block ${blk.lo}–${blk.hi}`);
    }
    for (const v of svc.volumes ?? []) {
      if (v.type !== 'bind' || !v.source) continue;
      if (inside(v.source, inp.root)) continue;
      const allowed = declared(v.source);
      if (!allowed) errs.push(`${name}: bind mount ${v.source} is outside the workspace; declare it in compose.readOnlyMounts and mount it read-only`);
      else if (!v.read_only) errs.push(`${name}: bind mount ${v.source} must be read-only (":ro")`);
    }
  }
  for (const kind of ['secrets', 'configs'] as const) {
    for (const [k, v] of Object.entries(cfg[kind] ?? {})) {
      if (v.file && !inside(v.file, inp.root) && !declared(v.file)) errs.push(`${kind}.${k}: file ${v.file} is outside the workspace; declare it in compose.readOnlyMounts`);
    }
  }
  const projectName = cfg.name;
  for (const kind of ['volumes', 'networks'] as const) {
    for (const [k, v] of Object.entries(cfg[kind] ?? {})) {
      if (v.external) errs.push(`${kind}.${k}: external ${kind} are shared between stacks; remove "external"`);
      else if (kind === 'volumes' && (v as { driver_opts?: Record<string, string> }).driver_opts?.device)
        errs.push(`volumes.${k}: driver_opts.device mounts a host path; use a bind mount inside the workspace instead`);
      else if (v.name && projectName && v.name !== `${projectName}_${k}`) errs.push(`${kind}.${k}: fixed name "${v.name}"; remove "name" so each workspace gets its own`);
    }
  }
  return errs;
}

/** Services to start, plus every service they depend on. */
export function withDependencies(cfg: ResolvedConfig, wanted: string[]): string[] {
  const out = new Set<string>();
  const visit = (n: string) => {
    if (out.has(n) || !cfg.services[n]) return;
    out.add(n);
    for (const d of Object.keys(cfg.services[n].depends_on ?? {})) visit(d);
  };
  wanted.forEach(visit);
  return [...out];
}

export interface ContainerState {
  service: string;
  state: string;
  health?: string;
  name: string;
  publishers: Array<{ url?: string; published: number; target: number }>;
}

export async function ps(s: StackRef): Promise<ContainerState[]> {
  const r = await compose(s, ['ps', '--all', '--format', 'json'], { timeoutMs: 20_000 });
  if (r.code !== 0) return [];
  return parseJsonLines(r.stdout).map((c) => ({
    service: String(c.Service),
    state: String(c.State),
    health: c.Health ? String(c.Health) : undefined,
    name: String(c.Name),
    publishers: ((c.Publishers as Array<{ URL?: string; PublishedPort: number; TargetPort: number }>) ?? [])
      .filter((p) => p.PublishedPort)
      .map((p) => ({ url: p.URL, published: p.PublishedPort, target: p.TargetPort })),
  }));
}

export function parseJsonLines(out: string): Array<Record<string, unknown>> {
  const t = out.trim();
  if (!t) return [];
  if (t.startsWith('[')) return JSON.parse(t);
  return t
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

export interface OwnedContainer {
  id: string;
  composeProject: string;
  service: string;
  project: string;
  key: string;
  root: string;
  state: string;
  ports: number[];
}

/** Containers labelled as owned by Treeyard, across every project on the machine. */
export async function ownedContainers(): Promise<OwnedContainer[]> {
  const r = await run(['docker', 'ps', '--all', '--filter', `label=${LABEL.owned}=true`, '--format', '{{json .}}'], { timeoutMs: 20_000 }).catch(() => null);
  if (!r || r.code !== 0) return [];
  return parseJsonLines(r.stdout).map((c) => {
    const labels = Object.fromEntries(
      String(c.Labels ?? '')
        .split(',')
        .map((kv) => {
          const i = kv.indexOf('=');
          return [kv.slice(0, i), kv.slice(i + 1)];
        }),
    );
    const ports = [...String(c.Ports ?? '').matchAll(/:(\d+)->/g)].map((m) => Number(m[1]));
    return {
      id: String(c.ID),
      composeProject: labels['com.docker.compose.project'] ?? '',
      service: labels['com.docker.compose.service'] ?? '',
      project: labels[LABEL.project] ?? '',
      key: labels[LABEL.key] ?? '',
      root: labels[LABEL.root] ?? '',
      state: String(c.State ?? ''),
      ports: [...new Set(ports)],
    };
  });
}

export async function dockerInfo(): Promise<{ ok: true; memTotal: number; version: string; os: string; cpus: number } | { ok: false; error: string }> {
  const r = await run(['docker', 'info', '--format', '{{json .}}'], { timeoutMs: 10_000 }).catch((e: Error) => ({ code: 127, stdout: '', stderr: e.message }));
  if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout).trim().split('\n').pop() || 'Docker isn’t running' };
  try {
    const j = JSON.parse(r.stdout);
    if (j.ServerErrors?.length) return { ok: false, error: String(j.ServerErrors[0]) };
    return { ok: true, memTotal: Number(j.MemTotal ?? 0), version: String(j.ServerVersion ?? ''), os: String(j.OperatingSystem ?? ''), cpus: Number(j.NCPU ?? 0) };
  } catch {
    return { ok: false, error: 'Unexpected output from docker info' };
  }
}

export async function composeVersion(): Promise<string | null> {
  const r = await run(['docker', 'compose', 'version', '--short']).catch(() => null);
  return r && r.code === 0 ? r.stdout.trim() : null;
}

/** Memory use in bytes per container name. */
export async function memoryByContainer(names: string[]): Promise<Record<string, number>> {
  if (!names.length) return {};
  const r = await run(['docker', 'stats', '--no-stream', '--format', '{{json .}}', ...names], { timeoutMs: 15_000 }).catch(() => null);
  if (!r || r.code !== 0) return {};
  const out: Record<string, number> = {};
  for (const c of parseJsonLines(r.stdout)) out[String(c.Name)] = parseSize(String(c.MemUsage ?? '').split('/')[0] ?? '');
  return out;
}

export function parseSize(s: string): number {
  const m = /([\d.]+)\s*([KMGT]?i?B)/i.exec(s.trim());
  if (!m) return 0;
  const units: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };
  return Number(m[1]) * (units[m[2].toLowerCase()] ?? 1);
}
