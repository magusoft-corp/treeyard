import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { basename, join } from 'node:path';
import { Project } from '../../src/core/project.js';
import { addProject, listProjects } from '../../src/core/projects.js';
import { breaking, compatible, currentMachineVersion, healthCheck, installOrigin, installService, installVersion, isPatch, machineRollback, machineUpdate, prepareUpdate, previousVersion, runningOperations, unitFile } from '../../src/core/service.js';
import { previewMigration, readSettings, writeSettings } from '../../src/core/machine.js';
import { serve } from '../../src/ui/server.js';
import { fakeRelease, fixture, gitOnlyConfig, REPO } from '../helpers.js';

const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version as string;

describe('settings and quiet', () => {
  it('keeps settings in ~/.treeyard/config.json', async () => {
    fixture({ config: gitOnlyConfig() });
    expect(await readSettings()).toEqual({ updateCheck: true, channel: 'stable' });
    await writeSettings({ channel: 'beta', autoUpdate: true });
    expect(JSON.parse(readFileSync(join(process.env.TREEYARD_HOME!, 'config.json'), 'utf8'))).toEqual({ updateCheck: true, channel: 'beta', autoUpdate: true });
  });

  it('waits while another process is creating or removing a workspace', async () => {
    fixture({ config: gitOnlyConfig() });
    const busy = spawn('sleep', ['30']);
    mkdirSync(join(process.env.TREEYARD_HOME!, 'journal'), { recursive: true });
    writeFileSync(join(process.env.TREEYARD_HOME!, 'journal', 'x--BUSY-1.json'), JSON.stringify({ op: 'create', key: 'BUSY-1', pid: busy.pid, steps: [{ status: 'running' }] }));
    try {
      expect(await runningOperations()).toEqual(['create of BUSY-1']);
      await expect(prepareUpdate('9.9.9', {}, () => {}, [])).rejects.toThrow(/Waiting for quiet: create of BUSY-1 is in progress/);
    } finally {
      busy.kill();
    }
  });
});

describe('version ranges', () => {
  it('treats 0.x minors and majors as breaking, like a caret range', () => {
    expect(compatible('^0.1.0', '0.1.5')).toBe(true);
    expect(compatible('0.1.0', '0.2.0')).toBe(false);
    expect(compatible('^1.2.0', '1.9.0')).toBe(true);
    expect(compatible('~1.2.0', '2.0.0')).toBe(false);
    expect(compatible(undefined, '0.3.0')).toBe(true);
    expect(breaking('0.1.0', '0.2.0')).toBe(true);
    expect(isPatch('0.1.0', '0.1.1')).toBe(true);
    expect(isPatch('0.1.0', '0.2.0')).toBe(false);
  });
});

describe('machine service', () => {
  it('installs, health-checks, updates with a backup, blocks out-of-range projects and rolls back', { timeout: 600_000 }, async () => {
    // The project still uses the old top-level `seed` key, which this version migrates into `commands`.
    const { main } = fixture({ config: gitOnlyConfig().replace("name: '", "seed: [{ run: ['true'] }],\n  name: '") });
    process.env.TREEYARD_SERVICE_DIR = join(process.env.TREEYARD_HOME!, 'units');
    const logs: string[] = [];
    const log = (l: string) => logs.push(l);

    const r = await installService({ source: REPO }, log);
    expect(r.version).toBe(version);
    expect(await currentMachineVersion()).toBe(version);
    expect(readFileSync(unitFile(), 'utf8')).toMatch(process.platform === 'darwin' ? /<string>ui<\/string><string>--machine<\/string><string>--no-open<\/string>/ : /ui --machine --no-open/);
    expect(logs.join('\n')).toMatch(/health check passed/);

    // A package reporting the running version never replaces the live install.
    const live = await installOrigin(version);
    expect(live?.origin).toBe('local');
    await expect(installVersion({ source: fakeRelease(version) }, log)).rejects.toThrow(/is the version the machine service runs now/);
    expect((await installOrigin(version))?.id).toBe(live?.id);

    const p = await Project.open(main);
    await addProject(p.root, p.name);
    writeFileSync(join(main, 'package.json'), JSON.stringify({ devDependencies: { treeyard: `^${version}` } }));
    expect((await listProjects()).map((x) => x.root)).toEqual([p.root]);

    const [maj, min, pat] = version.split('.').map(Number);
    const patch = `${maj}.${min}.${pat + 1}`;
    const minor = `${maj}.${min + 1}.0`;
    const roots = [p.root];

    // A minor bump in 0.x is breaking: it needs an acknowledgement, and a project pinned to ^0.x blocks it.
    const minorRelease = fakeRelease(minor);
    await expect(machineUpdate('', { source: minorRelease, ack: true }, log, roots)).rejects.toThrow(/Blocked: .* would be outside/);
    expect(existsSync(join(process.env.TREEYARD_HOME!, 'versions', minor))).toBe(false);
    // With no project in the way it still needs the breaking change confirmed, and stays staged until then.
    await expect(machineUpdate('', { source: minorRelease }, log, [])).rejects.toThrow(/Confirm first: .* may break configs/);
    expect(await currentMachineVersion()).toBe(version);

    // The staged minor came from a local file: a registry update to that version installs (and verifies) it
    // from the registry instead of reusing it.
    const offline = { npm_config_registry: process.env.npm_config_registry, npm_config_fetch_retries: process.env.npm_config_fetch_retries };
    process.env.npm_config_registry = 'http://127.0.0.1:9/';
    process.env.npm_config_fetch_retries = '0';
    try {
      logs.length = 0;
      await expect(machineUpdate(minor, { ack: true, registryOnly: true }, log, [])).rejects.toThrow();
      expect(logs.join('\n')).toContain(`installing treeyard@${minor}`);
      logs.length = 0;
      await expect(prepareUpdate(minor, {}, log, [])).rejects.toThrow();
      expect(logs.join('\n')).toContain(`installing treeyard@${minor}`);
      // Previews never fetch and run registry code outside the verified install path.
      await expect(previewMigration(await Project.open(main), `${minor} --foo`)).rejects.toThrow(/Expected a version/);
      expect((await previewMigration(await Project.open(main), minor)).error).toMatch(/Couldn’t ask/);
    } finally {
      for (const [k, v] of Object.entries(offline)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    expect(await currentMachineVersion()).toBe(version);

    writeFileSync(join(process.env.TREEYARD_HOME!, 'registry.json'), JSON.stringify({ format: 1, workspaces: [] }));
    const release = fakeRelease(patch);
    const prep = await prepareUpdate('', { source: release }, log, roots);
    expect(prep).toMatchObject({ version: patch, current: version, breaking: false });
    expect(prep.changes.map((c) => c.applied.map((a) => a.id))).toEqual([['commands-from-test-and-seed']]);
    expect(prep.changes[0].diff.some((l) => l.t === '+' && l.s.trim() === 'commands: {')).toBe(true);
    process.env.TREEYARD_UPDATE_FROM = release;
    try {
      const preview = await previewMigration(p, patch);
      expect(preview.applied.map((a) => a.id)).toEqual(['commands-from-test-and-seed']);
    } finally {
      delete process.env.TREEYARD_UPDATE_FROM;
    }
    expect(await currentMachineVersion()).toBe(version);
    await expect(machineUpdate(patch, {}, log, roots)).rejects.toThrow(/Confirm first: it migrates treeyard\.config\.ts in/);
    await machineUpdate(patch, { ack: true }, log, roots);
    expect(await currentMachineVersion()).toBe(patch);
    expect(basename(readlinkSync(join(process.env.TREEYARD_HOME!, 'current')))).toBe(patch);
    expect(existsSync(join(process.env.TREEYARD_HOME!, `registry.json.before-${patch}.bak`))).toBe(true);
    expect(await previousVersion()).toBe(version);
    await healthCheck(patch, log);

    await machineRollback(log);
    expect(await currentMachineVersion()).toBe(version);
    delete process.env.TREEYARD_SERVICE_DIR;
  });

  it('serves every registered project from one UI and refuses changes to projects outside its range', async () => {
    const a = fixture({ config: gitOnlyConfig('tmach' + Math.random().toString(36).slice(2, 6)) });
    const pa = await Project.open(a.main);
    await addProject(pa.root, pa.name);
    const b = fixture({ config: gitOnlyConfig('tmachb' + Math.random().toString(36).slice(2, 6)) });
    process.env.TREEYARD_HOME = a.home;
    const pb = await Project.open(b.main);
    await addProject(pb.root, pb.name);
    writeFileSync(join(b.main, 'package.json'), JSON.stringify({ devDependencies: { treeyard: '^9.0.0' } }));
    const ui = await serve(null, { port: 0, open: false, quiet: true, machine: true });
    try {
      const call = async (path: string, body?: unknown) => {
        const r = await fetch(`http://127.0.0.1:${ui.port}${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { 'x-ty-token': ui.token, 'content-type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        return { status: r.status, json: (await r.json()) as Record<string, unknown> };
      };
      const st = (await call('/api/state')).json as { mode: string; projects: Array<{ id: string; name: string; compatible: boolean }> };
      expect(st.mode).toBe('machine');
      expect(st.projects.map((x) => [x.name, x.compatible])).toEqual([
        [pa.name, true],
        [pb.name, false],
      ]);
      const idB = st.projects[1].id;
      expect(((await call(`/api/state?project=${idB}`)).json as { project: { name: string } }).project.name).toBe(pb.name);
      const refused = await call(`/api/plan?project=${idB}`, { key: 'X-1' });
      expect(refused.status).toBe(409);
      expect(String(refused.json.error)).toMatch(/pins treeyard .*outside this machine service/);
      expect((await call(`/api/plan?project=${st.projects[0].id}`, { key: 'X-1' })).status).toBe(200);

      writeFileSync(join(b.main, 'package.json'), JSON.stringify({ devDependencies: { treeyard: version } }));
      expect((await call(`/api/plan?project=${idB}`, { key: 'X-1' })).status).toBe(200);

      const c = fixture({ config: gitOnlyConfig('tmachc' + Math.random().toString(36).slice(2, 6)) });
      process.env.TREEYARD_HOME = a.home;
      const pc = await Project.open(c.main);
      const added = await addProject(pc.root, pc.name);
      const later = await call(`/api/state?project=${added.id}`);
      expect(later.status).toBe(200);
      expect((later.json as { project: { name: string } }).project.name).toBe(pc.name);
    } finally {
      await ui.close();
    }
  });
});
