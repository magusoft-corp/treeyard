#!/usr/bin/env node
import { Command, Option } from 'commander';
import { createInterface } from 'node:readline/promises';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { constants as osConstants } from 'node:os';
import { Project, normalizeKey, TrustError, type CreateInput, type RepoChoice, type WorkspaceStatus } from './core/project.js';
import { StepFailed, type Progress } from './core/journal.js';
import { readJournal } from './core/journal.js';
import { caches, checkUpdate, doctor, housekeep, memory, orphans, portsOverview, pruneOrphan, removeCache, treeyardVersion, writeSettings } from './core/machine.js';
import { start as spawnProc, which } from './core/exec.js';
import { exists } from './core/fsutil.js';
import type { Runtime } from './core/registry.js';
import { CONFIG_FILES } from './core/config.js';

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const c = { dim: paint('2'), bold: paint('1'), green: paint('32'), red: paint('31'), yellow: paint('33'), cyan: paint('36') };
const ok = c.green('✓');
const no = c.red('✕');

const STATE_LABEL: Record<string, string> = { running: 'Running', busy: 'Working', stopped: 'Stopped', none: 'No stack', failed: 'Create failed', removing: 'Removal unfinished', creating: 'Creating' };

async function project(): Promise<Project> {
  return Project.open(process.cwd());
}

async function ask(q: string): Promise<string> {
  if (!process.stdin.isTTY) return '';
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(q)).trim().toLowerCase();
  } finally {
    rl.close();
  }
}

function progressPrinter(verbose: boolean): Progress {
  let steps: string[] = [];
  const inPlace = tty && !verbose;
  let open = false;
  const line = (text: string, final: boolean) => {
    if (inPlace) {
      process.stdout.write(`${open ? '\r\x1b[2K' : ''}${text}${final ? '\n' : ''}`);
      open = !final;
    } else process.stdout.write(`${text}\n`);
  };
  return (e) => {
    if (e.type === 'plan') steps = e.steps.map((s) => s.label);
    else if (e.type === 'step') {
      const n = `${c.dim(`${e.index + 1}/${steps.length}`)}`;
      if (e.status === 'running') line(`${n} ${steps[e.index]} …`, false);
      else if (e.status === 'done') line(`${n} ${steps[e.index]} ${ok}`, true);
      else if (e.status === 'undone') line(`${n} ${steps[e.index]} ${c.dim('rolled back')}`, true);
      else if (e.status === 'failed') line(`${n} ${steps[e.index]} ${no}`, true);
    } else if (e.type === 'log' && verbose) process.stdout.write(c.dim(`    ${e.line}\n`));
  };
}

function parseSpec(spec: string): RepoChoice {
  const i = spec.indexOf('=');
  const name = i < 0 ? spec : spec.slice(0, i);
  let val = i < 0 ? '' : spec.slice(i + 1);
  const out: RepoChoice = { name };
  const at = val.lastIndexOf('@');
  if (at >= 0 && !val.slice(at).startsWith('@{')) {
    const suffix = val.slice(at + 1);
    val = val.slice(0, at);
    if (suffix === 'detached') out.detached = true;
    else if (suffix) out.base = suffix;
  }
  if (val) out.branch = val;
  return out;
}

function parsePairs(list: string[] | undefined, what: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const x of list ?? []) {
    const [k, v] = x.split('=');
    if (!k || !v) throw new Error(`Expected ${what} as name=value, got "${x}"`);
    out[k] = v;
  }
  return out;
}

const collect = (v: string, prev: string[] = []) => [...prev, ...v.split(',').filter(Boolean)];

function fail(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e);
  process.stderr.write(`${c.red('error')} ${msg}\n`);
  process.exit(e instanceof TrustError ? 3 : 1);
}

function printWorkspaces(list: WorkspaceStatus[]) {
  if (!list.length) {
    console.log(c.dim('No workspaces yet. Create one with: ty add <KEY> <repo>=<branch>'));
    return;
  }
  const rows = list.map((w) => [
    w.key,
    STATE_LABEL[w.state] ?? w.state,
    w.block ? `${w.block.lo}–${w.block.hi}` : '—',
    [w.root.branch ?? '(detached)', ...w.repos.map((r) => `${r.name}:${r.branch ?? '(detached)'}`)].join(' '),
    w.lastTest ? `${w.lastTest.ok ? '✓' : '✕'} ${w.lastTest.summary}` : '',
    w.title === w.key ? '' : w.title,
  ]);
  const head = ['KEY', 'STATE', 'PORTS', 'BRANCHES', 'LAST TEST', 'TITLE'];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  console.log(c.dim(head.map((h, i) => h.padEnd(widths[i])).join('  ')));
  for (const r of rows) console.log(r.map((x, i) => x.padEnd(widths[i])).join('  '));
}

async function handleCreateFailure(p: Project, key: string, e: unknown, opts: { keep?: boolean; verbose?: boolean }): Promise<never> {
  if (!(e instanceof StepFailed)) fail(e);
  process.stderr.write(`\n${c.red(`${e.step.label} failed.`)} ${e.step.error}\n${c.dim(`Log: ${e.logFile}`)}\n`);
  const ty = await p.ty();
  if (opts.keep) {
    process.stderr.write(`The finished steps are kept. Continue with ${c.bold(`${ty} add ${key} --resume`)} or undo them with ${c.bold(`${ty} add ${key} --rollback`)}.\n`);
    process.exit(1);
  }
  for (;;) {
    const a = process.stdin.isTTY ? await ask(`[r]etry this step, roll [b]ack, or [k]eep as is? `) : 'b';
    if (a === 'r') {
      try {
        await p.resumeCreate(key, progressPrinter(!!opts.verbose));
        console.log(`\n${ok} ${c.bold(key)} is ready.`);
        process.exit(0);
      } catch (e2) {
        if (!(e2 instanceof StepFailed)) fail(e2);
        process.stderr.write(`\n${c.red(`${e2.step.label} failed again.`)} ${e2.step.error}\n`);
        continue;
      }
    }
    if (a === 'k') {
      process.stderr.write(`Kept. Continue later with ${ty} add ${key} --resume, or roll back with ${ty} add ${key} --rollback.\n`);
      process.exit(1);
    }
    const unattended = !process.stdin.isTTY;
    if (unattended) process.stderr.write('Rolling back, so nothing is left behind (pass --keep to keep the finished steps).\n');
    await p.rollbackCreate(key, progressPrinter(!!opts.verbose), { record: unattended }).catch(fail);
    process.stderr.write(`Rolled back: worktrees, port block and containers removed.\n`);
    if (unattended) process.stderr.write(`The log stays at ${e.logFile}; Treeyard shows this failure until it is dismissed.\n`);
    process.exit(1);
  }
}

async function ensureTrusted(p: Project, key?: string, yes?: boolean, ref?: string): Promise<void> {
  const target = key ? await p.record(key) : ref ? { ref } : undefined;
  const r = await p.trustReview(target);
  if (r.trusted) return;
  if (ref) console.log(c.dim(`Files at ${ref}, which the new workspace checks out:`));
  console.log(c.bold(r.firstTime ? `Review before Treeyard runs ${p.name}'s hooks, compose files and templates:` : 'These files changed since you last trusted them:'));
  for (const ch of r.changes) {
    console.log(`\n${c.cyan(ch.file)}`);
    for (const l of ch.diff.slice(0, 200)) console.log(l.t === '+' ? c.green(`+ ${l.s}`) : l.t === '-' ? c.red(`- ${l.s}`) : c.dim(`  ${l.s}`));
  }
  if (!yes) {
    if (!process.stdin.isTTY) throw new TrustError(`Not trusted yet. Run \`${await p.ty()} trust${key ? ` ${key}` : ''}\` in a terminal, or pass --trust.`);
    const a = await ask('\nTrust this version? [y/N] ');
    if (a !== 'y' && a !== 'yes') throw new TrustError('Not trusted; nothing ran.');
  }
  await p.trust(target);
  console.log(`${ok} Trusted; Treeyard asks again if these files change.`);
  // A newly trusted branch config may list more files; show those too.
  if (key) await ensureTrusted(p, key, yes);
}

const program = new Command();
program.name('ty').description('One worktree set and one isolated Docker stack per task.').version(await treeyardVersion());
program.showHelpAfterError();

program
  .command('init')
  .description('write a starter treeyard.config.ts in this folder')
  .action(async () => {
    for (const f of CONFIG_FILES) if (await exists(join(process.cwd(), f))) fail(`${f} already exists`);
    const name = process.cwd().split('/').pop()!.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 30);
    const text = `import { defineConfig } from 'treeyard';

export default defineConfig({
  name: '${name}',
  base: 'main',
  repos: {
    // api: { path: 'services/api', base: 'main', services: ['api'], checks: { test: { run: ['npm', 'test'] } } },
  },
  compose: {
    files: ['docker-compose.treeyard.yml'],
    services: {
      // api: { ports: { API_PORT: 1 }, http: 'API_PORT', memory: 0.5 },
      // db: { ports: { DB_PORT: 6 } },
    },
  },
  // test: { service: 'api', run: ['npm', 'test', '--'] },
});
`;
    await writeFile(join(process.cwd(), 'treeyard.config.ts'), text);
    console.log(`${ok} Wrote treeyard.config.ts. Describe your repos and services, then run ty doctor.`);
  });

/** Shows the plan of a new workspace, then creates it; shared by `ty add` and `ty review`. */
async function createWorkspace(p: Project, input: CreateInput, o: { trust?: boolean; dryRun?: boolean; verbose?: boolean; keep?: boolean }): Promise<void> {
  const key = input.key;
  let plan = await p.plan(input);
  if (!plan.trusted && plan.trustRef && !o.dryRun) {
    await ensureTrusted(p, undefined, o.trust, plan.trustRef);
    plan = await p.plan(input);
  }
  console.log(`${c.bold(plan.key)} ${c.dim(`→ ${plan.folder}`)}`);
  for (const r of [plan.root, ...plan.repos]) console.log(`  ${r.name.padEnd(12)} ${r.branch ?? '(detached)'}  ${c.dim(r.error ?? r.describe)}`);
  if (plan.services.length || plan.hostServices.length)
    console.log(`  ${'stack'.padEnd(12)} ${plan.stack}${plan.block ? ` · ports ${plan.block.lo}–${plan.block.hi} on 127.0.0.1` : ' · internal only'}${plan.memoryNeeded ? c.dim(` · about ${plan.memoryNeeded} GB`) : ''}`);
  else console.log(c.dim('  Root only: no stack starts; add a repo later with ty add-repo.'));
  let problems = plan.problems;
  if (o.dryRun && !plan.trusted) {
    console.log(c.yellow(`! ${problems[0]}`));
    problems = problems.slice(1);
  }
  if (problems.length) fail(`Can’t create yet:\n  ${problems.join('\n  ')}`);
  if (plan.memoryNeeded && input.start !== false) {
    const m = await memory();
    const free = (m.limit - m.used) / 1024 ** 3;
    if (m.limit && plan.memoryNeeded > free) console.log(c.yellow(`! Needs about ${plan.memoryNeeded.toFixed(1)} GB of Docker memory; ${free.toFixed(1)} GB free. Stop another stack first, or it may not start.`));
  }
  if (o.dryRun) {
    console.log(c.dim('\nSteps:'));
    plan.steps.forEach((s, i) => console.log(c.dim(`  ${i + 1}. ${s}`)));
    return;
  }
  console.log('');
  const t0 = Date.now();
  await p.create(input, progressPrinter(!!o.verbose)).catch((e) => handleCreateFailure(p, key, e, o));
  console.log(`\n${ok} ${c.bold(key)} is ready in ${Math.round((Date.now() - t0) / 1000)} s.`);
  const env = await p.env(key);
  for (const [n, u] of Object.entries(env.urls)) console.log(`  ${n.padEnd(12)} ${u}`);
  for (const s of (await p.status(key, { git: false })).services.filter((x) => x.hostCommand)) console.log(`  ${s.name} on the host: ${c.cyan(s.hostCommand!)}`);
  console.log(c.dim(`  cd ${env.root}`));
}

program
  .command('review')
  .description('create a workspace from a pull request link or a branch: every repo that has the branch gets it checked out')
  .argument('<pr-or-branch>', 'pull request link, #12, api#12, or a branch name')
  .argument('[repos...]', 'only these repos (default: every repo that has the branch)')
  .option('-k, --key <key>', 'workspace key (default: the ticket in the branch name, or PR-<number>)')
  .option('-t, --title <title>', 'title shown in the UI (default: the pull request title)')
  .option('--run <service=runtime...>', 'docker, host or off per service', collect)
  .option('--with <services...>', 'turn on optional services', collect)
  .option('--no-ports', 'internal only: no port block, no host ports')
  .option('--no-cache', 'build images for this workspace only')
  .option('--no-start', 'create worktrees and config without starting the stack')
  .option('--keep', 'on failure keep the finished steps instead of rolling back')
  .option('--trust', 'trust the project’s hooks and compose files without asking')
  .option('--dry-run', 'show the plan without changing anything')
  .option('-v, --verbose', 'print command output')
  .action(async (query: string, only: string[], o) => {
    const p = await project();
    try {
      const { reviewTarget } = await import('./core/pulls.js');
      const t = await reviewTarget(p, query);
      for (const w of t.warnings) console.log(c.yellow(`! ${w}`));
      if (t.workspace && !o.key) fail(`${t.branch} is already checked out in the workspace ${t.workspace}; update it with \`ty pull ${t.workspace}\``);
      const unknown = only.filter((n) => !t.repos.some((r) => r.name === n));
      if (unknown.length) fail(`Unknown repo ${unknown.join(', ')}; this project has ${t.repos.map((r) => r.name).join(', ')}`);
      const missing = only.filter((n) => !t.repos.find((r) => r.name === n)?.available);
      if (missing.length) fail(`${missing.join(', ')} has no checkout in the main project; run \`git submodule update --init\` there first`);
      const key = normalizeKey(o.key ?? t.key);
      if (!key) fail(`Can’t make a workspace key from “${t.branch}”; pass one with --key`);
      const picked = t.repos.filter((r) => r.available && (only.length ? only.includes(r.name) : r.hasBranch));
      for (const r of t.repos) console.log(`  ${r.name.padEnd(12)} ${r.hasBranch ? r.branch : c.dim('no such branch')}${r.pr ? `  #${r.pr.number} ${r.pr.state} · ${r.pr.checks}  ${c.dim(r.pr.url)}` : ''}`);
      const choice = (r: (typeof t.repos)[number]) => (r.hasBranch ? { branch: r.branch, base: r.base, detached: r.detached } : { detached: true, base: r.base });
      const root = t.repos[0];
      await createWorkspace(
        p,
        {
          key,
          title: o.title ?? (t.title || undefined),
          root: picked.includes(root) ? choice(root) : { detached: true, base: root.base },
          repos: picked.filter((r) => r !== root).map((r) => ({ name: r.name, ...choice(r) })),
          runtimes: parsePairs(o.run, '--run') as Record<string, Runtime>,
          optional: o.with ?? [],
          ports: o.ports,
          cache: o.cache === false ? false : undefined,
          start: o.start,
        },
        o,
      );
    } catch (e) {
      fail(e);
    }
  });

program
  .command('pulls')
  .description('open pull requests of the root and every repo, one line per branch (through the GitHub CLI)')
  .option('-r, --repo <name>', 'only pull requests of this repo (root for the main repo)')
  .option('-l, --label <label>', 'only pull requests with this label')
  .addOption(new Option('--review <state>', 'mine: you reviewed; not-mine: you haven’t; approved; changes-requested; pending').choices(['mine', 'not-mine', 'approved', 'changes-requested', 'pending']))
  .addOption(new Option('--mine [how]', 'only pull requests that are yours: assigned, requested (your review), author, or involved (any of them)').choices(['assigned', 'requested', 'author', 'involved']).preset('involved'))
  .option('--draft', 'only drafts')
  .option('--ready', 'only pull requests that are ready for review')
  .option('--json')
  .action(async (o) => {
    if (o.draft && o.ready) fail('Choose --draft or --ready, not both');
    const p = await project();
    const { listPulls } = await import('./core/pulls.js');
    const filter = { repo: o.repo, label: o.label, review: o.review, me: o.mine, draft: o.draft ? true : o.ready ? false : undefined };
    const r = await listPulls(p, filter).catch(fail);
    if (o.json) return console.log(JSON.stringify(r, null, 2));
    if (!r.gh) fail('gh isn’t on your PATH; install the GitHub CLI and run `gh auth login`');
    for (const e of r.errors) console.log(c.yellow(`! ${e}`));
    for (const g of r.groups) {
      const labels = [...new Set(g.pulls.flatMap((x) => x.labels))];
      const draft = g.pulls.every((x) => x.draft) ? c.dim('  draft') : '';
      console.log(`${g.branch.padEnd(40)} ${g.pulls.map((x) => `${x.repo}#${x.number}`).join(' ').padEnd(24)} ${g.title}${draft}${labels.length ? c.dim(`  [${labels.join(', ')}]`) : ''}${g.workspace ? c.green(`  (workspace ${g.workspace})`) : ''}`);
    }
    if (r.errors.length && !r.groups.length) process.exit(1);
    if (!r.groups.length) console.log(Object.values(filter).some((v) => v !== undefined) ? 'No open pull requests match.' : 'No open pull requests.');
  });

program
  .command('pull')
  .description('bring a workspace up to date with what was pushed to its branches (fast-forward only)')
  .argument('<key>')
  .action(async (key: string) => {
    const p = await project();
    const { pullUpdates } = await import('./core/pulls.js');
    const r = await pullUpdates(p, normalizeKey(key)).catch(fail);
    for (const x of r) console.log(`${x.repo.padEnd(12)} ${x.ok ? x.result : c.red(x.result)}`);
    if (r.some((x) => !x.ok)) process.exit(1);
  });

program
  .command('add')
  .description('create a workspace: root worktree, repo worktrees, port block and stack')
  .argument('[key]', 'ticket key (ABC-123) or slug; a pasted URL or branch name works too; left out, one is derived from the title or the checked-out ref')
  .argument('[repos...]', 'root=<branch> and <repo>=<branch>[@<base>|@detached], e.g. api=feature/ABC-1 web=@detached root=develop@detached')
  .option('-t, --title <title>', 'title shown in the UI')
  .option('--run <service=runtime...>', 'docker, host or off per service', collect)
  .option('--with <services...>', 'turn on optional services', collect)
  .option('--no-ports', 'internal only: no port block, no host ports')
  .option('--no-cache', 'build images for this workspace only')
  .option('--no-start', 'create worktrees and config without starting the stack')
  .option('--resume', 'continue an unfinished create')
  .option('--rollback', 'undo an unfinished create')
  .option('--keep', 'on failure keep the finished steps instead of rolling back')
  .option('--trust', 'trust the project’s hooks and compose files without asking')
  .option('--dry-run', 'show the plan without changing anything')
  .option('-v, --verbose', 'print command output')
  .action(async (keyRaw: string | undefined, specs: string[], o) => {
    const p = await project();
    // A first argument naming the root or a repo before `=` is a repo choice, not a key: `ty add root=develop@detached`.
    // Anything else, such as a pasted ticket URL with a query string, stays a key.
    const first = keyRaw?.split('=')[0] ?? '';
    if (keyRaw?.includes('=') && (first === 'root' || Object.hasOwn(p.loaded?.config.repos ?? {}, first))) {
      specs = [keyRaw, ...specs];
      keyRaw = undefined;
    }
    let key = normalizeKey(keyRaw ?? '');
    try {
      if (!key && (o.resume || o.rollback)) throw new Error('Name the workspace to resume or roll back');
      if (o.resume) {
        await p.resumeCreate(key, progressPrinter(o.verbose)).catch((e) => handleCreateFailure(p, key, e, o));
        console.log(`\n${ok} ${c.bold(key)} is ready.`);
        return;
      }
      if (o.rollback) {
        await p.rollbackCreate(key, progressPrinter(o.verbose));
        console.log(`${ok} Rolled back ${key}; nothing is left behind.`);
        return;
      }
      const choices = specs.map(parseSpec);
      const root = choices.find((x) => x.name === 'root');
      const rootChoice = root ? { branch: root.branch, base: root.base, detached: root.detached } : undefined;
      const autoKey = !key;
      key = await p.resolveKey({ key, title: o.title, root: rootChoice });
      if (!key) throw new Error('Name the workspace: this project’s key pattern accepts no derived key');
      const input: CreateInput = {
        key,
        autoKey,
        title: o.title,
        root: rootChoice,
        repos: choices.filter((x) => x.name !== 'root'),
        runtimes: parsePairs(o.run, '--run') as Record<string, Runtime>,
        optional: o.with ?? [],
        ports: o.ports,
        cache: o.cache === false ? false : undefined,
        start: o.start,
      };
      await createWorkspace(p, input, o);
    } catch (e) {
      fail(e);
    }
  });

program
  .command('add-repo')
  .description('add a repo worktree to an existing workspace')
  .argument('<key>')
  .argument('<repo>', '<repo>=<branch>[@<base>|@detached]')
  .action(async (key: string, spec: string) => {
    const p = await project();
    try {
      const w = await p.addRepo(normalizeKey(key), parseSpec(spec), progressPrinter(false));
      console.log(`${ok} Added ${spec.split('=')[0]} to ${w.key}. Restart the stack to start its services: ty start ${w.key}`);
    } catch (e) {
      fail(e);
    }
  });

program
  .command('ls')
  .description('list workspaces with their state, ports and branches')
  .option('--json', 'print JSON')
  .option('--git', 'include ahead/behind and changes (slower)')
  .action(async (o) => {
    const p = await project();
    const list = await p.list({ git: !!o.git || !!o.json }).catch(fail);
    if (o.json) return console.log(JSON.stringify(list, null, 2));
    printWorkspaces(list);
    for (const r of await p.rolledBack().catch(() => []))
      console.log(`${c.yellow('!')} ${c.bold(r.key)}: creating it failed${r.step ? ` at "${r.step}"` : ''} and was rolled back ${c.dim(`(${new Date(r.at).toLocaleString()}, log ${r.log})`)}`);
  });

program
  .command('status')
  .description('show one workspace in detail')
  .argument('<key>')
  .option('--json')
  .action(async (key: string, o) => {
    const p = await project();
    const s = await p.status(normalizeKey(key)).catch(fail);
    if (o.json) return console.log(JSON.stringify(s, null, 2));
    console.log(`${c.bold(s.key)} ${s.title !== s.key ? s.title : ''}\n  ${STATE_LABEL[s.state]}${s.stack ? ` · ${s.stack}` : ''}${s.block ? ` · ports ${s.block.lo}–${s.block.hi}` : ''}\n  ${s.path}`);
    for (const r of [s.root, ...s.repos])
      console.log(`  ${r.name.padEnd(12)} ${(r.branch ?? '(detached)').padEnd(40)} ${r.ahead ?? 0}↑ ${r.behind ?? 0}↓ ${r.baseRef ?? r.base}${r.behind ? c.yellow(' base moved') : ''}${r.changes.length ? c.yellow(` · ${r.changes.length} changed`) : ''}`);
    for (const sv of s.services) console.log(`  ${c.dim('service')} ${sv.name.padEnd(12)} ${sv.runtime.padEnd(7)} ${sv.state ?? ''} ${sv.ports.map((x) => `${x.env}=${x.port}`).join(' ')}`);
    if (s.journal) console.log(c.yellow(`  Unfinished ${s.journal.op}${s.journal.failedStep ? `: ${s.journal.failedStep} failed (${s.journal.error})` : ''}`));
  });

program
  .command('start')
  .description('start the workspace’s stack')
  .argument('<key>')
  .option('--no-cache', 'build images for this workspace only, from now on')
  .option('--cache', 'reuse shared images again')
  .option('--force', 'start even when the running-stack limit is reached')
  .option('--trust', 'trust changed hooks and compose files without asking')
  .option('-v, --verbose')
  .action(async (key: string, o) => {
    const p = await project();
    key = normalizeKey(key);
    try {
      await ensureTrusted(p, key, o.trust);
      const cache = process.argv.includes('--no-cache') ? false : process.argv.includes('--cache') ? true : undefined;
      const svcs = await p.start(key, { cache, force: o.force }, o.verbose ? (l) => console.log(c.dim(`  ${l}`)) : undefined);
      console.log(`${ok} ${p.stackName(key)} is up: ${svcs.join(', ')}`);
      const env = await p.env(key);
      for (const [n, u] of Object.entries(env.urls)) console.log(`  ${n.padEnd(12)} ${u}`);
    } catch (e) {
      fail(e);
    }
  });

program
  .command('stop')
  .description('stop the stack; data and the port block are kept')
  .argument('<key>')
  .action(async (key: string) => {
    const p = await project();
    await p.stop(normalizeKey(key)).catch(fail);
    console.log(`${ok} Stopped ${p.stackName(normalizeKey(key))}. Data and the port block are kept.`);
  });

function abortOnSigint(): AbortController {
  const ac = new AbortController();
  process.once('SIGINT', () => {
    process.stderr.write(c.yellow('\nCancelling…\n'));
    ac.abort();
  });
  return ac;
}

program
  .command('test')
  .description('run the configured test command, optionally with a pattern')
  .argument('<key>')
  .argument('[pattern]', 'passed to the test command; empty runs everything')
  .action(async (key: string, pattern = '') => {
    const p = await project();
    const ac = abortOnSigint();
    try {
      const r = await p.test(normalizeKey(key), pattern, (l) => console.log(l), ac.signal);
      console.log(`\n${r.ok ? ok : no} ${normalizeKey(key)}: ${r.summary}`);
      process.exit(r.ok ? 0 : r.code || 1);
    } catch (e) {
      fail(e);
    }
  });

program
  .command('run')
  .description('run a named command from treeyard.config.ts; without a name, list them')
  .argument('<key>')
  .argument('[name]')
  .argument('[args...]', 'passed to the command (after -- if they start with -)')
  .option('--json', 'list commands as JSON')
  .allowUnknownOption()
  .action(async (key: string, name: string | undefined, args: string[], o) => {
    const p = await project();
    key = normalizeKey(key);
    try {
      if (!name) {
        const list = await p.commandsOf(key);
        if (o.json) return console.log(JSON.stringify(list, null, 2));
        if (!list.length) return console.log(c.dim('No commands in treeyard.config.ts; add them under `commands`.'));
        const w = Math.max(...list.map((x) => x.name.length));
        for (const x of list) console.log(`${x.available ? ' ' : c.dim('·')} ${x.name.padEnd(w)}  ${x.description ?? c.dim(x.steps.join(' → '))}${x.available ? '' : c.dim(`  (${x.reason})`)}`);
        return;
      }
      await ensureTrusted(p, key);
      const ac = abortOnSigint();
      const r = await p.runCommand(key, name, args, (l) => console.log(l), ac.signal);
      if (r.summary) console.log(`\n${r.ok ? ok : no} ${key}: ${r.summary}`);
      else if (!r.ok) console.error(`\n${no} ${name} exited with ${r.code}`);
      process.exit(r.ok ? 0 : r.code || 1);
    } catch (e) {
      fail(e);
    }
  });

program
  .command('check')
  .description('run lint, typecheck and tests for the root and every repo, as configured')
  .argument('<key>')
  .action(async (key: string) => {
    const p = await project();
    const ac = abortOnSigint();
    try {
      const t0 = Date.now();
      const r = await p.check(normalizeKey(key), (l) => console.log(l), ac.signal);
      const failed = r.results.filter((x) => !x.ok);
      console.log(failed.length ? `\n${no} ${failed.length} check${failed.length > 1 ? 's' : ''} failed: ${failed.map((f) => `${f.repo} · ${f.name}`).join(', ')}` : `\n${ok} All checks passed in ${Math.round((Date.now() - t0) / 1000)} s`);
      process.exit(r.ok ? 0 : 1);
    } catch (e) {
      fail(e);
    }
  });

program
  .command('seed')
  .description('reset the test data: restore the cached seeded snapshot, or run the seed command')
  .argument('<key>')
  .option('--fresh', 'run the seed command even when a cached snapshot matches')
  .action(async (key: string, o) => {
    const p = await project();
    const how = await p.seed(normalizeKey(key), (l) => console.log(c.dim(l)), { fresh: o.fresh }).catch(fail);
    console.log(`${ok} ${how === 'restored' ? 'Reset to seed from the cached snapshot' : 'Seeded'}: ${normalizeKey(key)}`);
  });

const snapshot = program.command('snapshot').description('named snapshots of a workspace’s volumes');
snapshot
  .command('save')
  .argument('<key>')
  .argument('<name>')
  .description('save every volume of the stack under a name (the stack pauses meanwhile)')
  .action(async (key: string, name: string) => {
    const p = await project();
    await p.saveSnapshot(normalizeKey(key), name, (l) => console.log(c.dim(l))).catch(fail);
    console.log(`${ok} Saved snapshot ${name}`);
  });
snapshot
  .command('ls')
  .argument('<key>')
  .option('--json')
  .action(async (key: string, o) => {
    const p = await project();
    const list = await p.listSnapshots(normalizeKey(key)).catch(fail);
    if (o.json) return console.log(JSON.stringify(list, null, 2));
    if (!list.length) return console.log('No snapshots yet.');
    for (const x of list) console.log(`${x.name.padEnd(24)} ${c.dim(new Date(x.created).toLocaleString())}  ${x.volumes.join(', ')}`);
  });
snapshot
  .command('restore')
  .argument('<key>')
  .argument('<name>')
  .action(async (key: string, name: string) => {
    const p = await project();
    await p.restoreSnapshot(normalizeKey(key), name, (l) => console.log(c.dim(l))).catch(fail);
    console.log(`${ok} Restored ${name}`);
  });
snapshot
  .command('rm')
  .argument('<key>')
  .argument('<name>')
  .action(async (key: string, name: string) => {
    const p = await project();
    await p.removeSnapshot(normalizeKey(key), name).catch(fail);
    console.log(`${ok} Removed snapshot ${name}`);
  });

program
  .command('logs')
  .description('show service logs')
  .argument('<key>')
  .argument('[service]')
  .option('-f, --follow')
  .option('-n, --tail <lines>', 'lines from the end', '200')
  .action(async (key: string, service: string | undefined, o) => {
    const p = await project();
    const ac = abortOnSigint();
    const code = await p.logs(normalizeKey(key), service, { follow: o.follow, tail: Number(o.tail) }, (l) => console.log(l), ac.signal).catch(fail);
    process.exit(ac.signal.aborted ? 0 : code);
  });

program
  .command('env')
  .description('paths, ports, URLs and commands of a workspace, for agents and scripts')
  .argument('<key>')
  .option('--json', 'print JSON')
  .action(async (key: string, o) => {
    const p = await project();
    const env = await p.env(normalizeKey(key)).catch(fail);
    if (o.json) return console.log(JSON.stringify(env, null, 2));
    for (const [k, v] of Object.entries(env.env)) console.log(`${k}=${v}`);
  });

program
  .command('rm')
  .description('remove a workspace: stack and volumes, repo worktrees, root, then the port block')
  .argument('<key>')
  .option('--resume', 'continue an unfinished removal')
  .option('-y, --yes', 'don’t ask for confirmation')
  .option('-v, --verbose')
  .action(async (key: string, o) => {
    const p = await project();
    key = normalizeKey(key);
    try {
      const j = await readJournal(p.config.name, key);
      if (!o.resume && j?.op !== 'remove') {
        const plan = await p.removePlan(key);
        console.log(`${c.bold(`Remove ${plan.key}`)}${plan.title !== plan.key ? ` · ${plan.title}` : ''}`);
        if (plan.merged) console.log(`${ok} Its branches were merged or deleted on origin.`);
        if (plan.dirty.length) {
          console.log(`${no} ${c.red('Can’t remove: uncommitted changes.')} Commit, stash or discard them first. Submodule pointers in the root are ignored.`);
          for (const d of plan.dirty) for (const ch of d.changes) console.log(`   ${c.yellow(ch.code.padEnd(2))} ${d.repo === 'root' ? '' : d.repo + '/'}${ch.file}`);
          process.exit(1);
        }
        if (plan.unpushed.length) console.log(c.yellow(`! Unpushed commits: ${plan.unpushed.map((u) => `${u.repo} is ${u.count} ahead`).join(', ')}. Branches stay in git; only the folders go.`));
        console.log(c.dim(`Folder ${plan.path}${plan.volumes.length ? ` · volumes ${plan.volumes.join(', ')}` : ''}`));
        console.log(c.dim('Removes, in this order:'));
        plan.steps.forEach((s, i) => console.log(c.dim(`  ${i + 1}. ${s}`)));
        if (!o.yes) {
          if (!process.stdin.isTTY) fail('Pass --yes to remove without a terminal');
          const a = await ask('Remove? [y/N] ');
          if (a !== 'y' && a !== 'yes') process.exit(1);
        }
      }
      await p.remove(key, { resume: o.resume || j?.op === 'remove' }, progressPrinter(o.verbose));
      console.log(`${ok} Removed ${key}`);
    } catch (e) {
      if (e instanceof StepFailed) {
        process.stderr.write(`\n${c.red(`${e.step.label} failed:`)} ${e.step.error}\n${c.dim(`Log: ${e.logFile}`)}\nThe finished steps are saved; ${c.bold(`${await p.ty()} rm ${key} --resume`)} continues here.\n`);
        process.exit(1);
      }
      fail(e);
    }
  });

program
  .command('fetch')
  .description('fetch origin for every repo of a workspace and show how far each base moved')
  .argument('<key>')
  .action(async (key: string) => {
    const p = await project();
    const r = await p.fetch(normalizeKey(key)).catch(fail);
    for (const x of r) console.log(`${x.repo.padEnd(12)} ${x.behind ? c.yellow(`${x.behind} behind ${x.base}; rebase when ready`) : `up to date with ${x.base}`}`);
  });

program
  .command('set')
  .description('choose where a service runs: docker, host (prints the command) or off')
  .argument('<key>')
  .argument('<service>')
  .option('--run <runtime>', 'docker | host | off')
  .option('--port <ENV=port>', 'move a host port inside the workspace’s block, e.g. API_PORT=20150')
  .action(async (key: string, service: string, o) => {
    const p = await project();
    key = normalizeKey(key);
    if (!o.run && !o.port) fail('Pass --run and/or --port');
    if (o.run) {
      if (!['docker', 'host', 'off'].includes(o.run)) fail('--run must be docker, host or off');
      await p.setRuntime(key, service, o.run).catch(fail);
      console.log(`${ok} ${service} now ${o.run === 'off' ? 'off' : o.run === 'host' ? 'runs on your machine' : 'runs in Docker'}; applies on the next ty start ${key}`);
    }
    if (o.port) {
      const [env, val] = String(o.port).split('=');
      await p.setPort(key, env, Number(val)).catch(fail);
      console.log(`${ok} ${env} is now ${val}; applies on the next ty start ${key}`);
    }
  });

program
  .command('ports')
  .description('every port: main stack, workspace blocks and conflicts')
  .option('--json')
  .action(async (o) => {
    const p = await project();
    const r = await portsOverview(p).catch(fail);
    if (o.json) return console.log(JSON.stringify(r, null, 2));
    for (const b of r.blocks) console.log(`${c.dim(`${b.lo}–${b.hi}`)}  ${b.project}/${b.owner}`);
    console.log('');
    for (const row of r.rows)
      console.log(`${String(row.port).padEnd(6)} ${row.service.padEnd(14)} ${row.owner.padEnd(20)} ${row.state === 'conflict' ? c.red(`in use by ${row.holder?.process ?? 'another process'}${row.holder?.pid ? ` (pid ${row.holder.pid})` : ''}`) : row.state}`);
  });

program
  .command('prune')
  .description('remove orphaned stacks (labelled as owned by Treeyard, workspace gone)')
  .option('-y, --yes')
  .action(async (o) => {
    const list = await orphans().catch(fail);
    if (!list.length) return console.log('Nothing to clean up.');
    for (const x of list) console.log(`${x.composeProject}: ${x.reason}; ${x.services.length} containers, ports ${x.ports.join(', ') || 'none'}`);
    if (!o.yes) {
      if (!process.stdin.isTTY) fail('Pass --yes to prune without a terminal');
      if (!['y', 'yes'].includes(await ask('Remove these stacks and their volumes? [y/N] '))) process.exit(1);
    }
    for (const x of list) {
      await pruneOrphan(x.composeProject).catch(fail);
      console.log(`${ok} Removed ${x.composeProject}`);
    }
  });

const cache = program.command('cache').description('shared images built by Treeyard');
cache
  .command('ls')
  .option('--json')
  .action(async (o) => {
    const p = await project();
    const rows = await caches(p).catch(fail);
    if (o.json) return console.log(JSON.stringify(rows, null, 2));
    if (!rows.length) return console.log('No caches yet.');
    for (const r of rows) console.log(`${r.kind.padEnd(9)} ${r.name.padEnd(20)} ${r.key.padEnd(24)} ${(r.size / 1e9).toFixed(2)} GB  ${r.usedBy.length ? r.usedBy.join(', ') : r.base ? c.dim('base, kept') : c.yellow('unused')}`);
  });
cache
  .command('prune')
  .description('remove caches no workspace uses')
  .option('-y, --yes')
  .action(async (o) => {
    const p = await project();
    const unused = (await caches(p)).filter((r) => !r.usedBy.length && !r.base);
    if (!unused.length) return console.log('No unused caches.');
    for (const r of unused) console.log(`${r.id} ${(r.size / 1e9).toFixed(2)} GB`);
    if (!o.yes) {
      if (!process.stdin.isTTY) fail('Pass --yes to remove caches without a terminal');
      if (!['y', 'yes'].includes(await ask('Remove? [y/N] '))) process.exit(1);
    }
    for (const r of unused) await removeCache(p, r.id).catch(fail);
    console.log(`${ok} Removed ${unused.length} unused cache${unused.length > 1 ? 's' : ''}`);
  });

program
  .command('trust')
  .description('review and trust the hooks, compose files and templates Treeyard will run')
  .argument('[key]', 'review the files of a workspace’s branch instead of the main checkout')
  .option('-y, --yes')
  .action(async (key: string | undefined, o) => {
    const p = await project();
    const k = key ? normalizeKey(key) : undefined;
    const r = await p.trustReview(k ? await p.record(k) : undefined).catch(fail);
    if (r.trusted) return console.log(`${ok} Already trusted.`);
    await ensureTrusted(p, k, o.yes).catch(fail);
  });

program
  .command('code')
  .description('open the workspace in VS Code')
  .argument('<key>')
  .option('--folder [repo]', 'open one repo folder instead of the multi-root workspace')
  .option('-r, --reuse-window')
  .action(async (key: string, o) => {
    const p = await project();
    key = normalizeKey(key);
    const mode = o.folder ? 'folder' : 'workspace';
    if (mode === 'workspace') await p.codeWorkspaceFile(key).catch(fail);
    const argv = await p.codeCommand(key, mode, !!o.reuseWindow, typeof o.folder === 'string' ? o.folder : undefined).catch(fail);
    if (!(await which('code'))) {
      console.log(`code isn’t on your PATH. Run this after installing the CLI:\n  ${argv.join(' ')}`);
      process.exit(1);
    }
    spawnProc(argv, { inherit: true }).unref();
  });

program
  .command('diff')
  .description('one diff of every repo against its base, uncommitted changes included')
  .argument('<key>')
  .option('--stat', 'only the file summary')
  .action(async (key: string, o) => {
    const p = await project();
    const list = await p.diff(normalizeKey(key), { stat: o.stat }).catch(fail);
    for (const d of list) {
      console.log(c.bold(`\n── ${d.repo} against ${d.base}`));
      if (!d.patch) console.log(c.dim('no changes'));
      for (const l of d.patch.split('\n').filter((x, i, a) => x || i < a.length - 1))
        console.log(l.startsWith('+') && !l.startsWith('+++') ? c.green(l) : l.startsWith('-') && !l.startsWith('---') ? c.red(l) : l.startsWith('@@') ? c.cyan(l) : l);
    }
  });

program
  .command('pr')
  .description('pull request status of each branch, read-only through the GitHub CLI')
  .argument('<key>')
  .option('--json')
  .action(async (key: string, o) => {
    const p = await project();
    const list = await p.pullRequests(normalizeKey(key)).catch(fail);
    if (o.json) return console.log(JSON.stringify(list, null, 2));
    if (!(await which('gh'))) console.log(c.yellow('! gh isn’t on your PATH; install the GitHub CLI to see pull requests.'));
    for (const x of list) console.log(`${x.repo.padEnd(12)} ${x.branch.padEnd(40)} ${x.pr ? `#${x.pr.number} ${x.pr.state} · ${x.pr.checks}${x.pr.review ? ` · ${x.pr.review}` : ''}  ${c.dim(x.pr.url)}` : c.dim('no PR')}`);
  });

program
  .command('debug')
  .description('write debugger attach configs into the workspace’s VS Code file')
  .argument('<key>')
  .action(async (key: string) => {
    const p = await project();
    key = normalizeKey(key);
    const configs = await p.launchConfigs(key).catch(fail);
    if (!configs.length) fail('No debug entries in treeyard.config.ts (see `debug`)');
    const file = await p.codeWorkspaceFile(key);
    console.log(`${ok} Wrote ${configs.length} attach config${configs.length > 1 ? 's' : ''} into ${file}`);
    for (const x of configs) console.log(c.dim(`  ${x.name}: ${x.type} on 127.0.0.1:${(x.port as number) ?? (x.connect as { port: number })?.port}`));
  });

program
  .command('terminal')
  .description('open a terminal in the workspace root')
  .argument('<key>')
  .action(async (key: string) => {
    const p = await project();
    const t = await p.terminalCommand(normalizeKey(key)).catch(fail);
    if (!t) fail('No terminal found; set `terminal: { run: [...] }` in treeyard.config.ts');
    spawnProc(t.argv, { cwd: t.cwd, inherit: true }).unref();
  });

program
  .command('agent')
  .description('start the configured agent in the workspace root, so its instructions and hooks load')
  .argument('<key>')
  .action(async (key: string) => {
    const p = await project();
    const a = await p.agentCommand(normalizeKey(key)).catch(fail);
    const child = spawnProc(a.argv, { cwd: a.cwd, inherit: true });
    child.on('error', fail);
    child.on('exit', (code, sig) => process.exit(code ?? 128 + (sig ? (osConstants.signals[sig] ?? 0) : 0)));
  });

program
  .command('doctor')
  .description('check Docker, Git, memory, ports, VS Code, config and trust')
  .option('--json')
  .action(async (o) => {
    const p = await project().catch(() => null);
    const checks = await doctor(p);
    if (o.json) return console.log(JSON.stringify(checks, null, 2));
    for (const ch of checks) console.log(`${ch.ok && !ch.warn ? ok : ch.ok ? c.yellow('!') : no} ${ch.name.padEnd(14)} ${c.dim(ch.detail)}${ch.fix && (!ch.ok || ch.warn) ? `\n  ${' '.repeat(14)} ${ch.fix}` : ''}`);
    process.exit(checks.every((x) => x.ok) ? 0 : 1);
  });

program
  .command('update')
  .description('check for a newer Treeyard and show the command that updates this project')
  .option('--check', 'only check (the default in a project install)')
  .option('--off', 'turn update checks off')
  .option('--on', 'turn update checks on')
  .option('--channel <channel>', 'stable or beta')
  .action(async (o) => {
    if (o.off || o.on || o.channel) {
      if (o.off && o.on) fail('Pass either --on or --off');
      if (o.channel && o.channel !== 'stable' && o.channel !== 'beta') fail(`--channel must be stable or beta, got "${o.channel}"`);
      const s = await writeSettings({ ...(o.off ? { updateCheck: false } : {}), ...(o.on ? { updateCheck: true } : {}), ...(o.channel ? { channel: o.channel as 'stable' | 'beta' } : {}) });
      console.log(`Update checks ${s.updateCheck ? 'on' : 'off'}, ${s.channel} channel (~/.treeyard/config.json)`);
      return;
    }
    const p = await project().catch(() => null);
    const u = await checkUpdate(p, true);
    if (u.error) return console.log(`${c.yellow('!')} ${u.error}. Running ${u.current}.`);
    if (!u.newer) return console.log(`${ok} You’re on the latest ${u.channel} version (${u.current}).`);
    console.log(`Treeyard ${c.bold(u.latest!)} is available (running ${u.current}).`);
    if (u.command) console.log(`Update this project:\n  ${c.cyan(u.command)}\nThen commit package.json and the lock file.`);
  });

program
  .command('migrate')
  .description('rewrite treeyard.config.ts for this version of Treeyard (shows the diff first)')
  .option('--check', 'only show what would change; exit 1 when something would')
  .option('--json', 'print the plan as JSON')
  .action(async (o) => {
    const { findProjectRoot, findConfigFile } = await import('./core/config.js');
    const { planMigrations } = await import('./core/migrations.js');
    const { readFile, writeFile } = await import('node:fs/promises');
    const root = await findProjectRoot(process.cwd());
    const file = root ? await findConfigFile(root) : null;
    if (!file) fail('No treeyard.config.ts here or above');
    const text = await readFile(file, 'utf8');
    const plan = planMigrations(text);
    const name = /name:\s*['"]([^'"]+)['"]/.exec(text)?.[1] ?? root!.split('/').pop();
    if (o.json) {
      console.log(JSON.stringify({ name, file, applied: plan.applied, diff: plan.diff }));
      process.exit(o.check && plan.applied.length ? 1 : 0);
    }
    if (!plan.applied.length) return console.log(`${ok} ${file} is up to date.`);
    for (const a of plan.applied) console.log(`${c.bold('•')} ${a.describe}`);
    for (const l of plan.diff) console.log(l.t === '+' ? c.green(`+ ${l.s}`) : l.t === '-' ? c.red(`- ${l.s}`) : c.dim(`  ${l.s}`));
    if (o.check) process.exit(1);
    await writeFile(file, plan.text);
    console.log(`${ok} Rewrote ${file}; review it and commit.`);
  });

program
  .command('housekeep')
  .description('stop idle stacks and list workspaces whose branches were merged or deleted')
  .action(async () => {
    const p = await project();
    const r = await housekeep(p).catch(fail);
    if (r.stopped.length) console.log(`Stopped idle stacks: ${r.stopped.join(', ')}`);
    if (r.merged.length) console.log(`Merged or deleted on origin, ready to remove: ${r.merged.join(', ')}  (ty rm <KEY>)`);
    if (r.evicted.length) console.log(`Evicted old caches: ${r.evicted.join(', ')}`);
    if (!r.stopped.length && !r.merged.length && !r.evicted.length) console.log('Nothing to do.');
  });

program
  .command('ui')
  .description('open the local web UI (the machine service’s, when it runs and fits this project)')
  .option('-p, --port <port>', 'port on 127.0.0.1 (default: a free one; 7700 with --machine)')
  .option('--no-open', 'don’t open a browser')
  .option('--machine', 'serve every registered project, as the machine service does')
  .option('--local', 'always run this project’s own UI, even when the machine service runs')
  .option('--network', 'also accept other computers on the local network, with their own link (plain HTTP: trusted networks only)')
  .option('--health-check', 'load every registered project and exit (used before switching versions)')
  .option('--quiet', 'don’t print the session link (the machine service keeps it out of its log)')
  .action(async (o) => {
    const { serve } = await import('./ui/server.js');
    const S = await import('./core/service.js');
    const P = await import('./core/projects.js');
    const open = async (link: string) => {
      const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
      if (o.open && (await which(opener))) spawnProc([opener, link]).on('error', () => {}).unref();
    };
    if (o.healthCheck) {
      const ui = await serve(null, { port: 0, open: false, quiet: true, machine: true, network: false });
      const res = await fetch(`http://127.0.0.1:${ui.port}/api/state`, { headers: { 'x-ty-token': ui.token } });
      await ui.close();
      if (!res.ok && res.status !== 404) fail(`state returned ${res.status}`);
      console.log(`${(await P.listProjects()).length} projects load; version ${await treeyardVersion()}`);
      process.exit(0);
    }
    if (o.machine) {
      const st = await S.serviceState();
      await serve(null, { port: o.port ? Number(o.port) : st.port, open: o.open, machine: true, token: st.token, quiet: !!o.quiet, network: o.network || undefined });
      return;
    }
    const p = await project();
    if (!o.local && !o.network) {
      const svc = await S.serviceStatus().catch(() => null);
      if (svc?.running && svc.url) {
        const pin = await P.pinnedVersion(p.root);
        if (S.compatible(pin.installed ?? pin.range, svc.version ?? '')) {
          const e = await P.addProject(p.root, p.name);
          const link = `${svc.url}&project=${e.id}`;
          console.log(`The machine service (${svc.version}) serves ${p.name}: ${link}`);
          await open(link);
          return;
        }
        console.log(c.yellow(`! The machine service runs ${svc.version}, outside this project’s ${pin.installed ?? pin.range}; using this project’s own copy. Upgrade the project or the service to share one UI.`));
      }
    }
    await serve(p, { port: o.port ? Number(o.port) : 0, open: o.open, network: o.network || undefined });
  });

const projectCmd = program.command('project').description('projects the machine service shows');
projectCmd
  .command('add')
  .argument('[path]', 'folder with a treeyard.config.ts', '.')
  .action(async (path: string) => {
    const P = await import('./core/projects.js');
    const p = await Project.open(path);
    const e = await P.addProject(p.root, p.name).catch(fail);
    console.log(`${ok} Registered ${e.name} (${e.root})`);
  });
projectCmd
  .command('rm')
  .argument('<id-or-path>')
  .action(async (x: string) => {
    const P = await import('./core/projects.js');
    await P.removeProject(x).catch(fail);
    console.log(`${ok} Unregistered; its workspaces are untouched`);
  });
projectCmd
  .command('ls')
  .option('--json')
  .action(async (o) => {
    const P = await import('./core/projects.js');
    const list = await P.listProjects();
    if (o.json) return console.log(JSON.stringify(list, null, 2));
    if (!list.length) return console.log('No projects registered. ty project add <path>');
    for (const e of list) {
      const pin = await P.pinnedVersion(e.root);
      console.log(`${e.id}  ${e.name.padEnd(20)} ${c.dim(e.root)}  ${pin.installed ?? pin.range ?? ''}`);
    }
  });

const service = program.command('service').description('the machine service: one UI for every project, running in the background');
service
  .command('install')
  .description('install this version under ~/.treeyard/versions and run it as a systemd user service or launchd agent')
  .option('--from <tgz-or-dir>', 'install from a package file or folder instead of this copy')
  .option('--version <version>', 'install this version from the npm registry (signatures and provenance verified)')
  .action(async (o) => {
    const S = await import('./core/service.js');
    const r = await S.installService({ source: o.from, version: o.version }, (l) => console.log(c.dim(l))).catch(fail);
    console.log(`${ok} Treeyard ${r.version} runs as a machine service: ${r.url}`);
  });
service
  .command('uninstall')
  .action(async () => {
    const S = await import('./core/service.js');
    await S.uninstallService((l) => console.log(c.dim(l))).catch(fail);
    console.log(`${ok} Machine service removed`);
  });
service
  .command('status')
  .option('--json')
  .action(async (o) => {
    const S = await import('./core/service.js');
    const st = await S.serviceStatus();
    const info = await S.machineInfo();
    if (o.json) return console.log(JSON.stringify({ ...st, ...info }, null, 2));
    console.log(st.installed ? `${st.running ? ok : no} ${st.running ? 'Running' : 'Not running'} · ${st.version ?? '?'} · ${st.detail}${st.url ? `\n  ${st.url}` : ''}` : 'Not installed. ty service install');
    if (info.previous) console.log(c.dim(`  previous version ${info.previous} kept for rollback`));
    if (info.autoUpdate) console.log(c.dim('  installs patch releases automatically'));
  });
service
  .command('update')
  .description('verify, install next to the current version, health check, switch over and restart')
  .argument('[version]', 'version to install (default: the newest on your channel)')
  .option('--from <tgz-or-dir>', 'install from a package file or folder')
  .option('-y, --yes', 'confirm a breaking change')
  .action(async (version: string | undefined, o) => {
    const S = await import('./core/service.js');
    const P = await import('./core/projects.js');
    let target = version;
    if (!target && !o.from) {
      const u = await checkUpdate(null, true, 'machine');
      if (u.error) fail(u.error);
      if (!u.newer || !u.latest) return console.log(`${ok} The machine service is on the latest ${u.channel} version.`);
      target = u.latest;
      if (u.breaking) console.log(c.yellow(`! ${target} has breaking changes; read ${u.notes} first.`));
    }
    const roots = (await P.listProjects()).map((x) => x.root);
    const log = (l: string) => console.log(c.dim(l));
    const { updateSource } = await import('./core/machine.js');
    const source = o.from ?? (await updateSource()) ?? undefined;
    const prep = await S.prepareUpdate(target ?? '', { source }, log, roots).catch(fail);
    if (prep.breaking) console.log(c.yellow(`! ${prep.version} has breaking changes for configs written for ${prep.current}.`));
    for (const ch of prep.changes) {
      console.log(`\n${c.bold(`${ch.name}: treeyard.config.ts`)} ${c.dim(ch.root)}`);
      for (const a of ch.applied) console.log(`  • ${a.describe}`);
      for (const l of ch.diff) console.log(l.t === '+' ? c.green(`  + ${l.s}`) : l.t === '-' ? c.red(`  - ${l.s}`) : c.dim(`    ${l.s}`));
    }
    let ack = !!o.yes;
    if ((prep.breaking || prep.changes.length) && !ack) {
      if (!process.stdin.isTTY) fail('Confirm the breaking change and config diff with --yes');
      ack = ['y', 'yes'].includes(await ask(`\nSwitch the machine service to ${prep.version}? [y/N] `));
      if (!ack) fail(`Not switched; ${prep.version} stays installed next to ${prep.current} until the next update`);
    }
    const r = await S.machineUpdate(prep.version, { ack }, log, roots).catch(fail);
    console.log(`${ok} Updated the machine service to ${r.version}`);
    if (r.changes.length) console.log(`Run ${c.cyan('ty migrate')} in ${r.changes.map((x) => x.name).join(', ')} and commit the result.`);
  });
service
  .command('rollback')
  .action(async () => {
    const S = await import('./core/service.js');
    const r = await S.machineRollback((l) => console.log(c.dim(l))).catch(fail);
    console.log(`${ok} Rolled back to ${r.version}`);
  });
service
  .command('auto')
  .argument('<on|off>')
  .description('install patch releases (at least 3 days old) automatically')
  .action(async (v: string) => {
    if (v !== 'on' && v !== 'off') fail(`Expected on or off, got "${v}"`);
    const s = await writeSettings({ autoUpdate: v === 'on' });
    console.log(`Automatic patch updates ${s.autoUpdate ? 'on' : 'off'}`);
  });

program
  .command('mcp')
  .description('serve Treeyard to AI agents over MCP (stdio); agents start this, see ty agents')
  .action(async () => {
    // stdout carries the protocol; anything else printed goes to stderr.
    console.log = console.info = console.warn = console.error;
    const { serveMcp } = await import('./mcp.js');
    await serveMcp();
  });

const agents = program.command('agents').description('set Treeyard up as an MCP server in AI agents (Claude Code, Codex, Cursor…)');
agents
  .command('ls', { isDefault: true })
  .description('supported agents: installed, set up, and the command they start')
  .option('--json', 'print JSON')
  .action(async (o) => {
    const A = await import('./core/agents.js');
    const current = A.detectCommand();
    const rows = (await A.statuses()).map((s) => ({ s, ...A.rowState(s, current) }));
    if (o.json) {
      const out = rows.map(({ s, state, detail }) => ({ id: s.client.id, name: s.client.name, installed: s.installed, state, detail, config: s.config, command: s.registration.kind === 'registered' ? s.registration.command : null }));
      return console.log(JSON.stringify({ command: current, agents: out }, null, 2));
    }
    const mark = { ready: ok, 'not-set-up': c.dim('·'), 'other-copy': c.yellow('!'), moved: c.yellow('!'), unreadable: no } as const;
    const shown = rows.filter((r) => r.s.installed || r.state === 'unreadable');
    const idW = Math.max(16, ...shown.map((r) => r.s.client.id.length));
    for (const { s, state, detail } of shown) {
      console.log(`${mark[state]} ${s.client.id.padEnd(idW)} ${c.dim(detail)}`);
    }
    const missing = rows.filter((r) => !r.s.installed && r.state !== 'unreadable').map((r) => r.s.client.id);
    if (missing.length) console.log(c.dim(`Not found: ${missing.join(', ')}`));
    console.log(c.dim(current ? `Agents start: ${A.displayCommand(current)}` : 'Build Treeyard first (npm run build): no dist/cli.js to start'));
    if (rows.some((r) => r.s.installed && A.pending(r.state))) console.log(`Set up with: ${c.cyan('ty agents add --all')}`);
  });
const pickAgents = async (ids: string[], all: boolean, keep: (s: import('./core/agents.js').Status) => boolean) => {
  const A = await import('./core/agents.js');
  if (all) return (await A.statuses()).filter(keep).map((s) => s.client);
  if (!ids.length) fail('Name the agents (see ty agents ls) or pass --all');
  return ids.map((id) => A.client(id) ?? fail(`Unknown agent "${id}"; run ty agents ls for the ids`));
};
agents
  .command('add')
  .alias('register')
  .description('register Treeyard in these agents (their other settings and comments stay)')
  .argument('[ids...]', 'agent ids from ty agents ls, e.g. claude-code codex')
  .option('--all', 'every installed agent')
  .action(async (ids: string[], o) => {
    const A = await import('./core/agents.js');
    const command = A.detectCommand() ?? fail('Build Treeyard first (npm run build): no dist/cli.js to start');
    const env = A.currentEnv();
    let failed = 0;
    const done: string[] = [];
    for (const cl of await pickAgents(ids, o.all, (s) => s.installed)) {
      try {
        const change = await A.register(cl, env, command);
        done.push(cl.id);
        console.log(`${ok} ${cl.name}: ${change === 'unchanged' ? 'already set up' : change === 'added' ? 'set up' : 'updated'} ${c.dim(A.tilde(cl.config(env)))}`);
      } catch (e) {
        failed++;
        console.log(`${no} ${cl.name}: ${(e as Error).message}`);
      }
    }
    await A.remember({ registered: done });
    if (done.length) console.log(c.dim('Restart the agents to load Treeyard.'));
    if (failed) process.exit(1);
  });
agents
  .command('rm')
  .alias('unregister')
  .description('remove Treeyard from these agents; their other settings stay')
  .argument('[ids...]', 'agent ids from ty agents ls')
  .option('--all', 'every agent Treeyard is set up in')
  .action(async (ids: string[], o) => {
    const A = await import('./core/agents.js');
    const env = A.currentEnv();
    let failed = 0;
    const removed: string[] = [];
    for (const cl of await pickAgents(ids, o.all, (s) => s.registration.kind === 'registered')) {
      try {
        const change = await A.unregister(cl, env);
        removed.push(cl.id);
        console.log(`${ok} ${cl.name}: ${change === 'removed' ? 'removed' : 'wasn’t set up'}`);
      } catch (e) {
        failed++;
        console.log(`${no} ${cl.name}: ${(e as Error).message}`);
      }
    }
    await A.remember({ removed });
    if (failed) process.exit(1);
  });

program.addOption(new Option('--cwd <dir>').hideHelp());
program.hook('preAction', (cmd) => {
  const d = cmd.opts().cwd;
  if (d) process.chdir(d);
});

await program.parseAsync().catch(fail);
