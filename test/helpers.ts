import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = fileURLToPath(new URL('..', import.meta.url));

export const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'protocol.file.allow',
  GIT_CONFIG_VALUE_0: 'always',
};

export function sh(cwd: string, cmd: string, ...args: string[]): string {
  return execFileSync(cmd, args, { cwd, env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

export const git = (cwd: string, ...args: string[]) => sh(cwd, 'git', ...args);

export function hasDocker(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export interface Fixture {
  dir: string;
  main: string;
  home: string;
}

/** Builds the example shop (root + two submodules) under a fresh temp dir with its own TREEYARD_HOME. */
export function fixture(opts: { config?: string } = {}): Fixture {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'treeyard-test-')));
  const main = execFileSync('node', [join(REPO, 'examples/shop/setup.mjs'), dir], { env: { ...process.env, ...GIT_ENV } })
    .toString()
    .trim();
  const home = join(dir, 'home');
  process.env.TREEYARD_HOME = home;
  if (opts.config) {
    writeFileSync(join(main, 'treeyard.config.ts'), opts.config);
    git(main, 'commit', '-qam', 'test config');
    git(main, 'push', '-q', 'origin', 'main');
  }
  return { dir, main, home };
}

/** A project name no other test or stack on this machine uses. */
export const uniqueName = () => `t${Math.random().toString(36).slice(2, 9)}`;

/** A config without a compose stack, for git-only tests that run where Docker is missing. */
export const gitOnlyConfig = (name = uniqueName()) => `import { defineConfig } from 'treeyard';
export default defineConfig({
  name: '${name}',
  repos: {
    api: { path: 'services/api' },
    web: { path: 'services/web' },
  },
  files: [{ copy: 'local.secrets', target: 'config/local.env' }],
});
`;

/** A copy of this package with another version number, packed, to stand in for a release. */
export function fakeRelease(v: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ty-release-')));
  for (const f of ['dist', 'ui', 'README.md', 'LICENSE']) cpSync(join(REPO, f), join(dir, f), { recursive: true });
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  pkg.version = v;
  delete pkg.scripts;
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
  const out = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', dir, dir]).toString();
  return join(dir, JSON.parse(out)[0].filename);
}

