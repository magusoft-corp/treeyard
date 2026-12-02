import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planMigrations, topLevelProps } from '../../src/core/migrations.js';
import { loadConfig } from '../../src/core/config.js';

const legacy = `import { defineConfig } from 'treeyard';

// The shop's config
export default defineConfig({
  name: 'shop',
  repos: { api: { path: 'services/api', services: ['api'] } },
  compose: { files: ['c.yml'], services: { api: { ports: { API_PORT: 1 } } } },
  test: { service: 'api', run: ['npm', 'test', '--'] }, // pattern goes last
  seed: [
    { service: 'api', run: ['npm', 'run', 'seed'] },
    { repo: 'api', run: ['node', '-e', "console.log('}, {')"] },
  ],
  tracker: 'https://t.example/{key}',
});
`;

async function loads(text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ty-mig-'));
  writeFileSync(join(dir, 'treeyard.config.ts'), text);
  return (await loadConfig(dir)).config;
}

describe('config migrations', () => {
  it('finds top-level properties, skipping strings, comments and nesting', () => {
    expect(topLevelProps(legacy)!.props.map((p) => p.key)).toEqual(['name', 'repos', 'compose', 'test', 'seed', 'tracker']);
  });

  it('moves test and seed into commands, keeping what they mean', async () => {
    const plan = planMigrations(legacy);
    expect(plan.applied.map((a) => a.id)).toEqual(['commands-from-test-and-seed']);
    expect(plan.text).not.toMatch(/^ {2}(test|seed):/m);
    expect(plan.diff.some((l) => l.t === '-' && l.s.includes("test: { service: 'api'"))).toBe(true);
    expect(plan.diff.some((l) => l.t === '+' && l.s.trim() === 'commands: {')).toBe(true);
    const before = await loads(legacy);
    const after = await loads(plan.text);
    expect(after.commands).toEqual(before.commands);
    expect(after.tracker).toBe(before.tracker);
    expect(planMigrations(plan.text).applied).toEqual([]);
  });

  it('adds to an existing commands block', async () => {
    const text = `export default {\n  name: 'x',\n  commands: {\n    lint: { run: ['eslint', '.'] },\n  },\n  seed: [{ run: ['seed'] }]\n};\n`;
    const plan = planMigrations(text);
    const c = await loads(plan.text);
    expect(Object.keys(c.commands!).sort()).toEqual(['lint', 'seed']);
  });

  it('leaves current configs alone', () => {
    expect(planMigrations(`export default defineConfig({ name: 'x', commands: { test: { run: ['t'] } } });`).applied).toEqual([]);
  });
});
