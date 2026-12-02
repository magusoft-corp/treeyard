#!/usr/bin/env node
// Builds the example project as real git repos: three "remote" repos and a main checkout with two submodules.
// Usage: node examples/shop/setup.mjs <dir>   →  <dir>/shop is the main checkout to run ty in.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const dir = resolve(process.argv[2] ?? mkdtempSync('/tmp/treeyard-example-'));
if (existsSync(join(dir, 'shop'))) {
  console.error(`${join(dir, 'shop')} already exists`);
  process.exit(1);
}
mkdirSync(join(dir, 'remotes'), { recursive: true });

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Example',
  GIT_AUTHOR_EMAIL: 'example@example.com',
  GIT_COMMITTER_NAME: 'Example',
  GIT_COMMITTER_EMAIL: 'example@example.com',
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'protocol.file.allow',
  GIT_CONFIG_VALUE_0: 'always',
  GIT_CONFIG_KEY_1: 'init.defaultBranch',
  GIT_CONFIG_VALUE_1: 'main',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

function publish(name, src, extra) {
  const work = join(dir, 'remotes', `${name}-src`);
  cpSync(src, work, { recursive: true });
  git(work, 'init', '-q');
  extra?.(work);
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', `Initial ${name}`);
  git(dir, 'clone', '-q', '--bare', work, join('remotes', `${name}.git`));
  return join(dir, 'remotes', `${name}.git`);
}

const api = publish('api', join(here, 'api'));
const web = publish('web', join(here, 'web'));
publish('root', join(here, 'root'), (work) => {
  git(work, 'submodule', 'add', '-q', api, 'services/api');
  git(work, 'submodule', 'add', '-q', web, 'services/web');
});

git(dir, 'clone', '-q', '--recurse-submodules', join('remotes', 'root.git'), 'shop');
const shop = join(dir, 'shop');
git(shop, 'config', 'protocol.file.allow', 'always');
for (const sub of ['services/api', 'services/web']) git(join(shop, sub), 'switch', '-q', 'main');
console.log(shop);
