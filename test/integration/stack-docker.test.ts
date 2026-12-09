import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Project } from '../../src/core/project.js';
import { caches, evictCaches, housekeep, mainStack, orphans, pruneOrphan } from '../../src/core/machine.js';
import { patchWorkspace } from '../../src/core/registry.js';
import type { ProgressEvent } from '../../src/core/journal.js';
import { createServer as netServer } from 'node:net';
import { fixture, git, hasDocker, REPO, uniqueName } from '../helpers.js';

const docker = hasDocker();
const name = uniqueName();
const exampleConfig = readFileSync(join(REPO, 'examples/shop/root/treeyard.config.ts'), 'utf8').replace("name: 'shop'", `name: '${name}'`).replace('limits: { memoryPerStack: 0.5 }', 'limits: { memoryPerStack: 0.5, maxRunning: 50 }')
  .replace("files: ['docker-compose.treeyard.yml'],", `files: ['docker-compose.treeyard.yml'],\n    mainProject: '${name}-main',`);

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = netServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

const dockerLines = (...args: string[]) => execFileSync('docker', args).toString().split('\n').filter(Boolean);

describe.skipIf(!docker)('workspace stacks on Docker', () => {
  const holders: Server[] = [];
  let p: Project;
  let main: string;

  afterAll(async () => {
    for (const h of holders) h.close();
    for (const k of ['DOCK-1', 'DOCK-2', 'DOCK-3']) await p?.remove(k).catch(() => {});
    for (const k of ['SNAP-1', 'SNAP-2']) await p?.remove(k).catch(() => {});
    if (main) execFileSync('docker', ['compose', '-p', `${name}-main`, 'down', '--volumes'], { cwd: main });
    const vols = dockerLines('volume', 'ls', '-q', '--filter', `label=dev.treeyard.project=${name}`);
    if (vols.length) execFileSync('docker', ['volume', 'rm', ...vols]);
    const imgs = dockerLines('images', '--filter', `label=dev.treeyard.project=${name}`, '--format', '{{.Repository}}:{{.Tag}}');
    if (imgs.length) execFileSync('docker', ['image', 'rm', ...imgs]);
  });

  it('creates a workspace with its own stack, seeds it, tests it and removes everything, while the main stack keeps running untouched', async () => {
    ({ main } = fixture({ config: exampleConfig }));
    // The main checkout's own stack, on a fixed port, as a developer would have it running.
    const mainPort = String(await freePort());
    execFileSync('docker', ['compose', '-p', `${name}-main`, 'up', '-d', '--wait'], { cwd: main, env: { ...process.env, MAIN_CACHE_PORT: mainPort } });
    const mainBefore = dockerLines('ps', '--filter', `label=com.docker.compose.project=${name}-main`, '--format', '{{.ID}} {{.Status}} {{.Ports}}');
    expect(mainBefore).toHaveLength(1);
    p = await Project.open(main);
    await p.trust();
    const w = await p.create({ key: 'DOCK-1', title: 'Docker flow', repos: [{ name: 'api' }, { name: 'web' }] });
    const st = await p.status('DOCK-1');
    expect(st.state).toBe('running');
    expect(st.stack).toBe(`ty-${name}-dock-1`);
    const api = st.services.find((s) => s.name === 'api')!.ports[0].port;
    const web = st.services.find((s) => s.name === 'web')!.ports[0].port;
    expect([api, web]).toEqual([st.block!.lo + 1, st.block!.lo + 30]);
    const visits = (await (await fetch(`http://127.0.0.1:${web}/api/visits`)).json()) as { greeting: string };
    expect(visits.greeting).toBe('hello from the seeded test data');
    expect((await p.record('DOCK-1')).snapshots?.cache.restored).toBe(false);

    // Every published port binds 127.0.0.1 only.
    const published = dockerLines('ps', '--filter', `label=com.docker.compose.project=${st.stack}`, '--format', '{{.Ports}}').join(',');
    expect(published).toMatch(/127\.0\.0\.1:\d+->/);
    expect(published).not.toMatch(/0\.0\.0\.0|:::/);
    // Containers and volumes carry the ownership labels prune relies on.
    expect(dockerLines('ps', '--filter', `label=dev.treeyard.key=DOCK-1`, '--filter', `label=dev.treeyard.project=${name}`, '-q')).toHaveLength(3);
    expect(dockerLines('volume', 'ls', '--filter', 'label=dev.treeyard.owned=true', '--filter', `label=com.docker.compose.project=${st.stack}`, '-q')).toHaveLength(1);
    expect(readFileSync(join(w.path, 'config/local.env'), 'utf8')).toContain(`API_URL=http://127.0.0.1:${api}`);

    const lines: string[] = [];
    const t = await p.test('DOCK-1', 'test/health.test.js', (l) => lines.push(l));
    expect(t).toMatchObject({ ok: true, summary: '1 / 1 passed' });
    expect(await p.lastTestOutput('DOCK-1')).toEqual(lines);
    // The stack runs the worktree's code, so a test added there runs without a rebuild.
    writeFileSync(join(w.path, 'services/api/test/new.test.js'), "import { test } from 'node:test';\ntest('new', () => { throw new Error('not yet'); });\n");
    expect(await p.test('DOCK-1', 'test/new.test.js', () => {})).toMatchObject({ ok: false, summary: '1 failed · 0 passed' });
    expect((await p.lastTestOutput('DOCK-1')).join('\n')).toContain('not yet');
    unlinkSync(join(w.path, 'services/api/test/new.test.js'));
    const checks = await p.check('DOCK-1', () => {});
    expect(checks.ok).toBe(true);
    expect(checks.results.map((r) => `${r.repo} · ${r.name}`)).toEqual(['root · compose config check', 'api · lint', 'api · test', 'web · lint']);

    const cmds = await p.commandsOf('DOCK-1');
    expect(cmds.map((x) => [x.name, x.available])).toEqual([['test', true], ['seed', true], ['visits', true], ['verify', true]]);
    const out: string[] = [];
    expect((await p.runCommand('DOCK-1', 'visits', [], (l) => out.push(l))).ok).toBe(true);
    expect(out.join('\n')).toMatch(/"greeting":"hello from the seeded test data"/);
    expect(out.join('\n')).toContain(`http://127.0.0.1:${web}/api/visits`);
    const verify: string[] = [];
    expect((await p.runCommand('DOCK-1', 'verify', [], (l) => verify.push(l))).ok).toBe(true);
    expect(verify.join('\n')).toMatch(/seeded[\s\S]*# pass 3/);
    expect((await p.env('DOCK-1')).run.find((x) => x.name === 'verify')?.description).toBe('Seed, then run every test');

    const logs: string[] = [];
    await p.logs('DOCK-1', 'api', { tail: 20 }, (l) => logs.push(l));
    expect(logs.join('\n')).toContain('api listening on 3000');

    await p.stop('DOCK-1');
    expect((await p.status('DOCK-1', { git: false })).state).toBe('stopped');
    await p.start('DOCK-1');
    expect((await p.status('DOCK-1', { git: false })).state).toBe('running');

    await p.remove('DOCK-1');
    expect(dockerLines('ps', '-a', '--filter', `label=com.docker.compose.project=${st.stack}`, '-q')).toEqual([]);
    // The main stack is the same container, still up on the same port, and Treeyard shows it read-only.
    const mainAfter = dockerLines('ps', '--filter', `label=com.docker.compose.project=${name}-main`, '--format', '{{.ID}} {{.Status}} {{.Ports}}');
    expect(mainAfter.map((x) => x.split(' ')[0])).toEqual(mainBefore.map((x) => x.split(' ')[0]));
    expect(mainAfter[0]).toContain(`127.0.0.1:${mainPort}->6379`);
    expect((await mainStack(p)).services).toEqual([{ service: 'cache', state: 'running', ports: [Number(mainPort)] }]);
    expect(git(main, 'status', '--porcelain', '--ignore-submodules=all').trim()).toBe('');
    expect(dockerLines('volume', 'ls', '--filter', `label=com.docker.compose.project=${st.stack}`, '-q')).toEqual([]);
    expect(existsSync(w.path)).toBe(false);
  });

  it('moves a port another process holds to the next free one in the block and never touches that process', async () => {
    const plan = await p.plan({ key: 'DOCK-2', repos: [{ name: 'api' }] });
    const taken = plan.block!.lo + 1;
    const holder = createServer();
    await new Promise<void>((r) => holder.listen(taken, '127.0.0.1', () => r()));
    holders.push(holder);
    await p.create({ key: 'DOCK-2', repos: [{ name: 'api' }] });
    const st = await p.status('DOCK-2', { git: false });
    const api = st.services.find((s) => s.name === 'api')!.ports[0].port;
    expect(api).not.toBe(taken);
    expect(api).toBeGreaterThan(plan.block!.lo);
    expect(api).toBeLessThanOrEqual(plan.block!.hi);
    expect(holder.listening).toBe(true);
    expect((await fetch(`http://127.0.0.1:${api}/health`)).status).toBe(200);
    expect((await p.env('DOCK-2')).ports.API_PORT).toBe(api);
    const file = await p.codeWorkspaceFile('DOCK-2');
    const ws = JSON.parse(readFileSync(file, 'utf8'));
    expect(ws.launch.configurations).toEqual([{ name: 'Attach to api (DOCK-2)', type: 'node', request: 'attach', address: '127.0.0.1', port: st.block!.lo + 29, localRoot: '${workspaceFolder}/services/api', remoteRoot: '/app' }]);
  });

  it('switches services between Docker, host and off', async () => {
    await p.setRuntime('DOCK-2', 'worker', 'docker');
    await p.start('DOCK-2');
    let st = await p.status('DOCK-2', { git: false });
    expect(st.services.find((s) => s.name === 'worker')).toMatchObject({ runtime: 'docker', state: 'running' });
    await p.setRuntime('DOCK-2', 'api', 'host');
    await p.start('DOCK-2');
    st = await p.status('DOCK-2', { git: false });
    const api = st.services.find((s) => s.name === 'api')!;
    expect(api.runtime).toBe('host');
    expect(api.state).toBe('running');
    expect(api.hostCommand).toMatch(/node server\.js$/);
    expect(st.services.find((s) => s.name === 'cache')!.state).toBe('running');
    // The host process reaches the stack's Redis through its published port.
    expect((await (await fetch(`http://127.0.0.1:${api.ports[0].port}/api/visits`)).json()) as object).toHaveProperty('visits');
    const logs: string[] = [];
    await p.logs('DOCK-2', 'api', { tail: 5 }, (l) => logs.push(l));
    expect(logs.join('\n')).toContain('api listening on');
    const pid = (await p.record('DOCK-2')).hosts!.api.pid;
    await p.setRuntime('DOCK-2', 'api', 'docker');
    await p.start('DOCK-2');
    expect(() => process.kill(pid, 0)).toThrow();
    expect((await p.record('DOCK-2')).hosts).toEqual({});
    await expect(p.setRuntime('DOCK-2', 'web', 'host')).rejects.toThrow(/Unknown service|no host command/);
  });

  it('cancels a run inside the container, not just the docker client', async () => {
    const w = await p.record('DOCK-2');
    const c = (await p.configOf(w)).config;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 1500);
    const t0 = Date.now();
    const r = await p.runSpec(w, c, { service: 'cache', run: ['sleep', '45'] }, () => {}, [], ac.signal);
    expect(r.code).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(20_000);
    const ps = execFileSync('docker', ['exec', `ty-${name}-dock-2-cache-1`, 'ps']).toString();
    expect(ps).not.toContain('sleep 45');
  });

  it('snapshots seeded data, restores it into new stacks with the same inputs, and resets to seed', async () => {
    const redis = async (k: string, ...cmd: string[]) => execFileSync('docker', ['exec', `ty-${name}-${k.toLowerCase()}-cache-1`, 'redis-cli', ...cmd]).toString().trim();
    // DOCK-1, the first stack of this project, seeded and saved the snapshot; later stacks restore it.
    await p.create({ key: 'SNAP-1', repos: [{ name: 'api' }] });
    const first = await p.record('SNAP-1');
    expect(first.snapshots?.cache.restored).toBe(true);
    const snapRows = (await caches(p)).filter((x) => x.kind === 'snapshot');
    expect(snapRows.map((x) => [x.key, x.base])).toEqual([[first.snapshots!.cache.key, true]]);
    expect(snapRows[0].usedBy).toContain('SNAP-1');
    expect(snapRows[0].size).toBeGreaterThan(0);

    await p.create({ key: 'SNAP-2', repos: [{ name: 'api' }] });
    const second = await p.record('SNAP-2');
    expect(second.snapshots?.cache).toEqual({ key: first.snapshots!.cache.key, restored: true });
    expect(await redis('SNAP-2', 'GET', 'greeting')).toBe('hello from the seeded test data');

    const keys = await p.cacheKeys('SNAP-2');
    expect(keys.map((x) => [x.kind, x.name, x.current === x.next || !!x.next?.endsWith(x.current ?? '')])).toEqual([
      ['image', 'api', true],
      ['snapshot', 'cache', true],
    ]);
    const seedFile = join((await p.record('SNAP-2')).path, 'services/api/seed.js');
    const original = readFileSync(seedFile, 'utf8');
    writeFileSync(seedFile, original + '\n// changed\n');
    const changed = (await p.cacheKeys('SNAP-2')).find((x) => x.kind === 'snapshot')!;
    expect(changed.next).not.toBe(changed.current);
    writeFileSync(seedFile, original);

    await redis('SNAP-2', 'SET', 'greeting', 'changed');
    expect(await p.seed('SNAP-2', () => {})).toBe('restored');
    expect(await redis('SNAP-2', 'GET', 'greeting')).toBe('hello from the seeded test data');

    await redis('SNAP-2', 'SET', 'greeting', 'mine');
    await p.saveSnapshot('SNAP-2', 'before-change');
    await redis('SNAP-2', 'SET', 'greeting', 'later');
    expect((await p.listSnapshots('SNAP-2')).map((x) => [x.name, x.volumes])).toEqual([['before-change', ['cache-data']]]);
    await p.restoreSnapshot('SNAP-2', 'before-change');
    expect(await redis('SNAP-2', 'GET', 'greeting')).toBe('mine');

    // A stack idle longer than the limit is stopped by housekeeping; the others keep running.
    await patchWorkspace(p.root, 'SNAP-2', (x) => {
      x.lastActivity = new Date(Date.now() - 3 * 3600_000).toISOString();
    });
    const hk = await housekeep(p);
    expect(hk.stopped).toEqual(['SNAP-2']);
    expect((await p.status('SNAP-2', { git: false })).state).toBe('stopped');
    expect((await p.status('SNAP-1', { git: false })).state).toBe('running');
    await p.remove('SNAP-2');
    expect(dockerLines('volume', 'ls', '-q', '--filter', `label=dev.treeyard.key=SNAP-2`)).toEqual([]);
    await p.remove('SNAP-1');
    // The base snapshot stays for the next stack, even unused.
    expect((await caches(p)).filter((x) => x.kind === 'snapshot').map((x) => x.base)).toEqual([true]);
    expect(await evictCaches(p)).toEqual([]);
  });

  it('rolls back a create that stopped after restoring data or building per-key images, leaving no volumes or images', async () => {
    const stopAfter = (id: string) => (e: ProgressEvent) => {
      if (e.type === 'step' && e.id === id && e.status === 'done') throw new Error(`stopped after ${id}`);
    };
    const vols = (key: string) => dockerLines('volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=ty-${name}-${key}`);
    // The base snapshot from the earlier tests is restored into the new stack's volume before its start.
    await expect(p.create({ key: 'LEAK-1', repos: [{ name: 'api' }] }, stopAfter('restore'))).rejects.toThrow(/stopped after restore/);
    expect(vols('leak-1')).toHaveLength(1);
    await p.rollbackCreate('LEAK-1');
    expect(vols('leak-1')).toEqual([]);

    const keyImages = () => dockerLines('images', '-q', '--filter', `label=dev.treeyard.project=${name}`, '--filter', 'label=dev.treeyard.key=LEAK-2');
    await expect(p.create({ key: 'LEAK-2', repos: [{ name: 'api' }], cache: false }, stopAfter('images'))).rejects.toThrow(/stopped after images/);
    expect(keyImages()).toHaveLength(1);
    await p.rollbackCreate('LEAK-2');
    expect(keyImages()).toEqual([]);

    execFileSync('docker', ['volume', 'create', '--label', `com.docker.compose.project=ty-${name}-leak-3`, '--label', `dev.treeyard.project=${name}`, `ty-${name}-leak-3_cache-data`]);
    expect((await p.plan({ key: 'LEAK-3' })).problems.join()).toMatch(/Volumes of an earlier ty-.*-leak-3 stack still exist/);
    execFileSync('docker', ['volume', 'rm', `ty-${name}-leak-3_cache-data`]);
    expect((await p.plan({ key: 'LEAK-3' })).problems).toEqual([]);
  });

  it('lists a stack whose workspace folder vanished as orphaned, prunes only it, and still removes the workspace', async () => {
    const w = await p.create({ key: 'DOCK-3' , repos: [{ name: 'web' }] });
    rmSync(w.path, { recursive: true, force: true });
    const list = await orphans();
    const mine = list.filter((o) => o.project === name);
    expect(mine.map((o) => o.composeProject)).toEqual([`ty-${name}-dock-3`]);
    expect(mine[0].reason).toMatch(/was deleted/);
    await pruneOrphan(`ty-${name}-dock-3`);
    expect(dockerLines('ps', '-a', '--filter', `label=com.docker.compose.project=ty-${name}-dock-3`, '-q')).toEqual([]);
    expect((await p.status('DOCK-2', { git: false })).state).toBe('running');
    await p.remove('DOCK-3');
    expect((await p.records()).map((r) => r.key)).toEqual(['DOCK-2']);
  });
});
