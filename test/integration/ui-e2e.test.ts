import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { Project } from '../../src/core/project.js';
import { serve } from '../../src/ui/server.js';
import { fixture, hasDocker, REPO, uniqueName } from '../helpers.js';

const browserPath = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

const name = uniqueName();
const config = readFileSync(join(REPO, 'examples/shop/root/treeyard.config.ts'), 'utf8').replace("name: 'shop'", `name: '${name}'`).replace('limits: { memoryPerStack: 0.5 }', 'limits: { memoryPerStack: 0.5, maxRunning: 50 }');

describe.skipIf(!hasDocker() || !browserPath)('web UI end to end', () => {
  let browser: Browser;
  let ui: Awaited<ReturnType<typeof serve>>;
  let p: Project;

  afterAll(async () => {
    await browser?.close();
    await p?.remove('WEB-1').catch(() => {});
    await ui?.close();
    const imgs = execFileSync('docker', ['images', '--filter', `label=dev.treeyard.project=${name}`, '--format', '{{.Repository}}:{{.Tag}}']).toString().split('\n').filter(Boolean);
    if (imgs.length) execFileSync('docker', ['image', 'rm', ...imgs]);
    const vols = execFileSync('docker', ['volume', 'ls', '-q', '--filter', `label=dev.treeyard.project=${name}`]).toString().split('\n').filter(Boolean);
    if (vols.length) execFileSync('docker', ['volume', 'rm', ...vols]);
  });

  it('creates a workspace, runs its tests and removes it, like the prototype', async () => {
    const { main } = fixture({ config });
    p = await Project.open(main);
    await p.trust();
    ui = await serve(p, { port: 0, open: false, quiet: true });
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(ui.link);
    await page.getByRole('button', { name: 'New workspace' }).first().waitFor();

    await page.keyboard.press('c');
    await page.fill('#nTitle', 'Show the greeting');
    await page.fill('#nKey', 'web-1');
    await page.getByLabel('Include api').check();
    await page.locator('#nKey').blur();
    await expect.poll(() => page.inputValue('#nKey')).toBe('WEB-1');
    await expect.poll(() => page.textContent('#nCli')).toContain('add WEB-1 --title "Show the greeting" root=feature/WEB-1-show-the-greeting api=feature/WEB-1-show-the-greeting');
    await expect.poll(() => page.textContent('#nPreview'), { timeout: 15_000 }).toMatch(/Ports \d+–\d+ on 127\.0\.0\.1/);
    await expect.poll(() => page.isEnabled('#nCreate')).toBe(true);
    await page.click('#nCreate');
    await page.locator('#nSteps li').first().waitFor();
    await page.locator('.callout.ready').waitFor({ timeout: 180_000 });
    expect(await page.textContent('.callout.ready')).toMatch(/WEB-1 is ready/);
    expect(await page.textContent('.pane-list')).toMatch(/Running\s*1/);

    await page.click('#rdyTest');
    await expect.poll(() => page.textContent('#toast'), { timeout: 60_000 }).toMatch(/WEB-1: 3 \/ 3 passed/);
    expect(await page.textContent('#term')).toContain('# pass 3');

    await page.click('[data-tab=commands]');
    await page.locator('[data-crun]').first().waitFor();
    const names = await page.locator('#tabBody td .mono').allTextContents();
    expect(names).toEqual(['test', 'seed', 'visits', 'verify']);
    expect(await page.isDisabled('[data-crun="2"]')).toBe(true);
    expect(await page.textContent('#tabBody')).toContain("runs in web, which isn't part of this workspace");
    await page.click('[data-crun="3"]');
    await expect.poll(() => page.textContent('#toast'), { timeout: 60_000 }).toMatch(/WEB-1: verify finished/);
    expect(await page.textContent('#cmdTerm')).toMatch(/seeded[\s\S]*# pass 3/);

    await page.click('[data-tab=logs]');
    await expect.poll(() => page.textContent('#logTerm'), { timeout: 15_000 }).toContain('api listening on 3000');

    await page.click('#moreBtn');
    await page.click('[data-m=rm]');
    await page.locator('#rmGo').waitFor();
    expect(await page.textContent('#rmSteps')).toMatch(/Stop .* and remove its volumes.*Remove api worktree.*Remove root worktree.*Free ports/);
    await page.click('#rmGo');
    await expect.poll(() => page.textContent('#toast'), { timeout: 120_000 }).toMatch(/Removed WEB-1/);
    expect(await p.records()).toEqual([]);
    expect(errors).toEqual([]);
  });
});
