import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editConfigText, editablePath, readEditable, saveConfig } from '../../src/core/configEdit.js';
import { evalConfig } from '../../src/core/config.js';

const SRC = `import { defineConfig } from 'treeyard';

// The shop project.
export default defineConfig({
  name: 'shop',
  base: 'main',
  repos: {
    api: { path: 'services/api', services: ['api'], checks: { test: { run: ['npm', 'test'] } } },
  },
  compose: {
    files: ['docker-compose.yml'],
    services: {
      api: { ports: { API_PORT: 1 }, http: 'API_PORT' },
    },
  },
  commands: { seed: { run: ['./seed.sh'] } },
});
`;

describe('config editor', () => {
  it('changes values and keeps comments and other keys', () => {
    const out = editConfigText(SRC, [
      { path: ['base'], value: 'develop' },
      { path: ['limits', 'maxRunning'], value: 5 },
      { path: ['compose', 'services', 'db'], value: { ports: { DB_PORT: 6 } } },
      { path: ['repos', 'api', 'base'], value: 'develop' },
      { path: ['tracker'], value: 'https://jira.example.com/browse/{key}' },
    ]);
    expect(out).toContain('// The shop project.');
    expect(out).toContain("base: 'develop'");
    expect(out).toContain("checks: { test: { run: ['npm', 'test'] } }");
    expect(out).toContain('maxRunning: 5');
    expect(out).toContain('DB_PORT: 6');
    expect(out).toContain("commands: { seed: { run: ['./seed.sh'] } }");
  });

  it('removes keys', () => {
    const out = editConfigText(SRC, [{ path: ['compose', 'services', 'api', 'http'] }, { path: ['repos', 'api'] }]);
    expect(out).not.toContain('http:');
    expect(out).not.toContain("path: 'services/api'");
  });

  it('clears the agent and terminal commands', () => {
    const src = SRC.replace("base: 'main',", "base: 'main',\n  agent: { run: ['claude'] },\n  terminal: { run: ['kitty'] },");
    const out = editConfigText(src, [{ path: ['agent'] }, { path: ['terminal'] }]);
    expect(out).not.toContain('agent:');
    expect(out).not.toContain('terminal:');
  });

  it('refuses names that are Object.prototype members', () => {
    expect(editablePath(['repos', 'constructor'])).toBe(false);
    expect(editablePath(['compose', 'services', 'toString', 'ports'])).toBe(false);
  });

  it('refuses paths outside the editor and values computed in code', () => {
    expect(editablePath(['commands', 'seed'])).toBe(false);
    expect(editablePath(['hooks'])).toBe(false);
    expect(() => editConfigText(SRC, [{ path: ['commands', 'seed'], value: {} }])).toThrow(/can't be changed here/);
    const dyn = SRC.replace("base: 'main'", 'base: process.env.BASE ?? "main"');
    expect(() => editConfigText(dyn, [{ path: ['base'], value: 'develop' }])).toThrow(/computed in code/);
    const spread = SRC.replace("name: 'shop',", "name: 'shop',\n  ...shared,");
    expect(() => editConfigText(spread, [{ path: ['base'], value: 'develop' }])).toThrow(/spreads/);
  });

  it('saves only a valid config from the hash it was read at', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ty-cfg-'));
    const file = join(dir, 'treeyard.config.ts');
    await writeFile(file, SRC);
    const ed = await readEditable(file, await evalConfig(SRC, file));
    expect(ed.readOnly).toBeNull();
    expect(ed.values.compose?.services.api.ports).toEqual({ API_PORT: 1 });
    await expect(saveConfig(file, ed.hash, [{ path: ['compose', 'services', 'api', 'ports'], value: { API_PORT: 120 } }], { canRename: true })).rejects.toThrow(/offset from 1 to 99/);
    await expect(saveConfig(file, ed.hash, [{ path: ['name'], value: 'other' }], { canRename: false })).rejects.toThrow(/renaming/);
    const saved = await saveConfig(file, ed.hash, [{ path: ['base'], value: 'develop' }], { canRename: true });
    expect(saved.config.base).toBe('develop');
    expect(await readFile(file, 'utf8')).toContain("base: 'develop'");
    await expect(saveConfig(file, ed.hash, [{ path: ['base'], value: 'main' }], { canRename: true })).rejects.toThrow(/changed since/);
  });
});
