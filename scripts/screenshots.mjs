#!/usr/bin/env node
// Regenerates the screenshots in docs/images from a mock project, with Snaptern's MCP server.
//
//   SNAPTERN_MCP=/path/to/snaptern-mcp node scripts/screenshots.mjs [demo dir]
//
// Builds the example shop under the demo dir (default /tmp/acme) with Treeyard installed as a dev
// dependency, creates a few workspaces with running stacks and test runs, starts `ty ui`, then asks
// snaptern-mcp to capture each view (capture_webpage, through the UI's deep links) and frames the
// hero image (beautify_image). Needs Docker and a Chrome or Chromium for Snaptern.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(REPO, 'docs/images');
const dir = resolve(process.argv[2] ?? '/tmp/acme');
const mcpBin = process.env.SNAPTERN_MCP ?? 'snaptern-mcp';

const home = join(dir, '.treeyard');
const agentsHome = join(dir, 'home');
// A copy of Node inside the demo folder, so the pictures show no paths of this machine.
const node = join(dir, 'node/bin/node');
const env = { ...process.env, TREEYARD_HOME: home, TREEYARD_AGENTS_HOME: agentsHome, NO_COLOR: '1' };
const run = (cwd, cmd, ...args) => execFileSync(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] }).toString();
const git = (cwd, ...args) => run(cwd, 'git', '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', ...args);

function cleanup() {
  if (!existsSync(join(dir, 'shop'))) return;
  for (const p of ['shop-shop-142', 'shop-shop-150', 'shop-shop-157', 'shop-review-pr-88']) {
    try {
      execFileSync('docker', ['compose', '-p', `ty-${p}`, 'down', '--volumes', '--remove-orphans'], { stdio: 'ignore' });
    } catch {}
  }
  rmSync(dir, { recursive: true, force: true });
}

// ---------- the mock project ----------

console.log(`Building the demo project in ${dir}`);
cleanup();
mkdirSync(join(dir, 'node/bin'), { recursive: true });
copyFileSync(process.execPath, node);
run(REPO, 'node', 'examples/shop/setup.mjs', dir);
const shop = join(dir, 'shop');
run(REPO, 'npm', 'run', 'build', '--silent');
const tgz = JSON.parse(run(REPO, 'npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', dir))[0].filename;
writeFileSync(join(shop, 'package.json'), JSON.stringify({ name: 'shop', private: true }, null, 2));
run(shop, 'npm', 'install', '--silent', '--no-audit', '--no-fund', '-D', join(dir, tgz));
appendFileSync(join(shop, '.gitignore'), 'node_modules/\n');
git(shop, 'add', 'package.json', 'package-lock.json', '.gitignore');
git(shop, 'commit', '-qm', 'Add Treeyard');
const tyArgs = [join(shop, 'node_modules/treeyard/dist/cli.js')];
const ty = (...args) => {
  console.log(`  ty ${args.join(' ')}`);
  try {
    return execFileSync(node, [...tyArgs, ...args], { cwd: shop, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  } catch (e) {
    return e.stdout?.toString() ?? '';
  }
};

ty('trust', '--yes');
ty('add', 'SHOP-142', 'api', 'web', '--title', 'Round order totals', '--trust');
ty('add', 'SHOP-157', 'api', '--title', 'Fix login redirect', '--trust');
ty('add', 'SHOP-150', 'web', '--title', 'Show stock in the cart', '--trust');
ty('add', 'review-pr-88', 'api=@detached', '--title', 'Review PR 88: faster seed', '--no-start', '--trust');

const ws = (key) => join(dir, 'treeyard/shop', key);
// Some work in progress, so Changes and Tests have something to show.
const api142 = join(ws('SHOP-142'), 'services/api');
writeFileSync(join(api142, 'totals.js'), 'export const roundTotal = (cents) => Math.round(cents / 5) * 5;\n');
writeFileSync(join(api142, 'test/totals.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { roundTotal } from '../totals.js';\n\ntest('rounds to 5 cents', () => assert.equal(roundTotal(1234), 1235));\n");
git(api142, 'add', '-A');
git(api142, 'commit', '-qm', 'Round order totals to 5 cents');
ty('test', 'SHOP-142');
const web142 = join(ws('SHOP-142'), 'services/web');
appendFileSync(join(web142, 'server.js'), '// TODO: show the rounded total in the cart\n');
writeFileSync(join(api142, 'README.md'), 'Totals are rounded to 5 cents.\n');
const api157 = join(ws('SHOP-157'), 'services/api');
writeFileSync(join(api157, 'test/login.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert';\n\ntest('redirects to the cart after login', () => assert.equal('/account', '/cart'));\n");
ty('test', 'SHOP-157');
ty('stop', 'SHOP-150');

// Agents on the "machine": Claude Code and Codex set up, Cursor and Gemini CLI found.
for (const d of ['.claude', '.codex', '.cursor', '.gemini']) mkdirSync(join(agentsHome, d), { recursive: true });
writeFileSync(join(agentsHome, '.codex/config.toml'), 'model = "gpt-5-codex"\n');
ty('agents', 'add', 'claude-code', 'codex');

// ---------- the UI ----------

const ui = spawn(node, [...tyArgs, 'ui', '--local', '--no-open', '--port', '7790'], { cwd: shop, env, stdio: ['ignore', 'pipe', 'inherit'] });
const link = await new Promise((ok, fail) => {
  createInterface({ input: ui.stdout }).on('line', (l) => {
    const m = /(http:\/\/127\.0\.0\.1:\d+\/\?t=[a-f0-9]+)/.exec(l);
    if (m) ok(m[1]);
  });
  ui.on('exit', () => fail(new Error('ty ui exited')));
});
console.log(`UI at ${link}`);
// Wait until the UI has measured every workspace's disk use and found the agents to suggest.
const token = new URL(link).searchParams.get('t');
for (let i = 0; ; i++) {
  const st = await fetch(new URL('/api/state', link), { headers: { 'x-ty-token': token } }).then((r) => r.json());
  if (Object.keys(st.disk ?? {}).length >= 4 && st.agents?.suggestion?.length) break;
  if (i === 120) {
    console.warn('The UI did not finish measuring the workspaces; capturing anyway');
    break;
  }
  await new Promise((r) => setTimeout(r, 1000));
}

// ---------- Snaptern ----------

const mcp = spawn(mcpBin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
createInterface({ input: mcp.stdout }).on('line', (l) => {
  const m = JSON.parse(l);
  waiting.get(m.id)?.(m);
});
let id = 0;
const rpc = (method, params) =>
  new Promise((ok, fail) => {
    const n = ++id;
    waiting.set(n, (m) => (m.error ? fail(new Error(m.error.message)) : ok(m.result)));
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
  });
const tool = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args });
  const text = r.content.find((c) => c.type === 'text')?.text ?? '';
  if (r.isError) throw new Error(`${name}: ${text}`);
  return text;
};
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'treeyard-screenshots', version: '1' } });
mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

mkdirSync(OUT, { recursive: true });
const shots = [
  ['workspaces', 'ws=SHOP-142'],
  ['tests', 'ws=SHOP-157&tab=tests'],
  ['changes', 'ws=SHOP-142&tab=changes'],
  ['new-workspace', 'new=1'],
  ['ports', 'view=ports'],
  ['agents', 'view=agents'],
];
for (const [name, query] of shots) {
  // The plain workspaces shot only feeds the framed hero image.
  const output = join(name === 'workspaces' ? dir : OUT, `${name}.png`);
  console.log(`Capturing ${name}`);
  await tool('capture_webpage', { url: `${link}&${query}`, width: 1440, height: 900, scale: 2, wait: 4, output });
}
console.log('Framing the hero image');
await tool('beautify_image', { input: join(dir, 'workspaces.png'), output: join(OUT, 'hero.png'), backdrop: { preset: 'indigo', padding: 96, radius: 18 } });

mcp.stdin.end();
ui.kill();
if (!process.env.KEEP_DEMO) cleanup();
console.log(`Done: ${OUT}`);
