import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { Project } from '../../src/core/project.js';
import { serve } from '../../src/ui/server.js';
import { fixture, gitOnlyConfig } from '../helpers.js';

const browserReady = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

/** The prototype's dialogs and views against a real project, without Docker (so it also runs on macOS). */
describe.skipIf(!browserReady)('web UI flows from the prototype', () => {
  let browser: Browser;
  let ui: Awaited<ReturnType<typeof serve>>;

  afterAll(async () => {
    await browser?.close();
    await ui?.close();
  });

  it('shortcuts, command menu, VS Code, environment, doctor, remove guard, new-workspace checks, trust, phone and dark mode', { timeout: 300_000 }, async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await Project.open(main);
    await p.trust();
    const w = await p.create({ key: 'FLOW-1', title: 'Walk the flows', repos: [{ name: 'api' }] });
    ui = await serve(p, { port: 0, open: false, quiet: true });
    browser = await chromium.launch();
    const errors: string[] = [];
    const open = async (opts: Parameters<Browser['newPage']>[0] = {}) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...opts });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(ui.link);
      await page.locator('[data-key="FLOW-1"]').waitFor();
      return page;
    };
    const page: Page = await open();

    // Keyboard shortcuts dialog (?), closed with Escape.
    await page.keyboard.press('?');
    await expect.poll(() => page.textContent('#rmBox')).toContain('Next / previous workspace');
    await page.keyboard.press('Escape');
    expect(await page.isHidden('#rmScrim')).toBe(true);

    // Command menu (Ctrl+K): go to Ports and back.
    await page.keyboard.press('Control+k');
    await page.fill('#palIn', 'ports');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.textContent('#paneDetail')).toContain('All ports');
    await page.keyboard.press('Control+k');
    await page.fill('#palIn', 'FLOW-1');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.textContent('.crumbs')).toContain('FLOW-1');

    // VS Code popover: workspace file or one folder, with the command to copy.
    await page.click('#vscBtn');
    await expect.poll(() => page.textContent('#vscCmd')).toContain('FLOW-1.code-workspace');
    await page.check('input[name="vscMode"][value="folder"]');
    await expect.poll(() => page.textContent('#vscCmd')).toContain(join(w.path, 'services/api'));
    await page.keyboard.press('Escape');

    // Environment for agents, from the ⋯ menu.
    await page.click('#moreBtn');
    await page.click('[data-m="env"]');
    await expect.poll(() => page.textContent('#rmBox pre')).toContain(`"root": "${w.path}"`);
    await page.click('#mClose');

    // Doctor.
    await page.click('#docBtn');
    await expect.poll(() => page.textContent('#rmBox'), { timeout: 60_000 }).toMatch(/Git\s*[\d.]+, supports nested worktrees/);
    await page.click('#mClose');

    // Removal refuses uncommitted work and lists it.
    writeFileSync(join(w.path, 'services/api/notes.txt'), 'wip');
    await page.click('#moreBtn');
    await page.click('[data-m="rm"]');
    await expect.poll(() => page.textContent('#rmBox')).toContain('Can’t remove: uncommitted changes');
    expect(await page.textContent('#rmBox')).toContain('api/notes.txt');
    expect(await page.isDisabled('#rmGo')).toBe(true);
    await page.click('#mClose');

    // New workspace: an invalid key and a branch checked out elsewhere are explained before anything runs.
    await page.keyboard.press('c');
    await page.fill('#nKey', 'not a key');
    await expect.poll(() => page.textContent('#nKeyMsg')).toContain('ticket key');
    expect(await page.isDisabled('#nCreate')).toBe(true);
    await page.fill('#nKey', 'FLOW-2');
    await page.getByLabel('Include api').check();
    await page.fill('#b_1', 'main');
    await expect.poll(() => page.textContent('#nPreview')).toContain('checked out in the main checkout');
    await page.click('#nCancel');

    // A create that fails shows the step and its error with Retry and Roll back; rolling back leaves nothing.
    rmSync(join(main, 'local.secrets'));
    await page.keyboard.press('c');
    await page.fill('#nKey', 'FLOW-3');
    await expect.poll(() => page.isEnabled('#nCreate'), { timeout: 20_000 }).toBe(true);
    await page.click('#nCreate');
    await page.locator('#nRetry').waitFor({ timeout: 60_000 });
    expect(await page.textContent('#nFail')).toMatch(/local\.secrets doesn't exist in the main checkout/);
    await page.click('#nRollback');
    await expect.poll(() => page.textContent('#toast'), { timeout: 60_000 }).toMatch(/Rolled back \d+ steps/);
    expect((await p.records()).map((r) => r.key)).toEqual(['FLOW-1']);
    expect(existsSync(join(p.wsDir, 'FLOW-3'))).toBe(false);
    writeFileSync(join(main, 'local.secrets'), '');

    // A changed config asks for review before anything runs.
    writeFileSync(join(main, 'treeyard.config.ts'), readFileSync(join(main, 'treeyard.config.ts'), 'utf8').replace('repos: {', "hooks: { postCreate: [{ run: ['true'] }] },\n  repos: {"));
    await page.request.post(`${new URL(ui.link).origin}/api/reload`, { headers: { 'content-type': 'application/json', 'x-ty-token': ui.token }, data: {} });
    await page.reload();
    await page.locator('#trustBtn').waitFor({ timeout: 20_000 });
    await page.click('#trustBtn');
    await expect.poll(() => page.textContent('#rmBox')).toContain("+   hooks: { postCreate: [{ run: ['true'] }] },");
    await page.click('#trustOk');
    await expect.poll(() => page.isHidden('#trustBtn'), { timeout: 20_000 }).toBe(true);

    // Phone width: the list comes first, the navigation opens from the top bar.
    const phone = await open({ viewport: { width: 390, height: 844 } });
    await phone.click('#navBtn');
    expect(await phone.isVisible('.side')).toBe(true);
    await phone.click('[data-view="ports"]');
    await expect.poll(() => phone.isVisible('.side')).toBe(false);

    // Dark mode renders without errors.
    const dark = await open({ colorScheme: 'dark' });
    const bg = await dark.locator('body').evaluate((el) => (globalThis as unknown as { getComputedStyle: (e: unknown) => { backgroundColor: string } }).getComputedStyle(el).backgroundColor);
    expect(bg).toBe('rgb(16, 17, 19)');

    expect(errors).toEqual([]);
  });
});
