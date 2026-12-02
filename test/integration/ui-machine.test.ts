import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { Project } from '../../src/core/project.js';
import { addProject } from '../../src/core/projects.js';
import { currentMachineVersion, installService } from '../../src/core/service.js';
import { serve } from '../../src/ui/server.js';
import { fakeRelease, fixture, gitOnlyConfig, REPO } from '../helpers.js';

const browserReady = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();
const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version as string;

describe.skipIf(!browserReady)('machine service UI', () => {
  let browser: Browser;
  let ui: Awaited<ReturnType<typeof serve>>;

  afterAll(async () => {
    await browser?.close();
    await ui?.close();
    delete process.env.TREEYARD_UPDATE_FROM;
    delete process.env.TREEYARD_SERVICE_DIR;
  });

  it('offers an update, shows each project’s config diff, needs a tick, switches and rolls back', { timeout: 600_000 }, async () => {
    const { main } = fixture({ config: gitOnlyConfig().replace("name: '", "seed: [{ run: ['true'] }],\n  name: '") });
    process.env.TREEYARD_SERVICE_DIR = join(process.env.TREEYARD_HOME!, 'units');
    await installService({ source: REPO }, () => {});
    const p = await Project.open(main);
    await addProject(p.root, p.name);
    const [maj, min, pat] = version.split('.').map(Number);
    const patch = `${maj}.${min}.${pat + 1}`;
    process.env.TREEYARD_UPDATE_FROM = fakeRelease(patch);

    ui = await serve(null, { port: 0, open: false, quiet: true, machine: true });
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(ui.link);
    await expect.poll(() => page.textContent('#projMode'), { timeout: 20_000 }).toBe('1 project');
    expect(await page.textContent('#svcLine')).toContain('machine service');

    await page.click('[data-view=updates]');
    await expect.poll(() => page.textContent('#paneDetail'), { timeout: 20_000 }).toContain(`Treeyard ${patch}`);
    expect(await page.textContent('#paneList')).toContain('Machine service');
    await page.click('#uGo');
    await page.locator('#uSwitch').waitFor({ timeout: 300_000 });
    const prep = await page.textContent('#uPrep');
    expect(prep).toContain(`${p.name}: treeyard.config.ts`);
    expect(prep).toContain('commands: {');
    expect(await page.isDisabled('#uSwitch')).toBe(true);
    expect(await currentMachineVersion()).toBe(version);

    await page.check('#uAck2');
    await page.click('#uSwitch');
    await expect.poll(() => page.textContent('#toast'), { timeout: 120_000 }).toContain(`Updated to ${patch}`);
    expect(await currentMachineVersion()).toBe(patch);

    await page.waitForLoadState('load');
    await page.reload();
    await page.click('[data-view=updates]');
    await page.locator('#uBack').waitFor({ timeout: 20_000 });
    expect(await page.textContent('#paneList')).toMatch(new RegExp(`${patch.replace(/\./g, '\\.')}.*installed`));
    await page.click('#uBack');
    await expect.poll(() => page.textContent('#toast'), { timeout: 120_000 }).toContain(`Rolled back to ${version}`);
    expect(await currentMachineVersion()).toBe(version);
    expect(errors).toEqual([]);
  });
});
