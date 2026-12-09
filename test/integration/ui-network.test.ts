import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request } from 'node:http';
import { connect, createServer, type Server } from 'node:net';
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Project } from '../../src/core/project.js';
import { readSettings } from '../../src/core/machine.js';
import { PortForwarder, lanAddresses } from '../../src/core/network.js';
import { paths } from '../../src/core/paths.js';
import { serve } from '../../src/ui/server.js';
import { fixture, gitOnlyConfig } from '../helpers.js';

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const LOCAL = '127.0.0.1';
// A connection to the machine's own network address arrives from that address, so the server sees it as a network session.
const LAN = lanAddresses()[0];

function call(address: string, port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const headers = { host: `${address}:${port}`, ...(body ? { 'content-type': 'application/json' } : {}), ...opts.headers };
    const req = request({ host: address, port, path, method: opts.method ?? (body ? 'POST' : 'GET'), headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('ty ui over the network', () => {
  let ui: Awaited<ReturnType<typeof serve>>;
  let local: Record<string, string>;
  let far: Record<string, string>;
  let netToken = '';

  const network = async () => JSON.parse((await call(LOCAL, ui.port, '/api/network', { headers: local })).body);
  const setNetwork = (body: unknown) => call(LOCAL, ui.port, '/api/network', { headers: local, body });

  beforeAll(async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await Project.open(main);
    await p.trust();
    await p.create({ key: 'NET-1', title: 'From the network test' });
    ui = await serve(p, { port: 0, open: false, quiet: true });
    local = { 'x-ty-token': ui.token };
  });
  afterAll(() => ui?.close());

  it('is off by default: loopback only, no link, no network token on disk', async () => {
    expect((ui.server.address() as { address: string }).address).toBe('127.0.0.1');
    expect(ui.networkLink).toBeNull();
    const v = await network();
    expect(v).toMatchObject({ enabled: false, ports: false, links: [], hosts: [] });
    expect(v.warning).toMatch(/plain HTTP/);
    const st = JSON.parse((await call(LOCAL, ui.port, '/api/state', { headers: local })).body);
    expect(st).toMatchObject({ remote: false, network: { enabled: false, ports: false }, mode: 'project' });
  });

  it('rebinds to every interface when turned on, keeps the port and saves the setting', async () => {
    const port = ui.port;
    const r = await setNetwork({ enabled: true });
    expect(r.status).toBe(200);
    expect((ui.server.address() as { address: string; port: number }).address).toBe('0.0.0.0');
    expect((ui.server.address() as { port: number }).port).toBe(port);
    expect((await readSettings()).network).toBe(true);
    const v = JSON.parse(r.body);
    expect(v.enabled).toBe(true);
    expect(statSync(paths.network()).mode & 0o777).toBe(0o600);
    expect((await call(LOCAL, port, '/api/state', { headers: local })).status).toBe(200);
    if (LAN) {
      expect(v.links[0]).toMatch(new RegExp(`^http://${LAN.replaceAll('.', '\\.')}:${port}/\\?t=[a-f0-9]{48}$`));
      expect(ui.networkLink).toBe(v.links[0]);
      expect(v.hosts).toContain(LAN);
    }
  });

  it('forwards stack ports only when asked, and says they have no password', async () => {
    const v = JSON.parse((await setNetwork({ ports: true })).body);
    expect(v).toMatchObject({ enabled: true, ports: true });
    expect(v.warning).toMatch(/no password/);
    expect((await readSettings()).networkPorts).toBe(true);
    expect(JSON.parse((await setNetwork({ ports: false })).body).warning).not.toMatch(/no password/);
  });

  describe.skipIf(!LAN)('from another address', () => {
    beforeAll(async () => {
      netToken = new URL((await network()).links[0]).searchParams.get('t')!;
      far = { 'x-ty-token': netToken };
    });

    it('takes only the network token from the network and only the local token on loopback', async () => {
      expect(netToken).not.toBe(ui.token);
      expect((await call(LAN, ui.port, '/api/state', { headers: far })).status).toBe(200);
      expect((await call(LAN, ui.port, '/api/state', { headers: local })).status).toBe(401);
      expect((await call(LAN, ui.port, '/api/state')).status).toBe(401);
      expect((await call(LOCAL, ui.port, '/api/state', { headers: far })).status).toBe(401);
      expect((await call(LOCAL, ui.port, '/api/state', { headers: local })).status).toBe(200);
    });

    it('hands each side its own token from the link', async () => {
      const r = await call(LAN, ui.port, `/?t=${netToken}`);
      expect(r.status).toBe(302);
      expect(r.headers.location).toBe(`/#t=${netToken}`);
      expect((await call(LAN, ui.port, `/?t=${ui.token}`)).status).toBe(403);
      expect((await call(LOCAL, ui.port, `/?t=${netToken}`)).status).toBe(403);
    });

    it('accepts the machine’s own names as Host and refuses others', async () => {
      expect((await call(LAN, ui.port, '/api/state', { headers: { ...far, host: `evil.example:${ui.port}` } })).status).toBe(421);
      expect((await call(LAN, ui.port, '/api/state', { headers: { ...far, host: `${LAN}:${ui.port + 1}` } })).status).toBe(421);
      const post = await call(LAN, ui.port, '/api/plan', { headers: { ...far, origin: 'https://evil.example' }, body: { key: 'NET-1' } });
      expect(post.status).toBe(403);
      const ok = await call(LAN, ui.port, '/api/plan', { headers: { ...far, origin: `http://${LAN}:${ui.port}` }, body: { key: 'NET-1' } });
      expect(ok.status).toBe(200);
    });

    it('tells the page it is a network session and lets it work with workspaces', async () => {
      const st = JSON.parse((await call(LAN, ui.port, '/api/state', { headers: far })).body);
      expect(st.remote).toBe(true);
      expect(st.network.enabled).toBe(true);
      expect(st.workspaces.map((w: { key: string }) => w.key)).toEqual(['NET-1']);
      expect((await call(LAN, ui.port, '/api/workspaces/NET-1', { headers: far })).status).toBe(200);
      expect((await call(LAN, ui.port, '/api/trust', { headers: far })).status).toBe(200);
      const v = JSON.parse((await call(LAN, ui.port, '/api/network', { headers: far })).body);
      expect(v).toMatchObject({ enabled: true, links: [], hosts: [] });
    });

    it('refuses what belongs to the host: trust, agents, projects, machine, settings, network and desktop actions', async () => {
      const refused: Array<[string, string]> = [
        ['POST', '/api/trust'],
        ['GET', '/api/agents'],
        ['POST', '/api/agents/register'],
        ['POST', '/api/agents/dismiss'],
        ['POST', '/api/projects'],
        ['POST', '/api/projects/remove'],
        ['POST', '/api/machine/update'],
        ['POST', '/api/machine/rollback'],
        ['POST', '/api/desktop/update'],
        ['POST', '/api/settings'],
        ['POST', '/api/network'],
        ['POST', '/api/network/rotate'],
        ['POST', '/api/workspaces/NET-1/code'],
        ['POST', '/api/workspaces/NET-1/terminal'],
        ['POST', '/api/workspaces/NET-1/debug'],
        ['POST', '/api/workspaces/NET-1/agent'],
      ];
      for (const [method, path] of refused) {
        const r = await call(LAN, ui.port, path, { method, headers: far, body: method === 'POST' ? {} : undefined });
        expect([path, r.status]).toEqual([path, 403]);
        expect(JSON.parse(r.body).error).toMatch(/network session/);
      }
      expect((await readSettings()).network).toBe(true);
      expect((await call(LOCAL, ui.port, '/api/workspaces/NET-1/agent', { headers: local, body: {} })).status).toBe(200);
    });

    it('rotating the token signs the network out and leaves the local session alone', async () => {
      const v = JSON.parse((await call(LOCAL, ui.port, '/api/network/rotate', { headers: local, body: {} })).body);
      const next = new URL(v.links[0]).searchParams.get('t')!;
      expect(next).not.toBe(netToken);
      expect((await call(LAN, ui.port, '/api/state', { headers: far })).status).toBe(401);
      expect((await call(LAN, ui.port, '/api/state', { headers: { 'x-ty-token': next } })).status).toBe(200);
      expect((await call(LOCAL, ui.port, '/api/state', { headers: local })).status).toBe(200);
      far = { 'x-ty-token': next };
    });

    it('drops network connections when turned off', async () => {
      const open = connect(ui.port, LAN);
      await new Promise((r) => open.once('connect', r));
      const closed = new Promise((r) => open.once('close', r));
      expect((await setNetwork({ enabled: false })).status).toBe(200);
      await closed;
      await expect(call(LAN, ui.port, '/api/state', { headers: far })).rejects.toThrow();
      expect((await setNetwork({ enabled: true })).status).toBe(200);
      expect((await call(LAN, ui.port, '/api/state', { headers: far })).status).toBe(200);
    });
  });

  it('goes back to loopback when turned off, without losing the local session', async () => {
    const port = ui.port;
    const r = await setNetwork({ enabled: false, ports: false });
    expect(r.status).toBe(200);
    expect(ui.server.address()).toMatchObject({ address: '127.0.0.1', port });
    expect((await readSettings()).network).toBe(false);
    expect(ui.networkLink).toBeNull();
    expect((await call(LOCAL, port, '/api/state', { headers: local })).status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ enabled: false, links: [] });
  });

  it('starts on the network when asked to', async () => {
    const other = await serve(null, { port: 0, open: false, quiet: true, machine: true, network: true });
    try {
      expect((other.server.address() as { address: string }).address).toBe('0.0.0.0');
      if (LAN) expect(other.networkLink).toContain(`http://${LAN}:${other.port}/?t=`);
    } finally {
      await other.close();
    }
  });

  it('answers update routes with 400 in the desktop app and reports its mode', async () => {
    const desk = await serve((await Project.open(JSON.parse((await call(LOCAL, ui.port, '/api/state', { headers: local })).body).project.root)) as Project, { port: 0, open: false, quiet: true, desktop: true });
    try {
      const h = { 'x-ty-token': desk.token };
      expect(JSON.parse((await call(LOCAL, desk.port, '/api/state', { headers: h })).body).mode).toBe('desktop');
      expect((await call(LOCAL, desk.port, '/api/machine/update', { headers: h, body: { version: '9.9.9' } })).status).toBe(400);
      expect((await call(LOCAL, desk.port, '/api/machine/rollback', { headers: h, body: {} })).status).toBe(400);
      expect((await call(LOCAL, desk.port, '/api/desktop/update', { headers: h, body: { action: 'check' } })).status).toBe(400);
    } finally {
      await desk.close();
    }
  });

  it('drives the desktop app\'s own updater: state, check and install', async () => {
    const calls: string[] = [];
    let status = 'idle';
    const desktopUpdate = {
      state: () => ({ supported: true, kind: 'appimage', status, version: status === 'ready' ? '9.9.9' : null, percent: status === 'ready' ? 100 : 0, error: null }),
      check: async (force?: boolean) => {
        calls.push(`check:${force}`);
        status = 'ready';
      },
      install: () => {
        if (status !== 'ready') throw Object.assign(new Error('No update is downloaded yet'), { status: 409 });
        calls.push('install');
      },
    };
    const root = JSON.parse((await call(LOCAL, ui.port, '/api/state', { headers: local })).body).project.root;
    const desk = await serve((await Project.open(root)) as Project, { port: 0, open: false, quiet: true, desktop: true, desktopUpdate });
    try {
      const h = { 'x-ty-token': desk.token };
      expect(JSON.parse((await call(LOCAL, desk.port, '/api/state', { headers: h })).body).desktopUpdate).toMatchObject({ supported: true, status: 'idle' });
      expect((await call(LOCAL, desk.port, '/api/desktop/update', { headers: h, body: { action: 'check' } })).status).toBe(202);
      expect(JSON.parse((await call(LOCAL, desk.port, '/api/desktop/update', { headers: h })).body)).toMatchObject({ status: 'ready', version: '9.9.9' });
      expect((await call(LOCAL, desk.port, '/api/desktop/update', { headers: h, body: { action: 'install' } })).status).toBe(202);
      expect(calls).toEqual(['check:true', 'install']);
    } finally {
      await desk.close();
    }
  });
});

describe.skipIf(!LAN)('port forwarding', () => {
  let echo: Server;
  let port = 0;
  const fw = new PortForwarder();

  beforeAll(async () => {
    echo = createServer((s) => {
      s.on('error', () => {});
      s.on('data', (d) => s.write(`echo:${d}`));
    });
    await new Promise<void>((r) => echo.listen(0, LOCAL, () => r()));
    port = (echo.address() as { port: number }).port;
  });
  afterAll(() => {
    fw.close();
    echo.close();
  });

  const send = (text: string) =>
    new Promise<string>((resolve, reject) => {
      const s = connect(port, LAN);
      s.on('error', reject);
      s.on('data', (d) => {
        resolve(String(d));
        s.destroy();
      });
      s.write(text);
    });

  it('pipes bytes from the network address to the same port on loopback', async () => {
    await expect(send('before')).rejects.toThrow();
    await fw.reconcile([port], [LAN]);
    expect(fw.list()).toEqual([`${LAN}:${port}`]);
    expect(await send('hello')).toBe('echo:hello');
  });

  it('stops forwarding a port that is no longer wanted and cuts its connections', async () => {
    const open = connect(port, LAN);
    open.on('error', () => {});
    await new Promise((r) => open.once('connect', r));
    const closed = new Promise((r) => open.once('close', r));
    await fw.reconcile([], [LAN]);
    await closed;
    expect(fw.list()).toEqual([]);
    await expect(send('after')).rejects.toThrow();
  });

  it('skips a port that is already taken on that address', async () => {
    const taken = createServer();
    await new Promise<void>((r) => taken.listen(0, LAN, () => r()));
    const busy = (taken.address() as { port: number }).port;
    await fw.reconcile([busy], [LAN]);
    expect(fw.list()).toEqual([]);
    taken.close();
  });
});
