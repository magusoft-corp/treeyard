import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO, fixture, gitOnlyConfig } from '../helpers.js';

const ty = (cwd: string, home: string, ...args: string[]) => {
  const r = spawnSync('node', [join(REPO, 'node_modules/jiti/lib/jiti-cli.mjs'), join(REPO, 'src/cli.ts'), ...args], {
    cwd,
    env: { ...process.env, TREEYARD_HOME: home, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), 'ty-cli-')));

describe('cli', () => {
  it('reports errors outside an action’s own handling as one line, not a stack trace', () => {
    const d = scratch();
    const r = ty(d, join(d, 'home'), 'ls');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^error .* is not inside a git repository\n$/);
  });

  it('rejects unknown option values', () => {
    const d = scratch();
    const auto = ty(d, join(d, 'home'), 'service', 'auto', 'maybe');
    expect(auto.code).toBe(1);
    expect(auto.err).toMatch(/Expected on or off/);
    const ch = ty(d, join(d, 'home'), 'update', '--channel', 'nightly');
    expect(ch.code).toBe(1);
    expect(ch.err).toMatch(/--channel must be stable or beta/);
  });

  it('shows the dry-run plan of an untrusted project with trust as a warning, and exits 3 when trust is needed for real', () => {
    const f = fixture({ config: gitOnlyConfig() });
    const dry = ty(f.main, f.home, 'add', 'ABC-1', 'api=feature/ABC-1', '--dry-run');
    expect(dry.err).toBe('');
    expect(dry.code).toBe(0);
    expect(dry.out).toMatch(/! Review the hooks/);
    expect(dry.out).toMatch(/Steps:\n\s+1\./);
    const real = ty(f.main, f.home, 'add', 'ABC-1', 'api=feature/ABC-1');
    expect(real.code).toBe(3);
    expect(real.err).toMatch(/^error Not trusted yet/m);
    const trust = ty(f.main, f.home, 'trust');
    expect(trust.code).toBe(3);
  }, 120_000);
});
