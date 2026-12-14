import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Project, TrustError } from '../../src/core/project.js';
import { patchWorkspace, readRegistry, reserveWorkspace } from '../../src/core/registry.js';
import { clearJournal, newJournal, readJournal, saveJournal, StepFailed, type ProgressEvent } from '../../src/core/journal.js';
import { fixture, git, gitOnlyConfig, REPO, uniqueName } from '../helpers.js';

async function trusted(main: string): Promise<Project> {
  const p = await Project.open(main);
  await p.trust();
  return p;
}

describe('workspaces on git (no Docker needed)', () => {
  it('creates the nested layout from the main checkouts and removes it in order', async () => {
    const name = 'tlayout' + Math.random().toString(36).slice(2, 6);
    const { main, dir } = fixture({ config: gitOnlyConfig(name) });
    writeFileSync(join(main, 'local.secrets'), 'TOKEN=dev\n');
    const p = await trusted(main);
    const events: ProgressEvent[] = [];
    const w = await p.create({ key: 'SHOP-1', title: 'Round totals', repos: [{ name: 'api' }, { name: 'web', detached: true, branch: 'main' }] }, (e) => events.push(e));

    expect(w.path).toBe(join(dir, 'treeyard', name, 'SHOP-1'));
    expect(git(w.path, 'branch', '--show-current').trim()).toBe('feature/SHOP-1-round-totals');
    const apiGit = readFileSync(join(w.path, 'services/api/.git'), 'utf8');
    expect(apiGit).toContain(join(main, '.git/modules/services/api/worktrees'));
    expect(git(join(w.path, 'services/api'), 'branch', '--show-current').trim()).toBe('feature/SHOP-1-round-totals');
    expect(git(join(w.path, 'services/web'), 'branch', '--show-current').trim()).toBe('');
    expect(readFileSync(join(w.path, 'config/local.env'), 'utf8')).toBe('TOKEN=dev\n');
    expect(git(main, 'status', '--porcelain', '--ignore-submodules=all').trim()).toBe('?? local.secrets');
    expect(events.filter((e) => e.type === 'step' && e.status === 'done').length).toBe(6);
    expect((await readRegistry()).workspaces.map((x) => [x.key, x.status])).toEqual([['SHOP-1', 'ready']]);
    const slot = w.slot!;
    expect(await readJournal(name, 'SHOP-1')).toBeNull();

    // A commit in a repo worktree shows in the root only as a pointer, which removal ignores.
    writeFileSync(join(w.path, 'services/api/new.txt'), 'x');
    const plan1 = await p.removePlan('SHOP-1');
    expect(plan1.dirty).toEqual([{ repo: 'api', changes: [{ code: '??', file: 'new.txt' }] }]);
    await expect(p.remove('SHOP-1')).rejects.toThrow(/uncommitted changes/);
    git(join(w.path, 'services/api'), 'add', '.');
    git(join(w.path, 'services/api'), 'commit', '-qm', 'work');
    const plan2 = await p.removePlan('SHOP-1');
    expect(plan2.dirty).toEqual([]);
    expect(plan2.unpushed).toEqual([{ repo: 'api', count: 1 }]);
    expect(plan2.steps).toEqual(['Remove api worktree', 'Remove web worktree', 'Remove root worktree', `Free ports ${20000 + slot * 100}–${20000 + slot * 100 + 99}`]);

    await p.remove('SHOP-1');
    expect(existsSync(w.path)).toBe(false);
    expect(git(main, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(git(join(main, 'services/api'), 'worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(git(join(main, 'services/api'), 'branch', '--list', 'feature/SHOP-1-round-totals').trim()).not.toBe('');
    expect((await readRegistry()).workspaces).toEqual([]);
  });

  it('creates a review workspace without a key or a branch, detached at the chosen base', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    git(main, 'branch', 'develop');
    writeFileSync(join(main, 'local.secrets'), 'TOKEN=dev\n');
    const p = await trusted(main);
    const input = { key: '', root: { detached: true, base: 'develop' }, repos: [{ name: 'api', detached: true, base: 'main' }] };
    const plan = await p.plan(input);
    expect(plan.problems).toEqual([]);
    expect(plan.autoKey).toBe(true);
    expect(plan.key).toBe('review-develop');
    expect(plan.root.branch).toBeNull();
    const w = await p.create({ ...input, key: await p.resolveKey(input) });
    expect(w.key).toBe('review-develop');
    expect(git(w.path, 'branch', '--show-current').trim()).toBe('');
    expect(git(w.path, 'rev-parse', 'HEAD')).toBe(git(main, 'rev-parse', 'develop'));
    expect(git(join(w.path, 'services/api'), 'branch', '--show-current').trim()).toBe('');
    expect(git(main, 'branch', '--list').trim().split('\n')).toHaveLength(2);
    // The next one gets a free key, normalized the way a later create sees it.
    expect(await p.resolveKey(input)).toBe('review-develop-2');
    expect(await p.resolveKey({ key: '', title: 'Fix' })).toBe('fix');
    expect((await p.plan({ key: '', title: 'Check the cart' })).root.branch).toBe('feature/check-the-cart');
    // Callers that resolve the key first (UI, CLI) say so, and get the branch the preview showed.
    const cart = { key: '', title: 'Check the cart', repos: [{ name: 'api' }] };
    const made = await p.create({ ...cart, key: await p.resolveKey(cart), autoKey: true });
    expect(git(made.path, 'branch', '--show-current').trim()).toBe('feature/check-the-cart');
    expect(made.autoKey).toBe(true);
    await p.remove('check-the-cart');
    await p.remove('review-develop');
  });

  it('refuses a branch that is checked out elsewhere and invalid keys', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    const p = await trusted(main);
    const plan = await p.plan({ key: 'SHOP-2', repos: [{ name: 'api', branch: 'main' }] });
    expect(plan.problems.join('\n')).toMatch(/main is checked out in the main checkout.*detached/);
    expect((await p.plan({ key: 'bad key' })).keyError).toMatch(/ticket key/);
    expect((await p.plan({ key: 'SHOP-2', repos: [{ name: 'nope' }] })).problems.join()).toMatch(/Unknown repo "nope"/);
    expect((await p.plan({ key: 'SHOP-2', repos: [{ name: 'api', branch: 'a..b' }] })).problems.join()).toMatch(/isn’t a valid git branch name/);
  });

  it('uses an existing remote branch as a tracking branch', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const api = join(main, 'services/api');
    git(api, 'switch', '-qc', 'feature/remote-one');
    git(api, 'commit', '-q', '--allow-empty', '-m', 'remote work');
    git(api, 'push', '-q', 'origin', 'feature/remote-one');
    git(api, 'switch', '-q', 'main');
    git(api, 'branch', '-qD', 'feature/remote-one');
    const p = await trusted(main);
    const plan = await p.plan({ key: 'SHOP-3', repos: [{ name: 'api', branch: 'origin/feature/remote-one' }] });
    expect(plan.repos[0].describe).toBe('Existing branch origin/feature/remote-one, tracked');
    const w = await p.create({ key: 'SHOP-3', repos: [{ name: 'api', branch: 'feature/remote-one' }] });
    expect(git(join(w.path, 'services/api'), 'rev-parse', '--abbrev-ref', '@{u}').trim()).toBe('origin/feature/remote-one');
    await p.remove('SHOP-3');
  });

  it('rolls back a failed create so nothing is left behind, or resumes after a fix', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    const p = await trusted(main);
    const err = await p.create({ key: 'SHOP-4', repos: [{ name: 'api' }] }).catch((e) => e);
    expect(err).toBeInstanceOf(StepFailed);
    expect((err as StepFailed).step.id).toBe('files');
    expect((await p.status('SHOP-4', { git: false })).state).toBe('failed');

    await p.rollbackCreate('SHOP-4');
    expect(existsSync(join(p.wsDir, 'SHOP-4'))).toBe(false);
    expect(git(main, 'branch', '--list', 'feature/SHOP-4').trim()).toBe('');
    expect(git(join(main, 'services/api'), 'branch', '--list', 'feature/SHOP-4').trim()).toBe('');
    expect(git(main, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect((await readRegistry()).workspaces).toEqual([]);
    expect(await readJournal(p.config.name, 'SHOP-4')).toBeNull();

    await p.create({ key: 'SHOP-5', repos: [{ name: 'api' }] }).catch(() => {});
    writeFileSync(join(main, 'local.secrets'), 'fixed');
    const w = await p.resumeCreate('SHOP-5');
    expect(w.status).toBe('ready');
    expect(readFileSync(join(w.path, 'config/local.env'), 'utf8')).toBe('fixed');
    await p.remove('SHOP-5');
  });

  it('keeps the log and a note of an unattended rollback until it is dismissed or the key is created again', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    const p = await trusted(main);
    await p.create({ key: 'SHOP-6', repos: [{ name: 'api' }] }).catch(() => {});
    await p.rollbackCreate('SHOP-6', undefined, { record: true });
    const [r] = await p.rolledBack();
    expect(r).toMatchObject({ key: 'SHOP-6', step: expect.any(String), error: expect.any(String) });
    expect(existsSync(r.log)).toBe(true);
    expect((await p.rolledBackLog('SHOP-6')).length).toBeGreaterThan(0);
    await p.dismissRolledBack('SHOP-6');
    expect(await p.rolledBack()).toEqual([]);

    await p.create({ key: 'SHOP-6', repos: [{ name: 'api' }] }).catch(() => {});
    await p.rollbackCreate('SHOP-6', undefined, { record: true });
    writeFileSync(join(main, 'local.secrets'), 'fixed');
    await p.create({ key: 'SHOP-6', repos: [{ name: 'api' }] });
    expect(await p.rolledBack()).toEqual([]);
    await p.remove('SHOP-6');

    rmSync(join(main, 'local.secrets'));
    await p.create({ key: 'SHOP-7', repos: [{ name: 'api' }] }).catch(() => {});
    await p.rollbackCreate('SHOP-7');
    expect(await p.rolledBack()).toEqual([]);
  });

  it('removes a root whose submodules someone initialised inside it, after checking them', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    const w = await p.create({ key: 'SHOP-6' });
    git(w.path, 'submodule', 'update', '-q', '--init');
    expect(existsSync(join(w.path, 'services/api/server.js'))).toBe(true);
    await p.remove('SHOP-6');
    expect(existsSync(w.path)).toBe(false);
    expect(git(main, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
  });

  it('adds a repo to an existing workspace', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    const w = await p.create({ key: 'SHOP-8' });
    await p.addRepo('SHOP-8', { name: 'web', branch: 'feature/web-8' });
    expect(git(join(w.path, 'services/web'), 'branch', '--show-current').trim()).toBe('feature/web-8');
    expect((await p.record('SHOP-8')).repos.map((r) => r.name)).toEqual(['web']);
    await expect(p.addRepo('SHOP-8', { name: 'web' })).rejects.toThrow(/already has web/);
    const st = await p.status('SHOP-8');
    expect(st.repos[0]).toMatchObject({ name: 'web', ahead: 0, behind: 0, baseRef: 'origin/main', changes: [] });
    await p.remove('SHOP-8');
  });

  it('adds a repo only from its own checkout and leaves nothing behind when adding fails', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    const w = await p.create({ key: 'ADD-1' });
    git(main, 'submodule', 'deinit', '-q', '-f', 'services/api');
    await expect(p.addRepo('ADD-1', { name: 'api' })).rejects.toThrow(/services\/api has no checkout in the main project/);
    expect(git(main, 'worktree', 'list').trim().split('\n')).toHaveLength(2);
    expect(git(main, 'branch', '--list', 'feature/ADD-1').trim()).not.toBe('');

    // git creates the branch before it finds the folder taken; Treeyard deletes the branch it made.
    writeFileSync(join(w.path, 'services/web/stray.txt'), 'x');
    await expect(p.addRepo('ADD-1', { name: 'web', branch: 'feature/web-add-1' })).rejects.toThrow(/already exists/);
    expect(git(join(main, 'services/web'), 'branch', '--list', 'feature/web-add-1').trim()).toBe('');
    expect(git(join(main, 'services/web'), 'worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect((await p.record('ADD-1')).repos).toEqual([]);
    rmSync(join(w.path, 'services/web/stray.txt'));
    await p.remove('ADD-1');
  });

  it('refuses to change a workspace that is not ready or that another process is removing', async () => {
    const name = uniqueName();
    const { main } = fixture({ config: gitOnlyConfig(name) });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    await p.create({ key: 'BUSY-1' });
    const j = newJournal('remove', name, 'BUSY-1', [{ id: 'stack', label: 'Stop the stack' }]);
    j.pid = process.ppid;
    delete j.started;
    j.steps[0].status = 'running';
    await saveJournal(j);
    const busy = /being removed by process/;
    await expect(p.start('BUSY-1')).rejects.toThrow(busy);
    await expect(p.stop('BUSY-1')).rejects.toThrow(busy);
    await expect(p.runCommand('BUSY-1', 'anything', [], () => {})).rejects.toThrow(busy);
    await expect(p.test('BUSY-1', '', () => {})).rejects.toThrow(busy);
    await expect(p.seed('BUSY-1', () => {})).rejects.toThrow(busy);
    await expect(p.saveSnapshot('BUSY-1', 'snap')).rejects.toThrow(busy);
    await expect(p.restoreSnapshot('BUSY-1', 'snap')).rejects.toThrow(busy);
    await expect(p.removeSnapshot('BUSY-1', 'snap')).rejects.toThrow(busy);
    await expect(p.addRepo('BUSY-1', { name: 'web' })).rejects.toThrow(busy);
    await expect(p.setRuntime('BUSY-1', 'api', 'host')).rejects.toThrow(busy);
    await expect(p.setPort('BUSY-1', 'API_PORT', 1)).rejects.toThrow(busy);
    await expect(p.setCache('BUSY-1', false)).rejects.toThrow(busy);
    await clearJournal(name, 'BUSY-1');
    await patchWorkspace(p.root, 'BUSY-1', (x) => {
      x.status = 'removing';
    });
    await expect(p.setCache('BUSY-1', false)).rejects.toThrow(/being removed/);
    await expect(p.addRepo('BUSY-1', { name: 'web' })).rejects.toThrow(/being removed/);
    await patchWorkspace(p.root, 'BUSY-1', (x) => {
      x.status = 'ready';
    });
    await p.setCache('BUSY-1', false);
    await p.remove('BUSY-1');
  });

  it('checks for uncommitted work before removing a failed create, so no step runs first', async () => {
    const name = uniqueName();
    const { main } = fixture({ config: gitOnlyConfig(name) });
    const p = await trusted(main);
    await expect(p.create({ key: 'FAIL-1', repos: [{ name: 'api' }] })).rejects.toBeInstanceOf(StepFailed);
    const path = join(p.wsDir, 'FAIL-1');
    writeFileSync(join(path, 'notes.md'), 'mine\n');
    await expect(p.remove('FAIL-1')).rejects.toThrow(/uncommitted changes[\s\S]*notes\.md/);
    expect(existsSync(join(path, 'services/api/.git'))).toBe(true);
    expect((await readJournal(name, 'FAIL-1'))?.op).toBe('create');
    rmSync(join(path, 'notes.md'));
    await p.remove('FAIL-1');
    expect(existsSync(path)).toBe(false);
  });

  it('rolls back a branch it created even when a retry finds it already there', async () => {
    const name = uniqueName();
    const { main } = fixture({ config: gitOnlyConfig(name) });
    const p = await trusted(main);
    await expect(p.create({ key: 'RETRY-1', repos: [{ name: 'api' }] })).rejects.toBeInstanceOf(StepFailed);
    const api = join(main, 'services/api');
    // As if git made the branch and then failed before the worktree was there.
    git(api, 'worktree', 'remove', join(p.wsDir, 'RETRY-1', 'services/api'));
    const j = (await readJournal(name, 'RETRY-1'))!;
    j.steps.find((s) => s.id === 'repo:api')!.status = 'failed';
    await saveJournal(j);
    await expect(p.resumeCreate('RETRY-1')).rejects.toBeInstanceOf(StepFailed);
    await p.rollbackCreate('RETRY-1');
    expect(git(api, 'branch', '--list', 'feature/RETRY-1').trim()).toBe('');
    expect(git(main, 'branch', '--list', 'feature/RETRY-1').trim()).toBe('');
  });

  it('keeps every workspace inside the workspaces folder, whatever the key pattern allows', async () => {
    const cfg = gitOnlyConfig().replace("  repos: {", "  workspaces: { keyPattern: '.*' },\n  repos: {");
    const { main } = fixture({ config: cfg });
    const p = await trusted(main);
    for (const key of ['../escape', 'a/b', 'a\\b', '..', '.', 'x..y']) expect((await p.plan({ key })).keyError, key).toMatch(/can’t contain/);
    await expect(p.create({ key: '../escape' })).rejects.toThrow(/can’t contain/);
    expect((await p.plan({ key: 'fine-key' })).keyError).toBeUndefined();
  });

  it('opens the project from inside a workspace', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    const w = await p.create({ key: 'SHOP-9', repos: [{ name: 'api' }] });
    expect((await Project.open(join(w.path, 'services/api'))).root).toBe(main);
    expect((await Project.open(w.path)).root).toBe(main);
    await p.remove('SHOP-9');
  });

  it('refuses to run untrusted hooks and asks again when they change', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    const p = await Project.open(main);
    await expect(p.create({ key: 'SHOP-10' })).rejects.toThrow(/Review the hooks, compose files and templates on origin\/main/);
    await p.trust();
    writeFileSync(join(main, 'treeyard.config.ts'), gitOnlyConfig('tchanged').replace("name: 'tchanged'", "name: 'tchanged', hooks: { postCreate: [{ run: ['true'] }] }"));
    const p2 = await Project.open(main);
    const r = await p2.trustReview();
    expect(r.trusted).toBe(false);
    expect(r.changes[0].file).toBe('treeyard.config.ts');
    expect(r.changes[0].diff.some((l) => l.t === '+' && l.s.includes('postCreate'))).toBe(true);
  });

  it('trusts a workspace that runs an uncommitted config and compose file of the main checkout', async () => {
    const { main } = fixture();
    git(main, 'rm', '-q', '--cached', 'treeyard.config.ts', 'docker-compose.treeyard.yml');
    git(main, 'commit', '-qm', 'keep Treeyard local');
    git(main, 'push', '-q', 'origin', 'main');
    writeFileSync(join(main, '.git/info/exclude'), 'treeyard.config.ts\ndocker-compose.treeyard.yml\n');
    writeFileSync(join(main, 'treeyard.config.ts'), gitOnlyConfig().replace("files: [{ copy: 'local.secrets', target: 'config/local.env' }],", "compose: { files: ['docker-compose.treeyard.yml'], services: {} },\n  files: [{ copy: true, target: 'docker-compose.treeyard.yml' }],"));
    const p = await trusted(main);
    const w = await p.create({ key: 'LOCAL-1', start: false });
    expect(readFileSync(join(w.path, 'docker-compose.treeyard.yml'), 'utf8')).toBe(readFileSync(join(main, 'docker-compose.treeyard.yml'), 'utf8'));
    expect((await p.trustReview(w)).trusted).toBe(true);
    await p.remove('LOCAL-1');
  });

  it('checks out the requested ref for a detached review, root included', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    git(main, 'switch', '-qc', 'pr-1');
    git(main, 'commit', '-q', '--allow-empty', '-m', 'pr work');
    const prHead = git(main, 'rev-parse', 'HEAD').trim();
    git(main, 'switch', '-q', 'main');
    const p = await trusted(main);
    await p.trust({ ref: 'pr-1' });
    const w = await p.create({ key: 'REV-1', root: { branch: 'pr-1', detached: true } });
    expect(git(w.path, 'rev-parse', 'HEAD').trim()).toBe(prHead);
    expect(git(w.path, 'branch', '--show-current').trim()).toBe('');
    await p.remove('REV-1');
  });

  it('refuses to remove commits that only a detached HEAD or an initialised submodule holds', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    const w = await p.create({ key: 'LOSE-1', repos: [{ name: 'api', branch: 'main', detached: true }] });
    git(join(w.path, 'services/api'), 'commit', '-q', '--allow-empty', '-m', 'fix on detached');
    const plan = await p.removePlan('LOSE-1');
    expect(plan.dirty[0].changes[0].file).toMatch(/1 commit on a detached HEAD/);
    await expect(p.remove('LOSE-1')).rejects.toThrow(/uncommitted changes/);
    git(join(w.path, 'services/api'), 'switch', '-qc', 'keep-fix');
    expect((await p.removePlan('LOSE-1')).dirty).toEqual([]);
    await p.remove('LOSE-1');

    const w2 = await p.create({ key: 'LOSE-2' });
    git(w2.path, 'submodule', 'update', '-q', '--init', 'services/web');
    git(join(w2.path, 'services/web'), 'switch', '-qc', 'only-here');
    git(join(w2.path, 'services/web'), 'commit', '-q', '--allow-empty', '-m', 'only here');
    expect((await p.removePlan('LOSE-2')).dirty[0].changes.map((c) => c.file).join()).toMatch(/submodule services\/web/);
    await expect(p.remove('LOSE-2')).rejects.toThrow();
    expect(existsSync(join(w2.path, 'services/web'))).toBe(true);
  });

  it('never runs a branch config it has not trusted, and loads it once trusted', async () => {
    const { main, dir } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const marker = join(dir, 'ran.txt');
    const evil = readFileSync(join(main, 'treeyard.config.ts'), 'utf8').replace("import { defineConfig } from 'treeyard';", `import { defineConfig } from 'treeyard';\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'x');`);
    git(main, 'switch', '-qc', 'evil');
    writeFileSync(join(main, 'treeyard.config.ts'), evil);
    git(main, 'commit', '-qam', 'evil config');
    git(main, 'switch', '-q', 'main');
    const p = await trusted(main);
    const plan = await p.plan({ key: 'EVIL-1', root: { branch: 'evil' } });
    expect(plan.trusted).toBe(false);
    await expect(p.create({ key: 'EVIL-1', root: { branch: 'evil' } })).rejects.toBeInstanceOf(TrustError);
    expect(existsSync(marker)).toBe(false);
    const review = await p.trustReview({ ref: 'evil' });
    expect(review.changes[0].diff.some((l) => l.t === '+' && l.s.includes('writeFileSync'))).toBe(true);
    await p.trust({ ref: 'evil' });
    await p.create({ key: 'EVIL-1', root: { branch: 'evil' } });
    expect(existsSync(marker)).toBe(true);
    await p.remove('EVIL-1');
  });

  it('still removes a workspace after its repo was renamed in the config', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    const w = await p.create({ key: 'REN-1', repos: [{ name: 'api' }] });
    writeFileSync(join(main, 'treeyard.config.ts'), readFileSync(join(main, 'treeyard.config.ts'), 'utf8').replace('api: {', 'backend: {'));
    const p2 = await Project.open(main);
    await p2.trust();
    await p2.remove('REN-1');
    expect(existsSync(w.path)).toBe(false);
  });

  it('refuses keys whose stack name another workspace already uses', async () => {
    const name = 'tclash' + Math.random().toString(36).slice(2, 6);
    const { main } = fixture({ config: gitOnlyConfig(name) });
    const p = await trusted(main);
    await reserveWorkspace({ project: `${name}-api`, projectRoot: '/elsewhere', key: 'fix', title: 'fix', path: '/elsewhere/fix', createdAt: '', lastActivity: '', status: 'ready', root: { name: 'root', path: '', branch: 'x', base: 'main', detached: false }, repos: [], runtimes: {}, optional: [], cache: true, portOverrides: {}, generated: [], images: {} }, true);
    expect((await p.plan({ key: 'api-fix' })).problems.join()).toMatch(/already used by fix/);
  });

  it('moves a host port inside the block and refuses anything else', async () => {
    const name = 'tport' + Math.random().toString(36).slice(2, 6);
    const cfg = gitOnlyConfig(name).replace("files: [{ copy: 'local.secrets', target: 'config/local.env' }],", "compose: { files: ['none.yml'], services: { api: { ports: { API_PORT: 1, DB_PORT: 6 } } } },");
    const { main } = fixture({ config: cfg });
    const p = await trusted(main);
    const w = await p.create({ key: 'PORT-1', start: false });
    const lo = 20000 + w.slot! * 100;
    await p.setPort('PORT-1', 'API_PORT', lo + 50);
    expect((await p.env('PORT-1')).ports).toEqual({ API_PORT: lo + 50, DB_PORT: lo + 6 });
    await expect(p.setPort('PORT-1', 'API_PORT', lo + 6)).rejects.toThrow(/already used by DB_PORT/);
    await expect(p.setPort('PORT-1', 'API_PORT', lo + 100)).rejects.toThrow(/block/);
    await expect(p.setPort('PORT-1', 'NOPE', lo + 7)).rejects.toThrow(/Unknown port/);
    await p.setPort('PORT-1', 'API_PORT', lo + 1);
    expect((await p.record('PORT-1')).portOverrides).toEqual({});
    await p.remove('PORT-1');
  });

  it('shows one diff against base across repos, and no PR without GitHub', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    const w = await p.create({ key: 'DIFF-1', repos: [{ name: 'api' }] });
    writeFileSync(join(w.path, 'services/api/server.js'), 'changed\n');
    git(join(w.path, 'services/api'), 'commit', '-qam', 'change api');
    writeFileSync(join(w.path, 'notes.md'), 'hello\n');
    const d = await p.diff('DIFF-1');
    expect(d.map((x) => [x.repo, x.base])).toEqual([['root', 'origin/main'], ['api', 'origin/main']]);
    expect(d[0].patch).toBe('new untracked file: notes.md');
    expect(d[1].patch).toMatch(/^\+changed$/m);
    expect((await p.diff('DIFF-1', { stat: true }))[1].patch).toMatch(/server\.js/);
    expect((await p.pullRequests('DIFF-1')).every((x) => x.pr === null)).toBe(true);
    rmSync(join(w.path, 'notes.md'));
    git(join(w.path, 'services/api'), 'switch', '-q', '-c', 'keep');
    await p.remove('DIFF-1');
  });

  it('notices branches that were merged into the base or deleted on the remote', async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await trusted(main);
    const w = await p.create({ key: 'MRG-1' });
    expect(await p.mergedState(await p.record('MRG-1'))).toBe(false);
    git(w.path, 'commit', '-q', '--allow-empty', '-m', 'work');
    git(w.path, 'push', '-q', '-u', 'origin', 'feature/MRG-1');
    expect(await p.mergedState(await p.record('MRG-1'))).toBe(false);
    // Someone merges it on the remote; a fetch brings that in.
    git(main, 'fetch', '-q');
    git(main, 'push', '-q', 'origin', 'origin/feature/MRG-1:refs/heads/main');
    git(main, 'fetch', '-q');
    expect(await p.mergedState(await p.record('MRG-1'))).toBe(true);
    const w2 = await p.create({ key: 'MRG-2' });
    git(w2.path, 'commit', '-q', '--allow-empty', '-m', 'other');
    git(w2.path, 'push', '-q', '-u', 'origin', 'feature/MRG-2');
    git(main, 'push', '-q', 'origin', '--delete', 'feature/MRG-2');
    git(main, 'fetch', '-q', '--prune');
    expect(await p.mergedState(await p.record('MRG-2'))).toBe(true);
  });

  it('never gives two processes the same port block', () => {
    const { home } = fixture({ config: gitOnlyConfig() });
    const script = `
      import { reserveWorkspace } from ${JSON.stringify(join(REPO, 'dist/core/registry.js'))};
      const k = process.argv[1];
      const w = await reserveWorkspace({ project: 'p', projectRoot: '/x', key: k, title: k, path: '/x/' + k, createdAt: '', lastActivity: '', status: 'ready', root: {}, repos: [], runtimes: {}, optional: [], cache: true, portOverrides: {}, generated: [], images: {} }, true);
      console.log(w.slot);`;
    const procs = Array.from({ length: 8 }, (_, i) =>
      new Promise<string>((resolve, reject) => {
        const c = spawn('node', ['--input-type=module', '-e', script, `K-${i}`], { env: { ...process.env, TREEYARD_HOME: home } });
        let out = '';
        c.stdout.on('data', (d) => (out += d));
        c.stderr.on('data', (d) => (out += d));
        c.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(out))));
      }),
    );
    return Promise.all(procs).then((slots) => {
      expect(new Set(slots).size, slots.join(' | ')).toBe(8);
      expect(slots.every((x) => Number(x) >= 1)).toBe(true);
    });
  });

  it('runs the CLI end to end without a stack', () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const ty = (...a: string[]) => execFileSync('node', [join(REPO, 'dist/cli.js'), ...a], { cwd: main, env: process.env }).toString();
    expect(ty('add', 'SHOP-11', 'api=@main', 'web=main@detached', '--title', 'CLI run', '--trust')).toMatch(/SHOP-11 is ready/);
    const ls = JSON.parse(ty('ls', '--json'));
    expect(ls[0]).toMatchObject({ key: 'SHOP-11', title: 'CLI run', state: 'none', stack: null });
    const env = JSON.parse(ty('env', 'SHOP-11', '--json'));
    expect(env.repos.api).toBe(join(env.root, 'services/api'));
    expect(env.branches).toEqual({ root: 'feature/SHOP-11-cli-run', api: 'feature/SHOP-11-cli-run', web: '(detached)' });
    expect(ty('rm', 'SHOP-11', '--yes')).toMatch(/Removed SHOP-11/);
    expect(JSON.parse(ty('ls', '--json'))).toEqual([]);
  });
});
