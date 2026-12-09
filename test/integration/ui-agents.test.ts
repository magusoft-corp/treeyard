import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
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

describe.skipIf(!browserReady)('AI agents in the web UI', () => {
  let browser: Browser;
  let ui: Awaited<ReturnType<typeof serve>>;
  const saved = process.env.TREEYARD_AGENTS_HOME;

  afterAll(async () => {
    await browser?.close();
    await ui?.close();
    process.env.TREEYARD_AGENTS_HOME = saved;
  });

  it('offers installed agents once, sets them up and removes them again', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ty-ui-agents-'));
    process.env.TREEYARD_AGENTS_HOME = home;
    mkdirSync(join(home, '.codex'));
    writeFileSync(join(home, '.codex/config.toml'), '# mine\nmodel = "gpt-5"\n');
    mkdirSync(join(home, '.cursor'));

    const { main } = fixture({ config: gitOnlyConfig() });
    const p = await Project.open(main);
    await p.trust();
    ui = await serve(p, { port: 0, open: false, quiet: true });
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(ui.link);

    // The suggestion is computed in the background; the next poll shows it.
    await expect
      .poll(
        async () => {
          await page.reload();
          return page.locator('#agYes').waitFor({ timeout: 3000 }).then(() => true, () => false);
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    expect(await page.textContent('.attn')).toContain('Use Treeyard from Codex and Cursor.');
    await page.click('#agYes');
    await expect.poll(() => page.textContent('#toast')).toContain('Codex and Cursor can use Treeyard; restart them');
    const toml = readFileSync(join(home, '.codex/config.toml'), 'utf8');
    expect(toml).toMatch(/^# mine\nmodel = "gpt-5"\n\n\[mcp_servers\.treeyard\]\ncommand = ".+"\nargs = \[".+cli\.js", "mcp"\]\n$/);
    expect(JSON.parse(readFileSync(join(home, '.cursor/mcp.json'), 'utf8')).mcpServers.treeyard.args.at(-1)).toBe('mcp');
    expect(await page.locator('#agYes').count()).toBe(0);

    await page.click('[data-view=agents]');
    await expect.poll(() => page.textContent('#paneDetail')).toContain('Can use Treeyard');
    expect(await page.textContent('#paneDetail')).toContain('"mcpServers"');
    expect(await page.locator('#agAll').count()).toBe(0);
    await page.click('[data-ag=codex]');
    await expect.poll(() => page.textContent('#toast')).toContain('Removed Treeyard from Codex');
    expect(readFileSync(join(home, '.codex/config.toml'), 'utf8')).toBe('# mine\nmodel = "gpt-5"\n');
    await expect.poll(() => page.locator('[data-ag=codex]').textContent()).toBe('Set up');
    await page.click('#agAll');
    await expect.poll(() => page.locator('[data-ag=codex]').textContent()).toBe('Remove');

    // Dismissed or set-up agents are never offered again.
    await page.click('[data-view=worktrees]');
    await page.reload();
    await page.waitForTimeout(1500);
    expect(await page.locator('#agYes').count()).toBe(0);
    expect(errors).toEqual([]);
  });
});
