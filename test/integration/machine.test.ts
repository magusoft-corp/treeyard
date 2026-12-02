import { describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Project } from '../../src/core/project.js';
import { addProject, listProjects } from '../../src/core/projects.js';
import { breaking, compatible, currentMachineVersion, healthCheck, installService, isPatch, machineRollback, machineUpdate, prepareUpdate, previousVersion, unitFile } from '../../src/core/service.js';
import { serve } from '../../src/ui/server.js';
import { fixture, gitOnlyConfig, REPO } from '../helpers.js';

const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version as string;

/** A copy of this package with another version number, packed, to stand in for a release. */
function fakeRelease(v: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ty-release-')));
  for (const f of ['dist', 'ui', 'README.md', 'LICENSE']) cpSync(join(REPO, f), join(dir, f), { recursive: true });
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  pkg.version = v;
  delete pkg.scripts;
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
  const out = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', dir, dir]).toString();
  return join(dir, JSON.parse(out)[0].filename);
}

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
    expect(await currentMachineVersion()).toBe(version);

    writeFileSync(join(process.env.TREEYARD_HOME!, 'registry.json'), JSON.stringify({ format: 1, workspaces: [] }));
    const release = fakeRelease(patch);
    const prep = await prepareUpdate('', { source: release }, log, roots);
    expect(prep).toMatchObject({ version: patch, current: version, breaking: false });
    expect(prep.changes.map((c) => c.applied.map((a) => a.id))).toEqual([['commands-from-test-and-seed']]);
    expect(prep.changes[0].diff.some((l) => l.t === '+' && l.s.trim() === 'commands: {')).toBe(true);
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
          headers: { cookie: `ty_session=${ui.token}`, 'content-type': 'application/json' },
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
    } finally {
      await ui.close();
    }
  });
});
