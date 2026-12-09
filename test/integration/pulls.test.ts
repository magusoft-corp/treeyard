import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { Project } from '../../src/core/project.js';
import { listPulls, pullDetail, pullUpdates, reviewTarget } from '../../src/core/pulls.js';
import { unpushed } from '../../src/core/git.js';
import { serve } from '../../src/ui/server.js';
import { fixture, git, gitOnlyConfig, type Fixture } from '../helpers.js';

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const data = JSON.parse(fs.readFileSync(process.env.FAKE_GH, 'utf8'));
const a = process.argv.slice(2);
const d = data[require('node:path').basename(process.cwd())] ?? { prs: [] };
if (a[0] === 'pr' && a[1] === 'view') {
  const pr = d.prs.find((x) => String(x.number) === a[2] || x.url === a[2]);
  if (!pr) { console.error('no pull requests found'); process.exit(1); }
  console.log(JSON.stringify({ body: 'Adds a discount.', additions: 1, deletions: 0, files: [{ path: 'discount.js', additions: 1, deletions: 0 }], ...pr }));
} else if (a[0] === 'pr' && a[1] === 'list') {
  const h = a.indexOf('--head');
  console.log(JSON.stringify(d.prs.filter((x) => (h >= 0 ? x.headRefName === a[h + 1] : x.state === 'OPEN'))));
} else if (a[0] === 'api' && a[1] === 'user') console.log('me');
else if (a[0] === 'pr' && a[1] === 'diff') console.log('diff --git a/discount.js b/discount.js\\n+1');
else process.exit(1);
`;

const pr = (number: number, headRefName: string, extra: Record<string, unknown> = {}) => ({
  number,
  title: 'Add a discount',
  url: `https://github.com/acme/x/pull/${number}`,
  headRefName,
  baseRefName: 'main',
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  author: { login: 'colleague' },
  statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
  reviewDecision: 'REVIEW_REQUIRED',
  updatedAt: '2026-12-01T10:00:00Z',
  ...extra,
});

describe('workspaces from pull requests and branches', () => {
  let f: Fixture;
  let p: Project;
  let colleague: string;
  const path = process.env.PATH;
  const BRANCH = 'feature/SHOP-9-discount';

  /** A colleague's clone of a repo, to push from. */
  const clone = (name: string) => {
    const dir = join(f.dir, `colleague-${name}`);
    git(f.dir, 'clone', '-q', join(f.dir, 'remotes', `${name}.git`), dir);
    return dir;
  };
  const commit = (dir: string, file: string, msg: string) => {
    writeFileSync(join(dir, file), `${msg}\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', msg);
    return git(dir, 'rev-parse', 'HEAD').trim();
  };

  beforeAll(async () => {
    f = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(f.main, 'local.secrets'), '');
    const bin = mkdtempSync(join(tmpdir(), 'ty-fake-gh-'));
    writeFileSync(join(bin, 'gh'), FAKE_GH);
    chmodSync(join(bin, 'gh'), 0o755);
    process.env.PATH = `${bin}:${path}`;
    process.env.FAKE_GH = join(bin, 'gh.json');
    writeFileSync(process.env.FAKE_GH, JSON.stringify({ api: { prs: [pr(12, BRANCH), pr(7, 'patch-1', { isCrossRepository: true, title: 'Fix from a fork', author: { login: 'stranger' } })] }, web: { prs: [pr(31, 'feature/SHOP-10-cart', { title: 'SHOP-10 Show the cart total', isDraft: true, labels: [{ name: 'frontend' }], assignees: [{ login: 'me' }], latestReviews: [{ author: { login: 'me' }, state: 'COMMENTED' }] })] }, shop: { prs: [] } }));
    const web = clone('web');
    git(web, 'switch', '-q', '-c', 'feature/SHOP-10-cart');
    commit(web, 'cart.js', 'cart total');
    git(web, 'push', '-q', 'origin', 'feature/SHOP-10-cart');
    colleague = clone('api');
    git(colleague, 'switch', '-q', '-c', BRANCH);
    commit(colleague, 'discount.js', 'discount');
    git(colleague, 'push', '-q', 'origin', BRANCH);
    git(colleague, 'switch', '-q', '-c', 'fork-work', 'main');
    commit(colleague, 'fork.js', 'from a fork');
    git(colleague, 'push', '-q', 'origin', 'HEAD:refs/pull/7/head');
    git(colleague, 'switch', '-q', BRANCH);
    p = await Project.open(f.main);
    await p.trust();
  });
  afterAll(() => {
    process.env.PATH = path;
  });

  it('finds the repos that carry a branch nobody fetched yet', async () => {
    const t = await reviewTarget(p, BRANCH);
    expect(t.repos.map((r) => [r.name, r.hasBranch])).toEqual([['root', false], ['api', true], ['web', false]]);
    expect(t.key).toBe('SHOP-9');
    expect(t.title).toBe('Add a discount');
    expect(t.repos[1].pr).toMatchObject({ number: 12, state: 'open', checks: 'checks passing', review: 'review required' });
    expect(t.workspace).toBeNull();
  });

  it('says so when no repo has the branch, or the link is another project’s', async () => {
    await expect(reviewTarget(p, 'feature/nowhere')).rejects.toThrow(/No repo of this project has the branch/);
    await expect(reviewTarget(p, 'https://github.com/other/thing/pull/3')).rejects.toThrow(/isn’t the root or a repo of this project/);
  });

  it('checks the branch out in the chosen repos and follows new pushes', async () => {
    const t = await reviewTarget(p, BRANCH);
    const api = t.repos[1];
    const w = await p.create({ key: t.key, title: t.title, root: { detached: true, base: t.repos[0].base }, repos: [{ name: 'api', branch: api.branch, base: api.base }] });
    const tree = join(w.path, 'services/api');
    expect(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe(BRANCH);
    expect(git(tree, 'rev-parse', 'HEAD').trim()).toBe(git(colleague, 'rev-parse', 'HEAD').trim());
    expect(w.root.detached).toBe(true);
    expect((await reviewTarget(p, BRANCH)).workspace).toBe('SHOP-9');

    const next = commit(colleague, 'discount.js', 'review fixes');
    git(colleague, 'push', '-q', 'origin', BRANCH);
    const r = await pullUpdates(p, 'SHOP-9');
    expect(r).toContainEqual({ repo: 'api', ok: true, result: '1 new commit' });
    expect(git(tree, 'rev-parse', 'HEAD').trim()).toBe(next);
    expect((await pullUpdates(p, 'SHOP-9')).find((x) => x.repo === 'api')?.result).toBe('up to date');
  });

  it('checks a fork’s pull request out detached, and its commits don’t count as unpushed work', async () => {
    const t = await reviewTarget(p, 'api#7');
    expect(t.repos[1]).toMatchObject({ hasBranch: true, branch: 'refs/remotes/pr/7', detached: true });
    expect(t.key).toBe('PR-7');
    expect(t.warnings.join(' ')).toMatch(/comes from a fork \(stranger\)/);
    const w = await p.create({ key: t.key, root: { detached: true }, repos: [{ name: 'api', branch: t.repos[1].branch, detached: true }] });
    const tree = join(w.path, 'services/api');
    expect(git(tree, 'log', '-1', '--format=%s').trim()).toBe('from a fork');
    expect(await unpushed(tree, true)).toBe(0);

    git(colleague, 'switch', '-q', 'fork-work');
    commit(colleague, 'fork.js', 'more from the fork');
    git(colleague, 'push', '-q', 'origin', 'HEAD:refs/pull/7/head');
    expect(await pullUpdates(p, 'PR-7')).toContainEqual({ repo: 'api', ok: true, result: '1 new commit' });

    git(colleague, 'commit', '-q', '--amend', '-m', 'rewritten');
    git(colleague, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/7/head');
    expect(await pullUpdates(p, 'PR-7')).toContainEqual({ repo: 'api', ok: true, result: 'history was rewritten; now at the new head' });
    expect(git(tree, 'log', '-1', '--format=%s').trim()).toBe('rewritten');
    expect(await unpushed(tree, true)).toBe(0);
    await p.remove('PR-7');
  });

  it('checks a branch out detached when another folder already has it', async () => {
    const api = join(f.main, 'services/api');
    git(api, 'switch', '-q', '-c', 'feature/SHOP-11-mine');
    git(api, 'push', '-q', '-u', 'origin', 'feature/SHOP-11-mine');
    try {
      const t = await reviewTarget(p, 'feature/SHOP-11-mine');
      expect(t.repos[1]).toMatchObject({ hasBranch: true, detached: true, branch: 'feature/SHOP-11-mine' });
      expect(t.warnings.join(' ')).toMatch(/already checked out in another folder/);
      const plan = await p.plan({ key: t.key, root: { detached: true }, repos: [{ name: 'api', branch: t.repos[1].branch, detached: true }] });
      expect(plan.problems).toEqual([]);
    } finally {
      git(api, 'switch', '-q', 'main');
    }
  });

  it('lists open pull requests by branch with the workspace that has them', async () => {
    const l = await listPulls(p);
    expect(l.gh).toBe(true);
    expect(l.groups.map((g) => [g.branch, g.workspace, g.pulls.map((x) => `${x.repo}#${x.number}`)])).toEqual(expect.arrayContaining([[BRANCH, 'SHOP-9', ['api#12']], ['refs/remotes/pr/7', null, ['api#7']]]));
    const d = await pullDetail(p, 'api', 12);
    expect(d).toMatchObject({ body: 'Adds a discount.', files: [{ path: 'discount.js' }], truncated: false });
    expect(d.patch).toContain('diff --git');
  });

  it('filters the list by repo, label, review, assignment and draft', async () => {
    const ids = async (f: Parameters<typeof listPulls>[1]) => (await listPulls(p, f)).groups.flatMap((g) => g.pulls.map((x) => `${x.repo}#${x.number}`)).sort();
    expect((await listPulls(p)).me).toBe('me');
    expect(await ids({ repo: 'web' })).toEqual(['web#31']);
    expect(await ids({ label: 'Frontend' })).toEqual(['web#31']);
    expect(await ids({ me: 'assigned' })).toEqual(['web#31']);
    expect(await ids({ review: 'mine' })).toEqual(['web#31']);
    expect(await ids({ review: 'not-mine' })).toEqual(['api#12', 'api#7']);
    expect(await ids({ draft: false })).toEqual(['api#12', 'api#7']);
    expect(await ids({ draft: true, repo: 'api' })).toEqual([]);
    await expect(listPulls(p, { repo: 'nope' })).rejects.toThrow(/Unknown repo/);
  });

  it('serves it to the UI and answers 400 to a bad query', async () => {
    const ui = await serve(p, { port: 0, open: false, quiet: true });
    const call = (path: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${ui.port}${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-ty-token': ui.token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    try {
      const ok = await call('/api/pulls/resolve', { query: BRANCH });
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { key: string }).key).toBe('SHOP-9');
      const bad = await call('/api/pulls/resolve', { query: 'feature/nowhere' });
      expect(bad.status).toBe(400);
      expect(((await (await call('/api/pulls')).json()) as { groups: unknown[] }).groups.length).toBe(3);
      expect((await call('/api/workspaces/SHOP-9/pull', {})).status).toBe(200);
    } finally {
      await ui.close();
    }
  });

  const hasBrowser = (() => {
    try {
      return existsSync(chromium.executablePath());
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasBrowser)('opens a pull request as a workspace from the Pull requests view', async () => {
    const ui = await serve(p, { port: 0, open: false, quiet: true });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(ui.link);
      await page.locator('.nav[data-view="pulls"]').click();
      await page.locator('[data-pull="feature/SHOP-10-cart"]').waitFor();
      await page.selectOption('[data-pf="draft"]', 'ready');
      await expect.poll(() => page.locator('[data-pull]').count()).toBe(2);
      await page.selectOption('[data-pf="me"]', 'assigned');
      await expect.poll(() => page.textContent('#paneList')).toContain('No open pull request matches these filters.');
      await page.click('#pfClear');
      await page.selectOption('[data-pf="label"]', 'frontend');
      await expect.poll(() => page.locator('[data-pull]').count()).toBe(1);
      await page.click('#pfClear');
      await page.locator('[data-pull="feature/SHOP-10-cart"]').click();
      await expect.poll(() => page.textContent('.prbody')).toContain('Adds a discount.');
      await page.click('#plNew');
      await expect.poll(() => page.textContent('#nFromMsg')).toMatch(/Found feature\/SHOP-10-cart in web/);
      expect(await page.inputValue('#nKey')).toBe('SHOP-10');
      expect(await page.inputValue('#nTitle')).toBe('SHOP-10 Show the cart total');
      expect(await page.getByLabel('Include web').isChecked()).toBe(true);
      expect(await page.getByLabel('Include api').isChecked()).toBe(false);
      await expect.poll(() => page.textContent('#nCli')).toContain('add SHOP-10 --title "SHOP-10 Show the cart total" root=@detached web=feature/SHOP-10-cart');
      await expect.poll(() => page.isEnabled('#nCreate')).toBe(true);
      await page.click('#nCreate');
      await page.locator('.row[data-key="SHOP-10"]').waitFor({ timeout: 60_000 });
      const w = await p.record('SHOP-10');
      expect(w.root.detached).toBe(true);
      expect(w.repos.map((r) => [r.name, r.branch])).toEqual([['web', 'feature/SHOP-10-cart']]);
      expect(git(join(w.path, 'services/web'), 'log', '-1', '--format=%s').trim()).toBe('cart total');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await ui.close();
    }
  });
});
