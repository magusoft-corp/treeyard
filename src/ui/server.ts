import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform } from 'node:os';
import { Project, type CreateInput } from '../core/project.js';
import type { ProgressEvent } from '../core/journal.js';
import { StepFailed } from '../core/journal.js';
import * as M from '../core/machine.js';
import { PortForwarder, isLoopback, lanAddresses, networkHosts, networkToken, rotateNetworkToken } from '../core/network.js';
import { dockerInfo, ownedContainers } from '../core/compose.js';
import { ConfigError, limits } from '../core/config.js';
import { start as spawnProc, which, quote } from '../core/exec.js';
import { readJournal } from '../core/journal.js';
import type { Runtime } from '../core/registry.js';
import { addProject, listProjects, pinnedVersion, projectId, removeProject } from '../core/projects.js';
import { autoUpdate, compatible, machineInfo, machineRollback, machineUpdate, prepareUpdate } from '../core/service.js';

const UI_DIR = fileURLToPath(new URL('../../ui/', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

type OpEvent = ProgressEvent | { type: 'line'; line: string } | { type: 'result'; data: unknown };

interface Op {
  id: string;
  kind: string;
  key?: string;
  events: OpEvent[];
  listeners: Set<(e: OpEvent) => void>;
  done: boolean;
  ok?: boolean;
  abort: AbortController;
}

export interface ServeOptions {
  port: number;
  open: boolean;
  host?: string;
  token?: string;
  quiet?: boolean;
  /** Serve every registered project (the machine service) instead of one. */
  machine?: boolean;
  /** Project to show first. */
  focus?: string;
  /** The desktop app: every registered project like the machine service, but updates come as new installers, not from npm. */
  desktop?: boolean;
  /** The desktop app's over-the-air updater. */
  desktopUpdate?: DesktopUpdater;
  /** Accept other machines on the network for this run; left out, the `network` setting decides. */
  network?: boolean;
}

export interface DesktopUpdater {
  state(): { supported: boolean; kind: string | null; status: string; version: string | null; percent: number; error: string | null };
  check(force?: boolean): Promise<void>;
  install(): void;
}

/** What a network session may not do: anything that acts on the host's own desktop, settings or trust. */
export function hostOnly(method: string, path: string): boolean {
  if (path === '/api/agents' || path.startsWith('/api/agents/') || path.startsWith('/api/machine/') || path.startsWith('/api/desktop/') || path.startsWith('/api/projects') || path === '/api/settings' || path.startsWith('/api/fs/') || path === '/api/config') return true;
  if (method === 'POST' && (path === '/api/trust' || path === '/api/network' || path.startsWith('/api/network/') || path === '/api/orphans/prune' || path === '/api/caches/remove')) return true;
  if (path === '/api/updates/preview') return true;
  return /^\/api\/workspaces\/[^/]+\/(code|terminal|debug|agent)$/.test(path);
}

export async function serve(initial: Project | null, o: ServeOptions) {
  if (o.desktop) o = { ...o, machine: true };
  const projects = new Map<string, Project>();
  const load = async () => {
    const entries = o.machine ? await listProjects() : [];
    const roots = [...(initial ? [initial.root] : []), ...entries.map((e) => e.root)];
    for (const root of [...new Set(roots)]) {
      const id = projectId(root);
      if (projects.has(id)) continue;
      const p = root === initial?.root ? initial : await Project.open(root).catch(() => null);
      if (p) projects.set(id, p);
    }
    for (const id of [...projects.keys()]) if (o.machine && !entries.some((e) => e.id === id) && projects.get(id) !== initial) projects.delete(id);
  };
  await load();
  const defaultId = () => (o.focus && projects.has(o.focus) ? o.focus : [...projects.keys()][0]);
  const pick = async (url: URL): Promise<{ id: string; p: Project }> => {
    let id = url.searchParams.get('project') || defaultId();
    if (o.machine && (!id || !projects.has(id))) {
      await load();
      id = url.searchParams.get('project') || defaultId();
    }
    const p = id ? projects.get(id) : undefined;
    if (!p || !id) throw Object.assign(new Error(o.machine ? 'No such project; add one with ty project add <path>' : 'No project'), { status: 404 });
    return { id, p };
  };
  const reload = async (id: string) => {
    const p = await Project.open(projects.get(id)!.root);
    projects.set(id, p);
    return p;
  };
  const token = o.token ?? randomBytes(24).toString('hex');
  const ops = new Map<string, Op>();
  let port = o.port;
  let mem: { limit: number; used: number; perStack: Record<string, number> } = { limit: 0, used: 0, perStack: {} };
  let memAt = 0;
  const refreshMem = async () => {
    memAt = Date.now();
    mem = await M.memory().catch(() => mem);
  };
  let upd: Awaited<ReturnType<typeof M.checkUpdate>> | null = null;
  let updAt = 0;
  const updateInfo = () => {
    if (Date.now() - updAt > 3600_000) {
      updAt = Date.now();
      M.checkUpdate([...projects.values()][0] ?? null).then((u) => (upd = u), () => {});
    }
    return upd;
  };
  const diskInfo = new Map<string, { at: number; sizes: Record<string, { folder: number; volumes: number }> }>();
  const diskSizes = (id: string, p: Project) => {
    const e = diskInfo.get(id) ?? { at: 0, sizes: {} };
    if (Date.now() - e.at > 5 * 60_000 && p.loaded) {
      e.at = Date.now();
      diskInfo.set(id, e);
      M.disk(p).then((d) => (e.sizes = d), () => {});
    }
    return e.sizes;
  };
  const memory = () => {
    if (Date.now() - memAt > 8000) void refreshMem();
    return mem;
  };

  /** Installed agents without Treeyard, offered once in the UI; refreshed at most every minute. */
  let agentHint: { at: number; list: Array<{ id: string; name: string }> } | null = null;
  const agentSuggestion = () => {
    if (!agentHint || Date.now() - agentHint.at > 60_000) {
      const hint = { at: Date.now(), list: agentHint?.list ?? [] };
      agentHint = hint;
      import('../core/agents.js')
        .then((A) => A.suggestions())
        .then((l) => (hint.list = l.map((c) => ({ id: c.id, name: c.name }))), () => {});
    }
    return agentHint.list;
  };
  const agentsView = async () => {
    const A = await import('../core/agents.js');
    const command = A.detectCommand();
    const env = A.currentEnv();
    const rows = (await A.statuses(env))
      .filter((s) => s.installed || s.registration.kind === 'unreadable')
      .map((s) => ({ id: s.client.id, name: s.client.name, config: A.tilde(s.config, env.home), ...A.rowState(s, command) }));
    return {
      available: !!command,
      note: command ? '' : 'This copy of Treeyard has no built dist/cli.js for agents to start, so agents can’t be set up from here.',
      command: command ? A.displayCommand(command) : null,
      snippet: A.snippet(command ?? { command: 'npx', args: ['ty', 'mcp'] }),
      rows,
      pending: rows.some((r) => A.pending(r.state)),
    };
  };

  const newOp = (kind: string, key: string | undefined, fn: (emit: (e: OpEvent) => void, signal: AbortSignal) => Promise<unknown>): Op => {
    const op: Op = { id: randomBytes(8).toString('hex'), kind, key, events: [], listeners: new Set(), done: false, abort: new AbortController() };
    const emit = (e: OpEvent) => {
      op.events.push(e);
      if (op.events.length > 5000) op.events.splice(0, op.events.length - 5000);
      for (const l of op.listeners) l(e);
    };
    ops.set(op.id, op);
    fn(emit, op.abort.signal).then(
      (data) => {
        op.ok = true;
        if (!op.events.some((e) => e.type === 'done')) emit({ type: 'done', ok: true, logFile: '' });
        emit({ type: 'result', data: data ?? null });
      },
      (err: Error) => {
        op.ok = false;
        const logFile = err instanceof StepFailed ? err.logFile : '';
        if (!op.events.some((e) => e.type === 'done')) emit({ type: 'done', ok: false, error: err.message, logFile });
        emit({ type: 'result', data: { error: err.message } });
      },
    ).finally(() => {
      op.done = true;
      // A stack that just started or stopped changes which ports are forwarded.
      forward().catch(() => {});
      setTimeout(() => ops.delete(op.id), 30 * 60_000);
    });
    return op;
  };

  const lineOp = (kind: string, key: string, fn: (line: (l: string) => void, signal: AbortSignal) => Promise<unknown>) =>
    newOp(kind, key, (emit, signal) => fn((l) => emit({ type: 'line', line: l }), signal));

  const settings0 = await M.readSettings();
  const net = { enabled: o.network ?? !!settings0.network, ports: !!settings0.networkPorts, hosts: settings0.networkHosts ?? [], token: '' };
  if (net.enabled) net.token = await networkToken();
  const forwarder = new PortForwarder();
  const sockets = new Set<Socket>();
  let closed = false;
  const isRemote = (req: IncomingMessage) => !isLoopback(req.socket.remoteAddress);
  const dropRemote = () => {
    for (const s of sockets) if (!isLoopback(s.remoteAddress)) s.destroy();
  };
  // Only ports Docker really publishes for Treeyard's own running containers: a port a workspace merely reserves
  // may be held by some other program on this machine, which must not be exposed.
  const listeningPorts = async (): Promise<number[]> => [...new Set((await ownedContainers()).filter((c) => c.state === 'running').flatMap((c) => c.ports))];
  const forward = async () => {
    const on = () => net.enabled && net.ports && !closed;
    const ports = on() ? await listeningPorts().catch(() => []) : [];
    // Asked again after the wait: the switch may have been turned off meanwhile.
    if (!on()) return forwarder.close();
    await forwarder.reconcile(ports.filter((x) => x !== port));
  };
  const listen = (host: string) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  const bindHost = () => (net.enabled ? '0.0.0.0' : (o.host ?? '127.0.0.1'));
  const applyNetwork = async (patch: { enabled?: boolean; ports?: boolean }) => {
    const was = net.enabled;
    if (patch.ports !== undefined) net.ports = patch.ports;
    if (patch.enabled !== undefined && patch.enabled !== was) {
      if (patch.enabled && !net.token) net.token = await networkToken();
      net.enabled = patch.enabled;
      // Open connections of this machine stay; only the listening address changes.
      server.close();
      try {
        await listen(bindHost());
      } catch (e) {
        net.enabled = was;
        await listen(bindHost());
        throw e;
      }
      if (!net.enabled) dropRemote();
    }
    await forward();
  };
  const networkLinks = () => (net.enabled ? lanAddresses().map((a) => `http://${a}:${port}/?t=${net.token}`) : []);
  const networkView = (remote: boolean) => ({
    enabled: net.enabled,
    ports: net.ports,
    links: remote ? [] : networkLinks(),
    hosts: remote || !net.enabled ? [] : networkHosts(net.hosts),
    warning: `Treeyard serves plain HTTP, without encryption: use this only on a network you trust, or over a VPN such as Tailscale. Anyone with the link controls the workspaces on this machine.${net.ports ? ' Forwarded stack ports have no password at all: every device on the network can open them.' : ''}`,
  });

  const allowedHosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`, ...(net.enabled ? networkHosts(net.hosts).map((h) => `${h}:${port}`) : [])]);

  /** A connection from this machine takes only the local token, one from the network only the network token. */
  const tokenFor = (req: IncomingMessage) => (isRemote(req) ? (net.enabled ? net.token : '') : token);
  // Another Treeyard on this machine may rotate the shared network token; the old link must stop working here too.
  const followToken = async () => {
    if (!net.enabled) return;
    const t = await networkToken().catch(() => net.token);
    if (t !== net.token) {
      net.token = t;
      dropRemote();
    }
  };
  const authed = (req: IncomingMessage, url: URL): boolean => {
    const given = String(req.headers['x-ty-token'] ?? (req.method === 'GET' ? (url.searchParams.get('t') ?? '') : ''));
    const a = Buffer.from(given);
    const b = Buffer.from(tokenFor(req));
    return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  };

  const send = (res: ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(text);
  };

  const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    let s = '';
    for await (const chunk of req) {
      s += chunk;
      if (s.length > 1e6) throw new Error('Body too large');
    }
    if (!s) return {};
    let v: unknown;
    try {
      v = JSON.parse(s);
    } catch {
      throw Object.assign(new Error('Body is not valid JSON'), { status: 400 });
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('Body must be a JSON object'), { status: 400 });
    return v as Record<string, unknown>;
  };

  const sse = (res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.on('error', () => {});
    return (data: unknown) => {
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
  };

  const state = async (id: string, p: Project, remote: boolean) => {
    const docker = await dockerInfo();
    let registryError: string | null = null;
    const ws = p.loaded
      ? await p.list({ git: false }).catch((e: Error) => {
          registryError = e.message;
          return [];
        })
      : [];
    const trust = p.loaded ? await p.trustReview() : null;
    const recs = p.loaded && !registryError ? await p.records() : [];
    const merged: string[] = [];
    for (const r of recs) if (await p.mergedState(r).catch(() => false)) merged.push(r.key);
    const failed = ws.filter((w) => w.state === 'failed' || w.state === 'removing');
    const m = docker.ok ? memory() : { limit: 0, used: 0, perStack: {} };
    const orphanList = docker.ok ? await M.orphans() : [];
    const update = updateInfo();
    return {
      version: await M.treeyardVersion(),
      project: { name: p.name, root: p.root, wsDir: p.loaded ? p.wsDir : null, configError: p.configError, ty: await p.ty(), tracker: p.loaded?.config.tracker ?? null },
      docker: docker.ok ? { ok: true, version: docker.version, os: docker.os } : { ok: false, error: docker.error },
      workspaces: ws,
      merged,
      failed: failed.map((w) => w.key),
      rolledBack: p.loaded ? await p.rolledBack().catch(() => []) : [],
      trust: trust ? { trusted: trust.trusted, firstTime: trust.firstTime, changes: trust.changes } : null,
      memory: m,
      disk: diskSizes(id, p),
      mode: o.desktop ? 'desktop' : o.machine ? 'machine' : 'project',
      remote,
      network: { enabled: net.enabled, ports: net.ports },
      projectId: id,
      projects: await Promise.all(
        [...projects.entries()].map(async ([pid, x]) => {
          const pin = await pinnedVersion(x.root);
          const version = await M.treeyardVersion();
          return { id: pid, name: x.name, root: x.root, pinned: pin.installed ?? pin.range ?? null, compatible: !o.machine || compatible(pin.installed ?? pin.range, version) };
        }),
      ),
      machine: o.machine ? await machineInfo() : null,
      limits: p.loaded ? limits(p.loaded.config) : null,
      orphans: orphanList.length,
      update,
      desktopUpdate: o.desktopUpdate && !remote ? o.desktopUpdate.state() : null,
      ops: [...ops.values()].filter((x) => !x.done).map((x) => ({ id: x.id, kind: x.kind, key: x.key })),
      registryError,
      settings: await M.readSettings(),
      agents: { suggestion: remote ? [] : agentSuggestion() },
    };
  };

  const route = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const m = req.method ?? 'GET';
    const path = url.pathname;
    const remote = isRemote(req);
    if (remote && hostOnly(m, path)) return send(res, 403, { error: 'Not available in a network session; do this in Treeyard on the machine itself' });
    const body = m === 'POST' ? await readBody(req) : {};
    if (path === '/api/network' && m === 'GET') return send(res, 200, networkView(remote));
    if (path === '/api/network' && m === 'POST') {
      await applyNetwork({ enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined, ports: typeof body.ports === 'boolean' ? body.ports : undefined });
      // Only what was asked for is saved, so a one-off `ty ui --network` doesn't become the setting.
      await M.writeSettings({ ...(typeof body.enabled === 'boolean' ? { network: net.enabled } : {}), ...(typeof body.ports === 'boolean' ? { networkPorts: net.ports } : {}) });
      return send(res, 200, networkView(false));
    }
    if (path === '/api/network/rotate' && m === 'POST') {
      net.token = await rotateNetworkToken();
      dropRemote();
      return send(res, 200, networkView(false));
    }
    // Machine-wide routes: projects and updates of the machine service.
    if (path === '/api/projects' && m === 'POST') {
      const e = await addProject(String(body.path), (await Project.open(String(body.path))).name);
      await load();
      return send(res, 200, e);
    }
    // Folder picker and setup of new projects: they read names and files, and never load a project's config.
    if (path === '/api/fs/list' && m === 'GET') return send(res, 200, await (await import('../core/setup.js')).listDirs(url.searchParams.get('dir') ?? undefined));
    if (path === '/api/projects/detect' && m === 'GET') return send(res, 200, await (await import('../core/setup.js')).detectProject(String(url.searchParams.get('dir'))));
    if (path === '/api/projects/setup' && m === 'POST') {
      const S = await import('../core/setup.js');
      const det = await S.detectProject(String(body.path));
      await S.writeNewConfig(det.root, body.config as never);
      const e = await addProject(det.root, (await Project.open(det.root)).name);
      await load();
      return send(res, 200, e);
    }
    if (path === '/api/projects/remove' && m === 'POST') {
      await removeProject(String(body.id));
      projects.delete(String(body.id));
      return send(res, 200, { ok: true });
    }
    if ((path === '/api/machine/update' || path === '/api/machine/prepare') && m === 'POST') {
      if (o.desktop) return send(res, 400, { error: 'The desktop app updates with a new installer, not from here' });
      if (!o.machine) return send(res, 400, { error: 'Updates install from the UI only in the machine service; in a project, bump the dev dependency' });
      const busy = [...ops.values()].some((x) => !x.done);
      if (busy) return send(res, 409, { error: 'Waiting for running operations to finish' });
      const roots = [...projects.values()].map((x) => x.root);
      const source = (await M.updateSource()) ?? undefined;
      const fn = path.endsWith('prepare') ? (line: (l: string) => void) => prepareUpdate(String(body.version), { source }, line, roots) : (line: (l: string) => void) => machineUpdate(String(body.version), { ack: !!body.ack, source }, line, roots);
      return send(res, 202, { op: newOp('update', undefined, (emit) => fn((l) => emit({ type: 'line', line: l }))).id });
    }
    if (path === '/api/desktop/update' && m === 'GET') return send(res, 200, o.desktopUpdate?.state() ?? null);
    if (path === '/api/desktop/update' && m === 'POST') {
      if (!o.desktopUpdate) return send(res, 400, { error: 'Only the desktop app updates itself' });
      if (body.action === 'install') o.desktopUpdate.install();
      else void o.desktopUpdate.check(true);
      return send(res, 202, o.desktopUpdate.state());
    }
    if (path === '/api/machine/rollback' && m === 'POST') {
      if (!o.machine || o.desktop) return send(res, 400, { error: 'Only the machine service rolls back' });
      return send(res, 202, { op: newOp('rollback', undefined, (emit) => machineRollback((l) => emit({ type: 'line', line: l }))).id });
    }
    const opm = /^\/api\/ops\/([a-f0-9]+)(?:\/(events|cancel))?$/.exec(path);
    if (opm) {
      const op = ops.get(opm[1]);
      if (!op) return send(res, 404, { error: 'No such operation' });
      if (opm[2] === 'cancel' && m === 'POST') {
        op.abort.abort();
        return send(res, 200, { ok: true });
      }
      if (opm[2] === 'events') {
        const write = sse(res);
        for (const e of op.events) write(e);
        if (op.done || op.events.some((e) => e.type === 'result')) return void res.end();
        const l = (e: OpEvent) => {
          write(e);
          if (e.type === 'result') {
            op.listeners.delete(l);
            res.end();
          }
        };
        op.listeners.add(l);
        req.on('close', () => op.listeners.delete(l));
        return;
      }
      return send(res, 200, { id: op.id, kind: op.kind, key: op.key, done: op.done, ok: op.ok });
    }
    if (path === '/api/agents' && m === 'GET') return send(res, 200, await agentsView());
    if (path === '/api/agents/register' && m === 'POST') {
      const A = await import('../core/agents.js');
      const command = A.detectCommand();
      if (!command) return send(res, 409, { error: 'Treeyard has no built dist/cli.js for agents to start; run npm run build' });
      const env = A.currentEnv();
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      const results = [];
      for (const id of ids) {
        const c = A.client(id);
        if (!c) {
          results.push({ id, name: id, ok: false, error: 'Unknown agent' });
          continue;
        }
        try {
          results.push({ id, name: c.name, ok: true, change: await A.register(c, env, command) });
        } catch (e) {
          results.push({ id, name: c.name, ok: false, error: (e as Error).message });
        }
      }
      await A.remember({ offered: ids, registered: results.filter((r) => r.ok).map((r) => r.id) });
      agentHint = null;
      return send(res, 200, { results });
    }
    if (path === '/api/agents/unregister' && m === 'POST') {
      const A = await import('../core/agents.js');
      const c = A.client(String(body.id));
      if (!c) return send(res, 404, { error: 'Unknown agent' });
      const change = await A.unregister(c, A.currentEnv());
      await A.remember({ removed: [c.id] });
      return send(res, 200, { change });
    }
    if (path === '/api/agents/dismiss' && m === 'POST') {
      const A = await import('../core/agents.js');
      await A.remember({ offered: Array.isArray(body.ids) ? body.ids.map(String) : [] });
      agentHint = null;
      return send(res, 200, { ok: true });
    }
    if (path === '/api/state' && o.machine && !projects.size) {
      await load();
      if (!projects.size) return send(res, 404, { error: 'No projects yet; add one with ty project add <path>', noProjects: true });
    }
    const { id, p } = await pick(url);
    const wsm = /^\/api\/workspaces\/([^/]+)(?:\/([a-z-]+))?$/.exec(path);
    let key = '';
    try {
      key = wsm ? decodeURIComponent(wsm[1]) : '';
    } catch {
      return send(res, 400, { error: 'Bad workspace key' });
    }
    const action = wsm?.[2] ?? '';

    if (path === '/api/state' && m === 'GET') return send(res, 200, await state(id, p, remote));
    if (path === '/api/reload' && m === 'POST') {
      const np = await reload(id);
      return send(res, 200, { ok: true, configError: np.configError });
    }
    if (m === 'POST' && o.machine) {
      const pin = await pinnedVersion(p.root);
      const version = await M.treeyardVersion();
      if (!compatible(pin.installed ?? pin.range, version)) return send(res, 409, { error: `${p.name} pins treeyard ${pin.installed ?? pin.range ?? '?'}, outside this machine service's ${version}; upgrade the project or the service` });
    }
    if (path === '/api/config' && m === 'GET') {
      // Read the file as it is now, so the values shown are the ones the hash covers.
      const np = await reload(id);
      if (!np.loaded) return send(res, 409, { error: np.configError ?? 'The config doesn’t load' });
      return send(res, 200, await (await import('../core/configEdit.js')).readEditable(np.loaded.file, np.loaded.config));
    }
    if (path === '/api/config' && m === 'POST') {
      if (!p.loaded) return send(res, 409, { error: p.configError ?? 'The config doesn’t load' });
      const E = await import('../core/configEdit.js');
      const ops = Array.isArray(body.ops) ? (body.ops as Array<{ path: string[]; value?: unknown }>) : [];
      const saved = await E.saveConfig(p.loaded.file, String(body.hash), ops, { canRename: !(await p.records()).length });
      const np = await reload(id);
      if (np.loaded && np.name !== p.name) await addProject(np.root, np.name);
      return send(res, 200, { hash: saved.hash, configError: np.configError });
    }
    if (path === '/api/new' && m === 'GET') {
      const c = p.config;
      const mem = memory();
      return send(res, 200, {
        base: c.base ?? 'main',
        wsDir: p.wsDir,
        rootBases: await p.bases('root'),
        repos: await Promise.all(Object.entries(c.repos ?? {}).map(async ([name, r]) => ({ name, path: r.path, base: r.base ?? c.base ?? 'main', bases: await p.bases(name).catch(() => [r.base ?? c.base ?? 'main']), services: r.services ?? [], available: await p.repoAvailable(name) }))),
        services: Object.entries(c.compose?.services ?? {}).map(([name, s]) => ({ name, optional: s.optional ?? null, host: !!s.host, memory: s.memory ?? null })),
        memoryFree: mem.limit ? Math.max(0, mem.limit - mem.used) : null,
        cache: c.cache ?? true,
        debug: (c.debug ?? []).length,
        ty: await p.ty(),
      });
    }
    if (path === '/api/plan' && m === 'POST') return send(res, 200, await p.plan(body as unknown as CreateInput));
    if (path === '/api/workspaces' && m === 'POST') {
      const input = body as unknown as CreateInput;
      if (!String(input.key ?? '').trim()) input.autoKey = true;
      input.key = await p.resolveKey(input);
      const op = newOp('create', input.key, (emit, signal) => p.create(input, emit, signal));
      return send(res, 202, { op: op.id, key: input.key });
    }
    if (wsm) {
      if (!action && m === 'GET') {
        const st = await p.status(key);
        const env = await p.env(key).catch(() => null);
        return send(res, 200, { ...st, env, tracker: p.loaded?.config.tracker?.replace('{key}', encodeURIComponent(key)) ?? null });
      }
      if (action === 'remove-plan' && m === 'GET') return send(res, 200, await p.removePlan(key));
      if (action === 'env' && m === 'GET') return send(res, 200, await p.env(key));
      if (action === 'commands' && m === 'GET') return send(res, 200, await p.commandsOf(key));
      if (action === 'snapshots' && m === 'GET') return send(res, 200, await p.listSnapshots(key));
      if (action === 'diff' && m === 'GET') return send(res, 200, await p.diff(key, { stat: url.searchParams.get('stat') === '1' }));
      if (action === 'prs' && m === 'GET') return send(res, 200, await p.pullRequests(key));
      if (action === 'cache-keys' && m === 'GET') return send(res, 200, await p.cacheKeys(key));
      if (action === 'last-test' && m === 'GET') return send(res, 200, { lines: await p.lastTestOutput(key) });
      if (action === 'journal' && m === 'GET') return send(res, 200, await readJournal(p.config.name, key));
      if (action === 'rolled-back-log' && m === 'GET') return send(res, 200, { lines: await p.rolledBackLog(key) });
      if (action === 'logs' && m === 'GET') {
        const write = sse(res);
        const ac = new AbortController();
        req.on('close', () => ac.abort());
        const service = url.searchParams.get('service') || undefined;
        await p.logs(key, service, { follow: url.searchParams.get('follow') === '1', tail: 300 }, (l) => write({ line: l }), ac.signal).catch((e: Error) => write({ error: e.message }));
        write({ end: true });
        return void res.end();
      }
      if (m !== 'POST') return send(res, 405, { error: 'Method not allowed' });
      switch (action) {
        case 'start':
          return send(res, 202, { op: lineOp('start', key, (line) => p.start(key, { cache: body.cache as boolean | undefined, force: !!body.force }, line)).id });
        case 'stop':
          return send(res, 202, { op: lineOp('stop', key, (line) => p.stop(key, line)).id });
        case 'seed':
          return send(res, 202, { op: lineOp('seed', key, (line) => p.seed(key, line, { fresh: !!body.fresh })).id });
        case 'snapshot-save':
          return send(res, 202, { op: lineOp('snapshot', key, (line) => p.saveSnapshot(key, String(body.name), line)).id });
        case 'snapshot-restore':
          return send(res, 202, { op: lineOp('restore', key, (line) => p.restoreSnapshot(key, String(body.name), line)).id });
        case 'snapshot-rm':
          await p.removeSnapshot(key, String(body.name));
          return send(res, 200, { ok: true });
        case 'test':
          return send(res, 202, { op: lineOp('test', key, (line, signal) => p.test(key, String(body.pattern ?? ''), line, signal)).id });
        case 'run': {
          const args = Array.isArray(body.args) ? (body.args as unknown[]).map(String) : [];
          return send(res, 202, { op: lineOp('run', key, (line, signal) => p.runCommand(key, String(body.name), args, line, signal)).id });
        }
        case 'check':
          return send(res, 202, { op: lineOp('check', key, (line, signal) => p.check(key, line, signal)).id });
        case 'fetch':
          return send(res, 200, { repos: await p.fetch(key) });
        case 'pull':
          return send(res, 200, { repos: await (await import('../core/pulls.js')).pullUpdates(p, key) });
        case 'resume':
          return send(res, 202, { op: newOp('create', key, (emit, signal) => p.resumeCreate(key, emit, signal)).id });
        case 'rollback':
          return send(res, 202, { op: newOp('rollback', key, (emit) => p.rollbackCreate(key, emit)).id });
        case 'dismiss':
          await p.dismissRolledBack(key);
          return send(res, 200, { ok: true });
        case 'remove':
          return send(res, 202, { op: newOp('remove', key, (emit) => p.remove(key, { resume: !!body.resume }, emit)).id });
        case 'add-repo':
          return send(res, 202, { op: newOp('add-repo', key, (emit) => p.addRepo(key, body as never, emit)).id });
        case 'set':
          return send(res, 200, await p.setRuntime(key, String(body.service), body.runtime as Runtime));
        case 'port':
          return send(res, 200, await p.setPort(key, String(body.env), Number(body.port)));
        case 'cache':
          return send(res, 200, await p.setCache(key, !!body.cache));
        case 'code': {
          const mode = body.mode === 'folder' ? 'folder' : 'workspace';
          if (mode === 'workspace') await p.codeWorkspaceFile(key);
          const argv = await p.codeCommand(key, mode, !!body.reuse, body.repo as string | undefined);
          const code = await which('code');
          if (code && body.open) spawnProc(argv).unref();
          return send(res, 200, { command: quote(argv), codePath: code, opened: !!(code && body.open) });
        }
        case 'debug': {
          const configs = await p.launchConfigs(key);
          if (!configs.length) return send(res, 400, { error: 'No debug entries in treeyard.config.ts' });
          return send(res, 200, { file: await p.codeWorkspaceFile(key), configs });
        }
        case 'terminal': {
          const t = await p.terminalCommand(key);
          if (!t) return send(res, 400, { error: 'No terminal found; set terminal.run in treeyard.config.ts' });
          spawnProc(t.argv, { cwd: t.cwd }).on('error', () => {}).unref();
          return send(res, 200, { command: quote(t.argv) });
        }
        case 'agent': {
          const a = await p.agentCommand(key);
          return send(res, 200, { command: `cd ${quote([a.cwd])} && ${quote(a.argv)}`, cwd: a.cwd });
        }
      }
      return send(res, 404, { error: 'Unknown action' });
    }
    if (path === '/api/pulls' && m === 'GET') return send(res, 200, await (await import('../core/pulls.js')).listPulls(p));
    if (path === '/api/pulls/resolve' && m === 'POST') return send(
        res,
        200,
        await (await import('../core/pulls.js')).reviewTarget(p, String(body.query ?? '')).catch((e: Error) => {
          throw Object.assign(e, { status: 400 });
        }),
      );
    if (path === '/api/pulls/detail' && m === 'GET') return send(res, 200, await (await import('../core/pulls.js')).pullDetail(p, String(url.searchParams.get('repo')), Number(url.searchParams.get('number'))));
    if (path === '/api/ports' && m === 'GET') return send(res, 200, await M.portsOverview(p));
    if (path === '/api/main' && m === 'GET') return send(res, 200, await M.mainStack(p));
    if (path === '/api/orphans' && m === 'GET') return send(res, 200, await M.orphans());
    if (path === '/api/orphans/prune' && m === 'POST') {
      await M.pruneOrphan(String(body.project));
      return send(res, 200, { ok: true });
    }
    if (path === '/api/caches' && m === 'GET') return send(res, 200, { rows: await M.caches(p), enabled: p.loaded?.config.cache ?? true });
    if (path === '/api/caches/remove' && m === 'POST') {
      for (const id of (body.ids as string[]) ?? []) await M.removeCache(p, id);
      return send(res, 200, { ok: true });
    }
    if (path === '/api/doctor' && m === 'GET') return send(res, 200, await M.doctor(p));
    if (path === '/api/trust' && m === 'GET') {
      const k = url.searchParams.get('key');
      const ref = url.searchParams.get('ref');
      return send(res, 200, p.loaded ? await p.trustReview(k ? await p.record(k) : ref ? { ref } : undefined) : null);
    }
    if (path === '/api/trust' && m === 'POST') {
      await p.trust(body.key ? await p.record(String(body.key)) : body.ref ? { ref: String(body.ref) } : undefined);
      return send(res, 200, { ok: true });
    }
    if (path === '/api/updates' && m === 'GET') {
      upd = await M.checkUpdate(p, url.searchParams.get('force') === '1', o.machine ? 'machine' : 'project');
      updAt = Date.now();
      return send(res, 200, upd);
    }
    if (path === '/api/updates/preview' && m === 'GET') return send(res, 200, await M.previewMigration(p, String(url.searchParams.get('version'))));
    if (path === '/api/settings' && m === 'POST') return send(res, 200, await M.writeSettings(body as never));
    if (path === '/api/housekeep' && m === 'POST') return send(res, 200, await M.housekeep(p, { stopIdle: false }));
    return send(res, 404, { error: 'Not found' });
  };

  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host ?? '';
      if (!allowedHosts().has(host.toLowerCase())) {
        res.writeHead(421, { 'content-type': 'text/plain' });
        return res.end('Unknown host');
      }
      const origin = req.headers.origin;
      if (origin && !allowedHosts().has(origin.replace(/^http:\/\//, ''))) {
        res.writeHead(403, { 'content-type': 'text/plain' });
        return res.end('Cross-origin requests are not allowed');
      }
      const url = new URL(req.url ?? '/', `http://${host}`);
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'no-referrer');
      if (url.pathname === '/' && url.searchParams.get('t')) {
        if (!authed(req, url)) {
          res.writeHead(403);
          return res.end(isRemote(req) ? 'Wrong or old network link; copy it again from Network in Treeyard on the host' : 'Wrong session token; start it again with ty ui');
        }
        // The token moves to the fragment: the page keeps it in this tab's sessionStorage and sends it as a header,
        // so it never sits in a cookie that the browser would also send to other servers on 127.0.0.1.
        const keep = new URLSearchParams();
        for (const k of ['project', 'view', 'ws', 'tab', 'new']) {
          const v = url.searchParams.get(k);
          if (v && /^[\w.-]{1,100}$/.test(v)) keep.set(k, v);
        }
        res.writeHead(302, { location: `/${keep.size ? `?${keep}` : ''}#t=${tokenFor(req)}` });
        return res.end();
      }
      if (url.pathname.startsWith('/api/')) {
        if (!authed(req, url)) return send(res, 401, { error: isRemote(req) ? 'This session is locked; open the network link from Network in Treeyard on the host' : 'This session is locked; open the link that ty ui printed' });
        if (req.method === 'POST' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'Expected JSON' });
        return await route(req, res, url);
      }
      const file = url.pathname === '/' ? 'index.html' : normalize(url.pathname).replace(/^\/+/, '');
      if (file.includes('..')) return send(res, 400, { error: 'Bad path' });
      const data = await readFile(join(UI_DIR, file)).catch(() => null);
      if (!data) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
      });
      res.end(data);
    } catch (e) {
      if (!res.headersSent) send(res, (e as { status?: number }).status ?? (e instanceof ConfigError ? 400 : 500), { error: (e as Error).message });
      else res.end();
    }
  });

  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await listen(bindHost());
  port = (server.address() as { port: number }).port;
  void forward().catch(() => {});
  const nt = setInterval(() => {
    if (!net.enabled) return;
    M.readSettings().then((s) => (net.hosts = s.networkHosts ?? []), () => {});
    void followToken();
    forward().catch(() => {});
  }, 10_000);
  nt.unref();
  void refreshMem();
  const link = `http://127.0.0.1:${port}/?t=${token}`;
  if (!o.quiet) console.log(`Treeyard UI for ${o.machine ? `${projects.size} project${projects.size === 1 ? '' : 's'}` : (initial?.name ?? '')}: ${link}\nPress Ctrl+C to stop.`);
  if (!o.quiet && net.enabled) console.log(networkLinks().length ? `On the network (plain HTTP, trusted networks only): ${networkLinks().join('  ')}` : 'Network access is on, but this machine has no network address right now.');
  if (o.open) {
    const opener = platform() === 'darwin' ? 'open' : 'xdg-open';
    if (await which(opener)) spawnProc([opener, link]).on('error', () => {}).unref();
  }
  // Keep agents pointing at Treeyard when it or Node moved (an update, a new Node version).
  void import('../core/agents.js')
    .then(async (A) => {
      const command = A.detectCommand();
      const { registered } = await A.readPrefs();
      if (command && registered.length) for (const c of await A.repairStale(A.currentEnv(), registered, command)) if (!o.quiet) console.log(`Updated the Treeyard server path in ${c.name}`);
    })
    .catch(() => {});
  const hk = setInterval(() => {
    for (const p of projects.values()) if (p.loaded) M.housekeep(p).catch(() => {});
    if (o.machine && !o.desktop) void autoUpdate((l) => !o.quiet && console.log(l), [...projects.values()].map((x) => x.root), () => [...ops.values()].some((x) => !x.done)).catch(() => {});
  }, 5 * 60_000);
  hk.unref();
  return {
    server,
    port,
    token,
    link,
    /** The first link for other machines, or null while network access is off. */
    get networkLink(): string | null {
      return networkLinks()[0] ?? null;
    },
    close: () => {
      closed = true;
      clearInterval(nt);
      forwarder.close();
      return new Promise<void>((r) => server.close(() => r()));
    },
  };
}
