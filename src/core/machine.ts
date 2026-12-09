import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as C from './compose.js';
import { limits, portOffsets } from './config.js';
import { run, runOk, which } from './exec.js';
import { exists, readJson, updateJson, writeJsonAtomic } from './fsutil.js';
import { gitVersion, versionAtLeast } from './git.js';
import { ownedImages } from './images.js';
import { removeVolume, SNAP_LABEL, snapshotVolumes, volumeSize } from './snapshots.js';
import { readRegistry } from './registry.js';
import { assignPorts, block, canBind, EPHEMERAL_START, MAX_SLOT, PORT_BASE, portHolder } from './ports.js';
import { paths } from './paths.js';
import type { Project } from './project.js';

export const MIN_GIT = '2.38.0';

export async function treeyardVersion(): Promise<string> {
  const pkg = JSON.parse(await readFile(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'));
  return pkg.version;
}

// ---------- settings ----------

export interface Settings {
  updateCheck: boolean;
  channel: 'stable' | 'beta';
  /** Machine service only: install patch releases at least 3 days old by itself. */
  autoUpdate?: boolean;
  /** Take updates from this package file instead of the npm registry (offline or air-gapped machines). */
  updateFrom?: string;
  /** Accept connections from other machines on the network, with the network link's own token. */
  network?: boolean;
  /** With `network`: also forward the host ports of running stacks to the network. */
  networkPorts?: boolean;
  /** Extra host names other machines may use to reach this one (a DNS alias, a Tailscale name). */
  networkHosts?: string[];
}

/** A package file to update from, set by TREEYARD_UPDATE_FROM or `updateFrom` in ~/.treeyard/config.json. */
export async function updateSource(): Promise<string | null> {
  return process.env.TREEYARD_UPDATE_FROM || (await readSettings()).updateFrom || null;
}

/** The version inside a package file, read without unpacking it. */
export async function packageFileVersion(file: string): Promise<string> {
  const out = await runOk(['tar', '-xzOf', file, 'package/package.json']);
  return JSON.parse(out).version;
}

export async function readSettings(): Promise<Settings> {
  return { updateCheck: true, channel: 'stable', ...(await readJson<Partial<Settings>>(paths.settings(), {})) };
}

export async function writeSettings(patch: Partial<Settings>): Promise<Settings> {
  const s = await updateJson<Partial<Settings>>(paths.settings(), {}, (cur) => ({ updateCheck: true, channel: 'stable', ...cur, ...patch }));
  return s as Settings;
}

// ---------- main stack ----------

export async function mainStackName(p: Project): Promise<string> {
  return p.loaded?.config.compose?.mainProject ?? basename(p.root).toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

export async function mainStack(p: Project): Promise<{ project: string; services: Array<{ service: string; state: string; ports: number[] }> }> {
  const project = await mainStackName(p);
  const r = await run(['docker', 'compose', '-p', project, 'ps', '--all', '--format', 'json'], { timeoutMs: 15_000 }).catch(() => null);
  const rows = r && r.code === 0 ? C.parseJsonLines(r.stdout) : [];
  return {
    project,
    services: rows.map((c) => ({
      service: String(c.Service),
      state: String(c.State),
      ports: [...new Set(((c.Publishers as Array<{ PublishedPort: number }>) ?? []).map((x) => x.PublishedPort).filter(Boolean))],
    })),
  };
}

// ---------- ports ----------

export interface PortRow {
  port: number;
  service: string;
  owner: string;
  project?: string;
  state: 'listening' | 'reserved' | 'conflict' | 'orphan';
  http: boolean;
  holder?: { pid?: number; process?: string };
}

export async function portsOverview(p: Project): Promise<{ rows: PortRow[]; blocks: Array<{ lo: number; hi: number; owner: string; project: string }>; main: Awaited<ReturnType<typeof mainStack>> }> {
  const reg = await readRegistry();
  const states = await p.stackStates();
  const rows: PortRow[] = [];
  const main = await mainStack(p);
  for (const s of main.services) for (const port of s.ports) rows.push({ port, service: s.service, owner: 'Main stack', state: s.state === 'running' ? 'listening' : 'reserved', http: false });
  const blocks = reg.workspaces.filter((w) => w.slot).map((w) => ({ ...block(w.slot!), owner: w.key, project: w.project }));
  for (const w of reg.workspaces) {
    if (w.projectRoot !== p.root || !w.slot || !p.loaded) continue;
    const st = await p.statusOf(w, { git: false }, states);
    for (const s of st.services) {
      if (s.runtime === 'off') continue;
      for (const pt of s.ports) {
        let state: PortRow['state'] = st.state === 'running' && s.state === 'running' ? 'listening' : 'reserved';
        let holder: PortRow['holder'];
        if (state === 'reserved' && !(await canBind(pt.port))) {
          state = 'conflict';
          const h = await portHolder(pt.port);
          holder = h ? { pid: h.pid, process: h.process } : undefined;
        }
        rows.push({ port: pt.port, service: s.name, owner: w.key, project: w.project, state, http: pt.http, holder });
      }
    }
  }
  for (const o of await orphans(p)) for (const port of o.ports) rows.push({ port, service: o.services.join(', '), owner: o.composeProject, state: 'orphan', http: false });
  rows.sort((a, b) => a.port - b.port);
  return { rows, blocks, main };
}

// ---------- orphans ----------

export interface Orphan {
  composeProject: string;
  project: string;
  key: string;
  root: string;
  services: string[];
  ports: number[];
  running: boolean;
  reason: string;
}

/** Treeyard-labelled stacks whose workspace is gone from the registry or the disk. */
export async function orphans(_p?: Project): Promise<Orphan[]> {
  const reg = await readRegistry();
  const known = new Map(reg.workspaces.map((w) => [C.stackName(w.project, w.key), w]));
  const byProject = new Map<string, C.OwnedContainer[]>();
  for (const c of await C.ownedContainers()) byProject.set(c.composeProject, [...(byProject.get(c.composeProject) ?? []), c]);
  const out: Orphan[] = [];
  for (const [cp, list] of byProject) {
    const w = known.get(cp);
    const first = list[0];
    let reason = '';
    if (!w) reason = 'its workspace is not in the registry';
    else if (!(await exists(w.path))) reason = `its worktree folder ${w.path} was deleted`;
    if (!reason) continue;
    out.push({
      composeProject: cp,
      project: first.project,
      key: first.key,
      root: first.root,
      services: list.map((c) => c.service),
      ports: [...new Set(list.flatMap((c) => c.ports))],
      running: list.some((c) => c.state === 'running'),
      reason,
    });
  }
  return out;
}

/** Removes only resources labelled as owned by Treeyard, for one orphaned compose project. */
export async function pruneOrphan(composeProject: string): Promise<void> {
  const known = await orphans();
  if (!known.some((o) => o.composeProject === composeProject)) throw new Error(`${composeProject} is not an orphaned Treeyard stack`);
  const ids = (await run(['docker', 'ps', '-aq', '--filter', `label=${C.LABEL.owned}=true`, '--filter', `label=com.docker.compose.project=${composeProject}`])).stdout.split('\n').filter(Boolean);
  if (ids.length) await run(['docker', 'rm', '--force', '--volumes', ...ids]);
  const vols = (await run(['docker', 'volume', 'ls', '-q', '--filter', `label=${C.LABEL.owned}=true`, '--filter', `label=com.docker.compose.project=${composeProject}`])).stdout.split('\n').filter(Boolean);
  if (vols.length) await run(['docker', 'volume', 'rm', ...vols]);
  const nets = (await run(['docker', 'network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${composeProject}`])).stdout.split('\n').filter(Boolean);
  if (nets.length) await run(['docker', 'network', 'rm', ...nets]);
}

// ---------- caches ----------

export interface CacheRow {
  kind: 'image' | 'snapshot';
  name: string;
  key: string;
  size: number;
  created: string;
  createdAt: string;
  usedBy: string[];
  private: boolean;
  /** Newest snapshot of its name; kept by eviction even when unused. */
  base?: boolean;
  id: string;
}

export async function caches(p: Project, opts: { sizes?: boolean } = { sizes: true }): Promise<CacheRow[]> {
  const reg = await readRegistry();
  const name = p.loaded?.config.name;
  const rows: CacheRow[] = (await ownedImages())
    .filter((i) => !name || i.project === name)
    .map((i) => ({
      kind: 'image' as const,
      name: i.tag.split(':')[0].replace(/^treeyard\//, ''),
      key: i.tag.split(':')[1],
      size: i.size,
      created: i.created,
      createdAt: i.createdAt,
      usedBy: reg.workspaces.filter((w) => Object.values(w.images).includes(i.tag)).map((w) => w.key),
      private: !!i.key,
      id: i.tag,
    }));
  const snaps = (await snapshotVolumes(name ? { [C.LABEL.project]: name, [SNAP_LABEL.kind]: 'snapshot' } : { [SNAP_LABEL.kind]: 'snapshot' })).filter((v) => v.kind === 'shared');
  const newest = new Map<string, string>();
  for (const v of snaps) if ((newest.get(v.name) ?? '') < v.created) newest.set(v.name, v.created);
  for (const v of snaps)
    rows.push({
      kind: 'snapshot',
      name: v.name,
      key: v.key ?? '',
      size: opts.sizes ? await volumeSize(v.volume) : 0,
      created: v.created ? new Date(v.created).toLocaleString() : '',
      createdAt: v.created,
      usedBy: reg.workspaces.filter((w) => w.project === v.project && w.snapshots?.[v.name]?.key === v.key).map((w) => w.key),
      private: false,
      base: newest.get(v.name) === v.created,
      id: v.volume,
    });
  return rows;
}

export async function removeCache(p: Project, id: string): Promise<void> {
  const row = (await caches(p, { sizes: false })).find((c) => c.id === id);
  if (!row) throw new Error(`${id} is not a Treeyard cache of this project`);
  if (row.usedBy.length) throw new Error(`${id} is used by ${row.usedBy.join(', ')}`);
  if (row.kind === 'snapshot') return removeVolume(id);
  const r = await run(['docker', 'image', 'rm', id]);
  if (r.code !== 0) throw new Error(r.stderr.trim());
}

/**
 * Evicts unused caches older than the age limit, then the oldest unused ones while the total is over the size
 * limit. The newest snapshot of each name is the base and stays.
 */
export async function evictCaches(p: Project): Promise<string[]> {
  if (!p.loaded) return [];
  const lim = limits(p.loaded.config);
  const rows = await caches(p);
  const removed: string[] = [];
  const evictable = rows.filter((r) => !r.usedBy.length && !r.base).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const maxAge = lim.cacheMaxAgeDays * 86400_000;
  let total = rows.reduce((a, r) => a + r.size, 0);
  for (const r of evictable) {
    const old = r.createdAt && Date.now() - Date.parse(r.createdAt) > maxAge;
    if (!old && total <= lim.cacheMaxGb * 1024 ** 3) continue;
    await removeCache(p, r.id).catch(() => {});
    removed.push(r.id);
    total -= r.size;
  }
  return removed;
}

// ---------- doctor ----------

export interface DoctorCheck {
  name: string;
  ok: boolean;
  warn?: boolean;
  detail: string;
  fix?: string;
}

export async function doctor(p: Project | null): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  const plat = `${platform()}/${arch()}`;
  const supported = plat === 'linux/x64' || plat === 'darwin/arm64';
  out.push(supported ? { name: 'Platform', ok: true, detail: plat } : { name: 'Platform', ok: true, warn: true, detail: `${plat} isn’t supported yet; Treeyard is tested on Linux x64 and macOS arm64` });
  const info = await C.dockerInfo();
  out.push(info.ok ? { name: 'Docker', ok: true, detail: `running, ${info.version} · ${info.os}` } : { name: 'Docker', ok: false, detail: info.error, fix: 'Start Docker Desktop, OrbStack or Colima' });
  const cv = await C.composeVersion();
  out.push(cv && versionAtLeast(cv.replace(/^v/, ''), '2.24.0') ? { name: 'Compose', ok: true, detail: `v${cv.replace(/^v/, '')}` } : { name: 'Compose', ok: false, detail: cv ? `v${cv} is older than 2.24` : 'docker compose not found', fix: 'Install Docker Compose v2.24 or newer' });
  const gv = await gitVersion().catch(() => null);
  out.push(gv && versionAtLeast(gv, MIN_GIT) ? { name: 'Git', ok: true, detail: `${gv}, supports nested worktrees` } : { name: 'Git', ok: false, detail: gv ? `${gv} is older than ${MIN_GIT}` : 'git not found', fix: `Install Git ${MIN_GIT} or newer` });
  if (info.ok) {
    const gb = info.memTotal / 1024 ** 3;
    const need = p?.loaded ? limits(p.loaded.config).memoryPerStack : 2;
    out.push({ name: 'Docker memory', ok: gb >= need * 2, warn: gb < need * 2, detail: `${gb.toFixed(1)} GB limit, room for about ${Math.max(0, Math.floor(gb / need) - 1)} stacks besides the main stack` });
  }
  out.push({ name: 'Port range', ok: true, detail: `${PORT_BASE + 100}–${PORT_BASE + (MAX_SLOT + 1) * 100 - 1}, below the ephemeral range (${EPHEMERAL_START}+)` });
  const code = await which('code');
  out.push(code ? { name: 'VS Code', ok: true, detail: `code found at ${code}` } : { name: 'VS Code', ok: true, warn: true, detail: 'code isn’t on your PATH; Treeyard shows the command to copy', fix: 'macOS: in VS Code run “Shell Command: Install ‘code’ command in PATH”. Linux: the .deb, .rpm and snap packages add it.' });
  const reg = await readRegistry().then(
    (r) => ({ ok: true, detail: `${r.workspaces.length} workspaces in ${paths.registry()}` }),
    (e: Error) => ({ ok: false, detail: e.message }),
  );
  out.push({ name: 'Registry', ...reg });
  if (p) {
    if (!p.loaded) out.push({ name: 'Config', ok: false, detail: p.configError ?? 'does not load', fix: 'Fix treeyard.config.ts; existing stacks keep running' });
    else {
      out.push({ name: 'Config', ok: true, detail: `${p.loaded.file.split('/').pop()} loads: ${Object.keys(p.loaded.config.repos ?? {}).length} repos, ${Object.keys(p.loaded.config.compose?.services ?? {}).length} services` });
      const { planMigrations } = await import('./migrations.js');
      const mig = planMigrations(await readFile(p.loaded.file, 'utf8'));
      out.push(mig.applied.length ? { name: 'Config format', ok: true, warn: true, detail: mig.applied.map((x) => x.describe).join(' '), fix: `${await p.ty()} migrate` } : { name: 'Config format', ok: true, detail: 'current' });
      const t = await p.trustReview();
      out.push(t.trusted ? { name: 'Trust', ok: true, detail: 'hooks, compose files and templates are trusted' } : { name: 'Trust', ok: false, detail: t.firstTime ? 'not reviewed yet' : `changed: ${t.changes.map((c) => c.file).join(', ')}`, fix: `${await p.ty()} trust` });
      const reach = await run(['npm', 'ping'], { cwd: p.root, timeoutMs: 8000 }).catch(() => null);
      out.push(reach && reach.code === 0 ? { name: 'npm registry', ok: true, detail: 'reachable; update checks work' } : { name: 'npm registry', ok: true, warn: true, detail: 'not reachable; update checks are skipped' });
    }
  }
  return out;
}

// ---------- updates ----------

export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  channel: string;
  checked: boolean;
  error?: string;
  command?: string;
  /** The desktop app: the release page with the new installer. */
  download?: string;
  breaking?: boolean;
  notes?: string;
  /** Package file the update comes from, when not the registry. */
  source?: string;
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Semver precedence: negative when a < b, 0 when equal, positive when a > b. Build metadata is ignored. */
export function semverCompare(a: string, b: string): number {
  const ma = SEMVER.exec(a.trim());
  const mb = SEMVER.exec(b.trim());
  if (!ma || !mb) throw new Error(`Not a version: ${ma ? b : a}`);
  for (let i = 1; i <= 3; i++) if (Number(ma[i]) !== Number(mb[i])) return Number(ma[i]) - Number(mb[i]);
  if (!ma[4] || !mb[4]) return ma[4] ? -1 : mb[4] ? 1 : 0;
  const pa = ma[4].split('.');
  const pb = mb[4].split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const na = /^\d+$/.test(pa[i]);
    const nb = /^\d+$/.test(pb[i]);
    if (na && nb) {
      if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) - Number(pb[i]);
    } else if (na !== nb) return na ? -1 : 1;
    else if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

export function semverGt(a: string, b: string): boolean {
  return semverCompare(a, b) > 0;
}

/** Asks the project's npm registry (private registries honoured) for the newest version; sends nothing about the project. */
export async function checkUpdate(p: Project | null, force = false, mode: 'project' | 'machine' = 'project'): Promise<UpdateInfo> {
  const current = await treeyardVersion();
  const s = await readSettings();
  if (!s.updateCheck && !force) return { current, latest: null, newer: false, channel: s.channel, checked: false };
  const cache = await readJson<{ at: number; latest: string; channel: string } | null>(paths.updateCache(), null);
  let latest: string | null = null;
  let error: string | undefined;
  const desktop = !!process.env.TREEYARD_DESKTOP;
  const from = desktop ? null : await updateSource();
  if (from) {
    try {
      latest = await packageFileVersion(from);
    } catch (e) {
      error = `Can’t read the update file ${from}: ${(e as Error).message.split('\n')[0]}`;
    }
  } else if (!force && cache && cache.channel === s.channel && Date.now() - cache.at < 12 * 3600_000) latest = cache.latest;
  else if (desktop) {
    try {
      const api = 'https://api.github.com/repos/magusoft-corp/treeyard/releases';
      const r = await fetch(s.channel === 'beta' ? `${api}?per_page=30` : `${api}/latest`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok && r.status !== 404) throw new Error(`GitHub answered ${r.status}`);
      const body: unknown = r.ok ? await r.json() : [];
      const tags = (Array.isArray(body) ? body : [body])
        .filter((x) => !x.draft)
        .map((x) => String(x.tag_name).replace(/^v/, ''))
        .filter((t) => SEMVER.test(t))
        .sort(semverCompare);
      latest = tags[tags.length - 1] ?? null;
      if (latest) await writeJsonAtomic(paths.updateCache(), { at: Date.now(), latest, channel: s.channel });
      else error = 'Treeyard has no published release yet';
    } catch {
      error = 'Can’t reach GitHub, so Treeyard can’t check for updates';
    }
  } else {
    const tag = s.channel === 'beta' ? 'beta' : 'latest';
    const r = await run(['npm', 'view', `treeyard@${tag}`, 'version', '--json'], { cwd: p?.root, timeoutMs: 10_000 }).catch((e: Error) => ({ code: 1, stdout: '', stderr: e.message }));
    if (r.code === 0 && r.stdout.trim()) {
      latest = JSON.parse(r.stdout.trim());
      if (Array.isArray(latest)) latest = latest[latest.length - 1] ?? null;
      await writeJsonAtomic(paths.updateCache(), { at: Date.now(), latest, channel: s.channel });
    } else error = /E404|404 Not Found/.test(r.stderr) ? 'Your npm registry has no published treeyard yet' : 'Can’t reach the npm registry, so Treeyard can’t check for updates';
  }
  const newer = !!latest && SEMVER.test(latest) && semverGt(latest, current);
  let command: string | undefined;
  if (desktop) command = undefined;
  else if (newer && mode === 'machine') command = from ? `ty service update --from ${from}` : `ty service update ${latest}`;
  else if (newer && from) command = `npm install -D ${from}`;
  else if (newer && p) {
    const ty = await p.ty();
    command = ty.startsWith('pnpm') ? `pnpm add -D treeyard@${latest}` : ty.startsWith('yarn') ? `yarn add -D treeyard@${latest}` : ty.startsWith('bun') ? `bun add -d treeyard@${latest}` : `npm install -D treeyard@${latest}`;
  }
  const brk = !!latest && newer && !(Number(current.split('.')[0]) === Number(latest.split('.')[0]) && (Number(current.split('.')[0]) > 0 || current.split('.')[1] === latest.split('.')[1]));
  const notes = latest ? `https://github.com/magusoft-corp/treeyard/releases/tag/v${latest}` : undefined;
  return { current, latest, newer, channel: s.channel, checked: true, error, command, download: desktop && newer ? notes : undefined, breaking: brk, notes, source: from ?? undefined };
}

/**
 * How a newer version would rewrite this project's treeyard.config.ts, asked of that version itself. The version
 * runs only from an install made the verified way (registry provenance checked, install scripts off), or from the
 * configured update file; nothing in the project changes.
 */
export async function previewMigration(p: Project, version: string): Promise<{ applied: Array<{ id: string; describe: string }>; diff: Array<{ t: string; s: string }>; error?: string }> {
  if (!SEMVER.test(version) || version.startsWith('v')) throw new Error('Expected a version like 1.2.3');
  const S = await import('./service.js');
  let r: { code: number; stdout: string; stderr: string };
  try {
    const cli = await S.verifiedCli(version, await updateSource(), () => {});
    r = await run([process.execPath, cli, 'migrate', '--check', '--json', '--cwd', p.root], { timeoutMs: 60_000 });
  } catch (e) {
    r = { code: 1, stdout: '', stderr: (e as Error).message };
  }
  const line = r.stdout.split('\n').find((l) => l.startsWith('{'));
  if (!line) return { applied: [], diff: [], error: `Couldn’t ask ${version}: ${(r.stderr || r.stdout).trim().split('\n').pop()}` };
  const j = JSON.parse(line);
  return { applied: j.applied, diff: j.diff };
}

// ---------- housekeeping ----------

export interface Housekeeping {
  stopped: string[];
  merged: string[];
  evicted: string[];
}

/** Stops stacks idle longer than the limit and lists workspaces whose branches were merged or deleted on the remote. */
export async function housekeep(p: Project, opts: { stopIdle?: boolean } = { stopIdle: true }): Promise<Housekeeping> {
  const out: Housekeeping = { stopped: [], merged: [], evicted: [] };
  if (!p.loaded) return out;
  const idle = limits(p.loaded.config).idleStopMinutes;
  for (const w of await p.list({ git: false })) {
    if (opts.stopIdle && idle > 0 && w.state === 'running' && Date.now() - Date.parse(w.lastActivity) > idle * 60_000) {
      await p.stop(w.key);
      out.stopped.push(w.key);
    }
  }
  for (const w of await p.records()) if (await p.mergedState(w)) out.merged.push(w.key);
  if (opts.stopIdle) out.evicted = await evictCaches(p).catch(() => []);
  return out;
}

// ---------- memory ----------

export async function memory(): Promise<{ limit: number; used: number; perStack: Record<string, number> }> {
  const info = await C.dockerInfo();
  if (!info.ok) return { limit: 0, used: 0, perStack: {} };
  const r = (await run(['docker', 'stats', '--no-stream', '--format', '{{json .}}'], { timeoutMs: 20_000 }).catch(() => null)) ?? { code: 1, stdout: '', stderr: '' };
  let used = 0;
  const perStack: Record<string, number> = {};
  const owned = new Map((await C.ownedContainers()).map((c) => [c.id.slice(0, 12), c.composeProject]));
  for (const c of r.code === 0 ? C.parseJsonLines(r.stdout) : []) {
    const b = C.parseSize(String(c.MemUsage ?? '').split('/')[0] ?? '');
    used += b;
    const cp = owned.get(String(c.ID).slice(0, 12));
    if (cp) perStack[cp] = (perStack[cp] ?? 0) + b;
  }
  return { limit: info.memTotal, used, perStack };
}

export function portsForSlot(p: Project, slot: number): Record<string, number> {
  return assignPorts(slot, portOffsets(p.config));
}


// ---------- disk ----------

/** Folder size of each workspace and volume size of each stack. Slow (docker system df), so callers cache it. */
export async function disk(p: Project): Promise<Record<string, { folder: number; volumes: number }>> {
  const out: Record<string, { folder: number; volumes: number }> = {};
  const recs = await p.records();
  for (const w of recs) {
    const r = await run(['du', '-sk', w.path], { timeoutMs: 60_000 }).catch(() => null);
    out[w.key] = { folder: r && r.code === 0 ? Number(r.stdout.split(/\s+/)[0]) * 1024 : 0, volumes: 0 };
  }
  const df = await run(['docker', 'system', 'df', '-v', '--format', '{{json .Volumes}}'], { timeoutMs: 180_000 }).catch(() => null);
  if (df && df.code === 0 && p.loaded) {
    const vols = (JSON.parse(df.stdout.trim() || '[]') ?? []) as Array<{ Name: string; Size: string }>;
    for (const w of recs) {
      const prefix = `${p.stackName(w.key)}_`;
      out[w.key].volumes = vols.filter((v) => v.Name.startsWith(prefix)).reduce((a, v) => a + C.parseSize(v.Size), 0);
    }
  }
  return out;
}
