import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, symlink, unlink, writeFile, copyFile } from 'node:fs/promises';
import { homedir, platform, tmpdir, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, runOk, which } from './exec.js';
import { ensureDir, exists, pidAlive, readJson, updateJson, writeJsonAtomic } from './fsutil.js';
import { paths } from './paths.js';
import { pinnedVersion } from './projects.js';
import { packageFileVersion, readSettings, semverCompare } from './machine.js';

export const SERVICE_PORT = 7700;
export const SERVICE_NAME = 'treeyard';
const LAUNCHD_LABEL = 'dev.treeyard.service';

// ---------- versions ----------

export function parseVersion(v: string | undefined | null): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Caret compatibility: same major, and for 0.x the same minor. A project without a pin is compatible. */
export function compatible(pin: string | undefined | null, version: string): boolean {
  const a = parseVersion(pin);
  const b = parseVersion(version);
  if (!a || !b) return true;
  return a[0] === b[0] && (a[0] > 0 || a[1] === b[1]);
}

/** Whether moving from one version to another may break configs: a major bump, or a minor bump in 0.x. */
export function breaking(from: string, to: string): boolean {
  return !compatible(from, to);
}

export function isPatch(from: string, to: string): boolean {
  const a = parseVersion(from);
  const b = parseVersion(to);
  return !!a && !!b && a[0] === b[0] && a[1] === b[1] && b[2] > a[2];
}

// ---------- state ----------

export interface ServiceState {
  port: number;
  token: string;
  installedAt?: string;
}

export interface HistoryEntry {
  version: string;
  at: string;
  status: string;
}

export async function serviceState(): Promise<ServiceState> {
  const s = await readJson<ServiceState | null>(paths.service(), null);
  if (s?.token) return s;
  const fresh = { port: SERVICE_PORT, token: randomBytes(24).toString('hex') };
  await writeJsonAtomic(paths.service(), fresh, { mode: 0o600 });
  return fresh;
}

export async function currentMachineVersion(): Promise<string | null> {
  const target = await readlink(paths.current()).catch(() => null);
  return target ? basename(target) : null;
}

export async function history(): Promise<HistoryEntry[]> {
  return readJson<HistoryEntry[]>(paths.updateHistory(), []);
}

async function addHistory(e: HistoryEntry): Promise<void> {
  await updateJson<HistoryEntry[]>(paths.updateHistory(), [], (h) => [e, ...h].slice(0, 30));
}

export async function previousVersion(): Promise<string | null> {
  const cur = await currentMachineVersion();
  const h = await history();
  const prev = h.find((x) => x.version !== cur && x.status !== 'failed' && x.status !== 'removed');
  return prev && (await exists(join(paths.versions(), prev.version))) ? prev.version : null;
}

export function cliOf(version: string): string {
  return join(paths.versions(), version, 'node_modules', 'treeyard', 'dist', 'cli.js');
}

// ---------- unit files ----------

export function unitDir(): string {
  return process.env.TREEYARD_SERVICE_DIR || (platform() === 'darwin' ? join(homedir(), 'Library', 'LaunchAgents') : join(homedir(), '.config', 'systemd', 'user'));
}

export function unitFile(): string {
  return join(unitDir(), platform() === 'darwin' ? `${LAUNCHD_LABEL}.plist` : `${SERVICE_NAME}.service`);
}

/** The service always runs `current`, so switching versions is a symlink change and a restart. */
export function unitText(): string {
  const cli = join(paths.current(), 'node_modules', 'treeyard', 'dist', 'cli.js');
  const args = [process.execPath, cli, 'ui', '--machine', '--no-open', '--quiet'];
  const env = `TREEYARD_HOME=${paths.home()}`;
  if (platform() === 'darwin') {
    const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key><array>${args.map((a) => `<string>${x(a)}</string>`).join('')}</array>
  <key>EnvironmentVariables</key><dict><key>TREEYARD_HOME</key><string>${x(paths.home())}</string><key>PATH</key><string>${x(process.env.PATH ?? '/usr/bin:/bin')}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${x(join(paths.home(), 'logs', 'service.log'))}</string>
  <key>StandardErrorPath</key><string>${x(join(paths.home(), 'logs', 'service.log'))}</string>
</dict></plist>
`;
  }
  const q = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, '\\$1')}"`);
  return `[Unit]
Description=Treeyard machine service (one UI for every registered project)
After=default.target

[Service]
ExecStart=${args.map(q).join(' ')}
Environment=${q(env)}
Environment=${q(`PATH=${process.env.PATH ?? '/usr/bin:/bin'}`)}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
}

async function serviceManager(action: 'enable' | 'disable' | 'restart' | 'status'): Promise<{ ok: boolean; detail: string }> {
  if (process.env.TREEYARD_SERVICE_DIR) return { ok: true, detail: 'service manager skipped (TREEYARD_SERVICE_DIR is set)' };
  if (platform() === 'darwin') {
    const domain = `gui/${userInfo().uid}`;
    const cmds: Record<string, string[][]> = {
      enable: [['launchctl', 'bootstrap', domain, unitFile()]],
      disable: [['launchctl', 'bootout', `${domain}/${LAUNCHD_LABEL}`]],
      restart: [['launchctl', 'kickstart', '-k', `${domain}/${LAUNCHD_LABEL}`]],
      status: [['launchctl', 'print', `${domain}/${LAUNCHD_LABEL}`]],
    };
    let last = { code: 0, stdout: '', stderr: '' };
    for (const c of cmds[action]) last = await run(c, { timeoutMs: 30_000 });
    return { ok: last.code === 0, detail: (last.stdout || last.stderr).split('\n').find((l) => /state =/.test(l))?.trim() ?? (last.stderr.trim() || 'ok') };
  }
  if (!(await which('systemctl'))) return { ok: false, detail: 'systemctl not found; start `ty ui --machine` yourself' };
  const cmds: Record<string, string[][]> = {
    enable: [['systemctl', '--user', 'daemon-reload'], ['systemctl', '--user', 'enable', '--now', `${SERVICE_NAME}.service`]],
    disable: [['systemctl', '--user', 'disable', '--now', `${SERVICE_NAME}.service`], ['systemctl', '--user', 'daemon-reload']],
    restart: [['systemctl', '--user', 'restart', `${SERVICE_NAME}.service`]],
    status: [['systemctl', '--user', 'is-active', `${SERVICE_NAME}.service`]],
  };
  let last = { code: 0, stdout: '', stderr: '' };
  for (const c of cmds[action]) last = await run(c);
  return { ok: last.code === 0, detail: (last.stdout || last.stderr).trim() || 'ok' };
}

// ---------- install ----------

/** The package Treeyard is running from, for installing "this version" without a registry. */
export function runningPackageDir(): string {
  return fileURLToPath(new URL('../../', import.meta.url));
}

/** The repository every registry release of Treeyard must be built from, per its provenance attestation. */
export const PINNED_REPO = 'https://github.com/magusoft-corp/treeyard';
const PACKAGE = 'treeyard';
const ORIGIN_FILE = '.treeyard-origin.json';

export interface InstallOrigin {
  /** `registry`: signatures and provenance verified. `local`: from a package file or folder, unverified. */
  origin: 'registry' | 'local';
  id: string;
  source?: string;
  at: string;
}

export async function installOrigin(version: string): Promise<InstallOrigin | null> {
  return readJson<InstallOrigin | null>(join(paths.versions(), version, ORIGIN_FILE), null).catch(() => null);
}

function normalizeRepo(uri: string): string {
  return uri
    .trim()
    .replace(/^git\+/, '')
    .replace(/^(https?:\/\/[^@]+)@.*$/, '$1')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

interface Dist {
  integrity?: string;
  attestations?: { url?: string; provenance?: { predicateType?: string } };
}

/**
 * Checks a release's SLSA provenance statement (from the registry's attestation bundle): it must describe this
 * exact package file and name Treeyard's pinned repository as the source. Returns that repository.
 * Signatures themselves are verified by `npm audit signatures`.
 */
export function checkProvenance(dist: Dist, bundle: unknown, name: string, version: string): string {
  if (!dist.attestations?.url || !dist.attestations.provenance?.predicateType?.startsWith('https://slsa.dev/provenance/')) throw new Error(`${name}@${version} has no provenance attestation`);
  const list = ((bundle as { attestations?: unknown[] })?.attestations ?? []) as Array<{ predicateType?: string; bundle?: { dsseEnvelope?: { payload?: string; payloadType?: string } } }>;
  const prov = list.find((a) => a.predicateType?.startsWith('https://slsa.dev/provenance/'));
  const env = prov?.bundle?.dsseEnvelope;
  if (!env?.payload || env.payloadType !== 'application/vnd.in-toto+json') throw new Error(`${name}@${version}'s attestation bundle has no SLSA provenance statement`);
  const st = JSON.parse(Buffer.from(env.payload, 'base64').toString('utf8')) as {
    predicateType?: string;
    subject?: Array<{ name?: string; digest?: Record<string, string> }>;
    predicate?: {
      buildDefinition?: { externalParameters?: { workflow?: { repository?: string } }; resolvedDependencies?: Array<{ uri?: string }> };
      invocation?: { configSource?: { uri?: string } };
    };
  };
  if (!st.predicateType?.startsWith('https://slsa.dev/provenance/')) throw new Error(`${name}@${version}'s provenance statement isn't SLSA provenance`);
  const purl = `pkg:npm/${name.replace(/^@/, '%40')}@${version}`;
  const sha512 = dist.integrity?.startsWith('sha512-') ? Buffer.from(dist.integrity.slice(7), 'base64').toString('hex') : null;
  if (!st.subject?.some((x) => x.name === purl && (!sha512 || x.digest?.sha512 === sha512))) throw new Error(`${name}@${version}'s provenance describes a different package`);
  const p = st.predicate ?? {};
  const repos = [p.buildDefinition?.externalParameters?.workflow?.repository, ...(p.buildDefinition?.resolvedDependencies ?? []).map((d) => d.uri), p.invocation?.configSource?.uri].filter((x): x is string => !!x);
  if (!repos.length) throw new Error(`${name}@${version}'s provenance names no source repository`);
  const bad = repos.find((r) => normalizeRepo(r) !== normalizeRepo(PINNED_REPO));
  if (bad) throw new Error(`${name}@${version} was built from ${bad}, not ${PINNED_REPO}`);
  return PINNED_REPO;
}

async function verifyRegistryProvenance(version: string, cwd: string): Promise<void> {
  const v = await runOk(['npm', 'view', `${PACKAGE}@${version}`, 'dist', '--json'], { cwd, timeoutMs: 30_000 });
  const dist = JSON.parse(v) as Dist;
  if (!dist.attestations?.url) throw new Error(`${PACKAGE}@${version} has no provenance attestation`);
  const r = await fetch(dist.attestations.url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`Can't fetch the provenance attestation of ${PACKAGE}@${version}: HTTP ${r.status}`);
  checkProvenance(dist, await r.json(), PACKAGE, version);
}

/**
 * Installs a version next to the others, with install scripts off. From the registry, the package's signatures
 * are verified (npm audit signatures) and its provenance attestation must name Treeyard's pinned repository.
 * The version `current` points to is never replaced.
 */
export async function installVersion(spec: { version?: string; source?: string; allowCurrent?: boolean }, log: (l: string) => void): Promise<string> {
  let tarball: string | null = null;
  let tmp: string | null = null;
  const local = !!spec.source || !spec.version;
  const src = spec.source ?? runningPackageDir();
  if (local) {
    if (src.endsWith('.tgz')) tarball = src;
    else {
      tmp = await mkdtemp(join(tmpdir(), 'treeyard-pack-'));
      const out = await runOk(['npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', tmp, src]);
      tarball = join(tmp, (JSON.parse(out) as Array<{ filename: string }>)[0].filename);
    }
  }
  await ensureDir(paths.home());
  const stage = await mkdtemp(join(paths.home(), 'versions-stage-'));
  try {
    await writeFile(join(stage, 'package.json'), JSON.stringify({ name: 'treeyard-machine', private: true }) + '\n');
    log(`installing ${tarball ? basename(tarball) : `${PACKAGE}@${spec.version}`} with install scripts off`);
    await runOk(['npm', 'install', '--prefix', stage, '--ignore-scripts', '--no-audit', '--no-fund', '--omit', 'dev', tarball ?? `${PACKAGE}@${spec.version}`], { timeoutMs: 10 * 60_000 });
    const version = JSON.parse(await readFile(join(stage, 'node_modules', PACKAGE, 'package.json'), 'utf8')).version as string;
    if (!local) {
      log('verifying registry signatures and the provenance attestation');
      const v = await run(['npm', 'audit', 'signatures'], { cwd: stage, timeoutMs: 120_000 });
      if (v.code !== 0) throw new Error(`Signature or provenance check failed for ${PACKAGE}@${version}: ${(v.stderr || v.stdout).trim().split('\n').slice(-3).join(' ')}`);
      await verifyRegistryProvenance(version, stage).catch((e: Error) => {
        throw new Error(`Provenance check failed for ${PACKAGE}@${version}: ${e.message}`);
      });
      log(`provenance verified: built from ${PINNED_REPO}`);
    } else log('installed from a local package; registry provenance checks do not apply');
    if (version === (await currentMachineVersion())) {
      if (spec.allowCurrent) {
        log(`${version} is already installed and running; kept as it is`);
        return version;
      }
      throw new Error(`${version} is the version the machine service runs now; it isn't replaced`);
    }
    const origin: InstallOrigin = { origin: local ? 'local' : 'registry', id: randomBytes(8).toString('hex'), source: local ? src : undefined, at: new Date().toISOString() };
    await writeFile(join(stage, ORIGIN_FILE), JSON.stringify(origin) + '\n');
    const dest = join(paths.versions(), version);
    await mkdir(paths.versions(), { recursive: true });
    await rm(dest, { recursive: true, force: true });
    await rename(stage, dest);
    return version;
  } finally {
    await rm(stage, { recursive: true, force: true });
    if (tmp) await rm(tmp, { recursive: true, force: true });
  }
}

/** The installed CLI of a version that came through the verified path (or from the configured update file). */
export async function verifiedCli(version: string, source: string | null, log: (l: string) => void): Promise<string> {
  if (version === (await currentMachineVersion())) return cliOf(version);
  const o = await installOrigin(version);
  const fromFile = source ? await packageFileVersion(source).then((v) => v === version, () => false) : false;
  if (o?.origin === 'registry' || (fromFile && o?.origin === 'local' && o.source === source)) return cliOf(version);
  await installVersion(fromFile ? { source: source! } : { version }, log);
  return cliOf(version);
}

/** Runs the installed version on its own: it must report its version and load every registered project. */
export async function healthCheck(version: string, log: (l: string) => void): Promise<void> {
  const cli = cliOf(version);
  const r = await run([process.execPath, cli, '--version'], { timeoutMs: 20_000 });
  if (r.code !== 0 || r.stdout.trim() !== version) throw new Error(`Health check failed: ${cli} --version printed “${(r.stdout || r.stderr).trim()}”`);
  const h = await run([process.execPath, cli, 'ui', '--machine', '--health-check'], { timeoutMs: 30_000, env: { TREEYARD_HOME: paths.home() } });
  if (h.code !== 0) throw new Error(`Health check failed: ${(h.stderr || h.stdout).trim().split('\n').slice(-3).join(' ')}`);
  log(`health check passed: ${h.stdout.trim()}`);
}

async function switchTo(version: string): Promise<void> {
  const tmp = `${paths.current()}.${process.pid}`;
  await rm(tmp, { force: true });
  await symlink(join(paths.versions(), version), tmp);
  await rename(tmp, paths.current());
}

async function writeUnit(): Promise<void> {
  await mkdir(unitDir(), { recursive: true });
  await mkdir(join(paths.home(), 'logs'), { recursive: true });
  await writeFile(unitFile(), unitText());
}

export async function installService(opts: { source?: string; version?: string }, log: (l: string) => void): Promise<{ version: string; url: string }> {
  await ensureDir(paths.home());
  await chmod(paths.home(), 0o700);
  const version = await installVersion({ ...opts, allowCurrent: true }, log);
  await healthCheck(version, log);
  await switchTo(version);
  await addHistory({ version, at: new Date().toISOString(), status: 'installed' });
  const st = await serviceState();
  await writeUnit();
  log(`wrote ${unitFile()}`);
  const m = await serviceManager('enable');
  log(m.ok ? 'service enabled and started' : `couldn't start the service: ${m.detail}`);
  return { version, url: `http://127.0.0.1:${st.port}/?t=${st.token}` };
}

export async function uninstallService(log: (l: string) => void): Promise<void> {
  const m = await serviceManager('disable');
  log(m.detail);
  await rm(unitFile(), { force: true });
  log(`removed ${unitFile()}; installed versions stay in ${paths.versions()}`);
}

export async function serviceStatus(): Promise<{ installed: boolean; running: boolean; detail: string; version: string | null; url: string | null }> {
  const installed = await exists(unitFile());
  const st = installed ? await serviceState() : null;
  const m = installed ? await serviceManager('status') : { ok: false, detail: 'not installed' };
  let running = m.ok;
  if (st) running = (await fetch(`http://127.0.0.1:${st.port}/`, { signal: AbortSignal.timeout(1500) }).then((r) => r.status === 401 || r.ok, () => false)) || (m.ok && !!process.env.TREEYARD_SERVICE_DIR);
  return { installed, running, detail: m.detail, version: await currentMachineVersion(), url: st ? `http://127.0.0.1:${st.port}/?t=${st.token}` : null };
}

export async function machineInfo() {
  const s = await readSettings();
  return { version: await currentMachineVersion(), previous: await previousVersion(), history: await history(), autoUpdate: !!s.autoUpdate };
}

// ---------- updates ----------

async function registryTimes(): Promise<Record<string, string>> {
  const r = await run(['npm', 'view', 'treeyard', 'time', '--json'], { timeoutMs: 15_000 }).catch(() => null);
  return r && r.code === 0 ? JSON.parse(r.stdout) : {};
}

/** Projects whose pinned version would fall outside the new version's range; an update waits for them. */
export async function projectsOutOfRange(roots: string[], version: string): Promise<string[]> {
  const out: string[] = [];
  for (const root of roots) {
    const pin = await pinnedVersion(root);
    if (!compatible(pin.installed ?? pin.range, version)) out.push(`${basename(root)} (pins ${pin.installed ?? pin.range})`);
  }
  return out;
}

/**
 * Updates the machine service: verify, install next to the current version, health check, back up the
 * registry, switch over and restart. The previous version stays for rollback; nothing is changed on failure.
 */
/** Creates, removals and other changes running in any Treeyard process, from their journals. */
export async function runningOperations(): Promise<string[]> {
  const dir = join(paths.home(), 'journal');
  const files = await readdir(dir).catch(() => [] as string[]);
  const out: string[] = [];
  for (const f of files) {
    const j = await readJson<{ op: string; key: string; pid: number; started?: string; steps: Array<{ status: string }> } | null>(join(dir, f), null).catch(() => null);
    if (!j || j.pid === process.pid || !j.steps.some((s) => s.status === 'running')) continue;
    if (pidAlive(j.pid, j.started)) out.push(`${j.op} of ${j.key}`);
  }
  return out;
}

export interface ConfigChange {
  root: string;
  name: string;
  applied: Array<{ id: string; describe: string }>;
  diff: Array<{ t: '+' | '-' | ' '; s: string }>;
}

export interface PreparedUpdate {
  version: string;
  current: string;
  breaking: boolean;
  /** How the new version would migrate each registered project's treeyard.config.ts. */
  changes: ConfigChange[];
}

/** Asks an installed version how it would migrate each project's config, without changing anything. */
export async function configChanges(version: string, roots: string[]): Promise<ConfigChange[]> {
  const out: ConfigChange[] = [];
  for (const root of roots) {
    const r = await run([process.execPath, cliOf(version), 'migrate', '--check', '--json', '--cwd', root], { timeoutMs: 30_000 });
    if (!r.stdout.trim().startsWith('{')) continue;
    const j = JSON.parse(r.stdout) as { name: string; applied: ConfigChange['applied']; diff: ConfigChange['diff'] };
    if (j.applied.length) out.push({ root, name: j.name, applied: j.applied, diff: j.diff });
  }
  return out;
}

/**
 * First half of an update: verify and install next to the current version, health-check it, and collect the
 * config diff it would make in each project. Nothing switches yet.
 */
interface Prepared {
  version: string;
  id: string;
}

/**
 * Whether an installed version may be used without installing it again: one verified from the registry, or, when
 * switching to what the last prepare staged, that exact install.
 */
async function reusable(version: string, allowPrepared: boolean): Promise<boolean> {
  if (!(await exists(cliOf(version)))) return false;
  const o = await installOrigin(version);
  if (o?.origin === 'registry') return true;
  if (!allowPrepared || !o) return false;
  const p = await readJson<Prepared | null>(paths.updatePrepared(), null).catch(() => null);
  return p?.version === version && p.id === o.id;
}

export async function prepareUpdate(target: string, opts: { source?: string; reusePrepared?: boolean }, log: (l: string) => void, roots: string[]): Promise<PreparedUpdate> {
  const busy = await runningOperations();
  if (busy.length) throw new Error(`Waiting for quiet: ${busy.join(', ')} is in progress. Stacks keep running either way; try again when it finishes`);
  const current = (await currentMachineVersion()) ?? JSON.parse(await readFile(join(runningPackageDir(), 'package.json'), 'utf8')).version;
  if (!opts.source) {
    const out = await projectsOutOfRange(roots, target);
    if (out.length) throw new Error(`Blocked: ${out.join(', ')} would be outside ${target}’s range. Update those projects’ pins first`);
  }
  const installed = !opts.source && (await reusable(target, !!opts.reusePrepared)) ? target : await installVersion(opts.source ? { source: opts.source } : { version: target }, log);
  try {
    const out = await projectsOutOfRange(roots, installed);
    if (out.length) throw new Error(`Blocked: ${out.join(', ')} would be outside ${installed}’s range. Update those projects’ pins first`);
    await healthCheck(installed, log);
  } catch (e) {
    if (installed !== current) await rm(join(paths.versions(), installed), { recursive: true, force: true });
    await addHistory({ version: installed, at: new Date().toISOString(), status: 'failed' });
    throw e;
  }
  const o = await installOrigin(installed);
  if (o) await writeJsonAtomic(paths.updatePrepared(), { version: installed, id: o.id } satisfies Prepared);
  const changes = await configChanges(installed, roots);
  if (changes.length) log(`${installed} migrates the config of ${changes.map((c) => c.name).join(', ')}`);
  return { version: installed, current, breaking: breaking(current, installed), changes };
}

/**
 * Updates the machine service: prepare (verify, install, health check, config diff), then back up the
 * registry, switch over and restart. A breaking version or a config change needs `ack`; the previous version
 * stays for rollback, and nothing switches on failure.
 */
export async function machineUpdate(target: string, opts: { ack?: boolean; source?: string; registryOnly?: boolean }, log: (l: string) => void, roots: string[]): Promise<PreparedUpdate> {
  const prep = await prepareUpdate(target, { source: opts.source, reusePrepared: !opts.source && !opts.registryOnly }, log, roots);
  if ((prep.breaking || prep.changes.length) && !opts.ack) {
    const what = [prep.breaking ? `${prep.version} may break configs written for ${prep.current}` : '', prep.changes.length ? `it migrates treeyard.config.ts in ${prep.changes.map((c) => c.name).join(', ')}` : ''].filter(Boolean).join(', and ');
    throw Object.assign(new Error(`Confirm first: ${what}. Read the release notes and the config diff`), { prepared: prep });
  }
  if (await exists(paths.registry())) {
    await copyFile(paths.registry(), `${paths.registry()}.before-${prep.version}.bak`);
    log('backed up the registry; the new version reads the current format');
  }
  await switchTo(prep.version);
  await unlink(paths.updatePrepared()).catch(() => {});
  await addHistory({ version: prep.version, at: new Date().toISOString(), status: 'installed' });
  log(`switched to ${prep.version}; ${prep.current} stays installed for rollback`);
  if (prep.changes.length) log(`run \`ty migrate\` in ${prep.changes.map((c) => c.root).join(', ')} and commit the result`);
  if (await exists(unitFile())) setTimeout(() => void serviceManager('restart'), 1000);
  return prep;
}

export async function machineRollback(log: (l: string) => void): Promise<{ version: string }> {
  const prev = await previousVersion();
  const cur = await currentMachineVersion();
  if (!prev) throw new Error('No previous version is installed');
  await healthCheck(prev, log);
  await switchTo(prev);
  await addHistory({ version: prev, at: new Date().toISOString(), status: `rolled back from ${cur}` });
  log(`rolled back to ${prev}; workspaces created meanwhile are kept`);
  if (await exists(unitFile())) setTimeout(() => void serviceManager('restart'), 1000);
  return { version: prev };
}

let lastAuto = 0;

/** Opt-in: installs patch releases at least 3 days old, only while nothing is running. */
export async function autoUpdate(log: (l: string) => void, roots: string[], busy: () => boolean): Promise<string | null> {
  const s = await readSettings();
  if (!s.autoUpdate || !s.updateCheck || Date.now() - lastAuto < 6 * 3600_000) return null;
  lastAuto = Date.now();
  const current = await currentMachineVersion();
  if (!current) return null;
  const times = await registryTimes();
  const candidates = Object.keys(times)
    .filter((v) => parseVersion(v) && isPatch(current, v) && !v.includes('-'))
    .filter((v) => Date.now() - Date.parse(times[v]) >= 3 * 86400_000)
    .sort((a, b) => semverCompare(b, a));
  if (!candidates.length || busy()) return null;
  await machineUpdate(candidates[0], { registryOnly: true }, log, roots);
  return candidates[0];
}

