import { run, runOk, CommandError, type RunOptions } from './exec.js';

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

export function git(cwd: string, args: string[], opts: RunOptions = {}) {
  return run(['git', '-C', cwd, ...args], { ...opts, env: { ...GIT_ENV, ...opts.env } });
}

export async function gitOk(cwd: string, args: string[], opts: RunOptions = {}): Promise<string> {
  return runOk(['git', '-C', cwd, ...args], { ...opts, env: { ...GIT_ENV, ...opts.env } });
}

export async function gitVersion(): Promise<string> {
  const out = await runOk(['git', '--version']);
  return /(\d+\.\d+(?:\.\d+)?)/.exec(out)?.[1] ?? out.trim();
}

export function versionAtLeast(v: string, min: string): boolean {
  const a = v.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

export async function refExists(cwd: string, ref: string): Promise<boolean> {
  return (await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).code === 0;
}

export async function hasRemote(cwd: string, remote = 'origin'): Promise<boolean> {
  return (await git(cwd, ['remote'])).stdout.split('\n').includes(remote);
}

/** Branch-name rules from git-check-ref-format, checked before git sees the name. */
export function branchError(b: string): string {
  if (!b) return 'Enter a branch name';
  if (/\s/.test(b)) return 'Branch names can’t contain spaces';
  if (/\.\.|^[/.-]|[/.]$|\.lock$|\/\.|[~^:?*[\\]|@\{|[\x00-\x1f\x7f]|\/\//.test(b) || b === '@') return `“${b}” isn’t a valid git branch name`;
  return '';
}

export function normalizeBranch(b: string): string {
  return b.trim().replace(/^refs\/heads\//, '').replace(/^origin\//, '');
}

export interface WorktreeInfo {
  path: string;
  head?: string;
  branch?: string;
  detached: boolean;
  prunable: boolean;
}

export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  const out = await gitOk(cwd, ['worktree', 'list', '--porcelain']);
  const res: WorktreeInfo[] = [];
  let cur: WorktreeInfo | null = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), detached: false, prunable: false };
      res.push(cur);
    } else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (cur && line === 'detached') cur.detached = true;
    else if (cur && line.startsWith('prunable')) cur.prunable = true;
  }
  return res;
}

export async function checkedOutAt(cwd: string, branch: string): Promise<string | null> {
  const wts = await listWorktrees(cwd);
  return wts.find((w) => w.branch === branch && !w.prunable)?.path ?? null;
}

export async function currentBranch(cwd: string): Promise<string | null> {
  const r = await git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** Ref to branch from: the remote-tracking branch when there is one, so a stale local base is not used. */
export async function resolveBase(cwd: string, base: string): Promise<string> {
  if (await refExists(cwd, `refs/remotes/origin/${base}`)) return `origin/${base}`;
  if (await refExists(cwd, base)) return base;
  throw new Error(`Base “${base}” doesn't exist in ${cwd}`);
}

export type BranchMode = 'existing' | 'tracking' | 'new' | 'detached';

export interface BranchPlan {
  mode: BranchMode;
  branch: string | null;
  /** Commit-ish the worktree starts at. */
  start: string;
  describe: string;
}

export async function planBranch(cwd: string, branch: string, base: string, detached: boolean): Promise<BranchPlan> {
  if (detached) {
    const ref = branch || base;
    const start = (await refExists(cwd, `refs/remotes/origin/${ref}`)) ? `origin/${ref}` : ref;
    if (!(await refExists(cwd, start))) throw new Error(`“${ref}” doesn't exist`);
    return { mode: 'detached', branch: null, start, describe: `Detached at ${start}` };
  }
  if (await refExists(cwd, `refs/heads/${branch}`)) return { mode: 'existing', branch, start: branch, describe: `Existing branch ${branch}` };
  if (await refExists(cwd, `refs/remotes/origin/${branch}`))
    return { mode: 'tracking', branch, start: `origin/${branch}`, describe: `Existing branch origin/${branch}, tracked` };
  const start = await resolveBase(cwd, base);
  return { mode: 'new', branch, start, describe: `New branch from ${start}` };
}

export async function addWorktree(mainCwd: string, path: string, plan: BranchPlan, opts: RunOptions = {}): Promise<void> {
  const args = ['worktree', 'add'];
  if (plan.mode === 'detached') args.push('--detach', path, plan.start);
  else if (plan.mode === 'existing') args.push(path, plan.branch!);
  else if (plan.mode === 'tracking') args.push('--track', '-b', plan.branch!, path, plan.start);
  else args.push('--no-track', '-b', plan.branch!, path, plan.start);
  await gitOk(mainCwd, args, opts);
}

export interface Change {
  code: string;
  file: string;
}

/** Uncommitted changes, ignoring submodule pointers; `exclude` lists paths Treeyard itself wrote. */
export async function changes(cwd: string, exclude: string[] = []): Promise<Change[]> {
  const spec = exclude.length ? ['--', '.', ...exclude.map((e) => `:(exclude)${e}`)] : [];
  const out = await gitOk(cwd, ['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=all', ...spec]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => ({ code: l.slice(0, 2).trim() || 'M', file: l.slice(3) }));
}

export async function aheadBehind(cwd: string, base: string): Promise<{ ahead: number; behind: number } | null> {
  const r = await git(cwd, ['rev-list', '--left-right', '--count', `${base}...HEAD`]);
  if (r.code !== 0) return null;
  const [behind, ahead] = r.stdout.trim().split(/\s+/).map(Number);
  return { ahead: ahead ?? 0, behind: behind ?? 0 };
}

/**
 * Commits on HEAD that no remote has. A detached HEAD also counts commits no local branch has,
 * because removing its worktree leaves nothing pointing at them.
 */
export async function unpushed(cwd: string, detached = false): Promise<number> {
  const remote = await hasRemote(cwd);
  if (!remote && !detached) return 0;
  const r = await git(cwd, ['rev-list', '--count', 'HEAD', '--not', ...(remote ? ['--remotes'] : []), ...(detached ? ['--branches'] : [])]);
  return r.code === 0 ? Number(r.stdout.trim()) : 0;
}

/** Drops git's record of one worktree whose folder is gone, leaving every other worktree alone. */
export async function forgetMissingWorktree(mainCwd: string, path: string): Promise<void> {
  if ((await listWorktrees(mainCwd)).some((w) => w.path === path)) await gitOk(mainCwd, ['worktree', 'remove', '--force', path]);
}

/**
 * Work that only exists inside submodules someone initialised in a root worktree: uncommitted changes,
 * commits on no remote and no other branch, and stashes. Their git data lives in the worktree's admin folder.
 */
export async function initialisedSubmoduleWork(rootPath: string, skip: string[] = []): Promise<string[]> {
  const script = 'echo "@@ $displaypath"; git status --porcelain --untracked-files=all; git rev-list HEAD --branches --not --remotes; git stash list';
  const r = await git(rootPath, ['submodule', 'foreach', '--quiet', '--recursive', script]);
  if (r.code !== 0) return r.stderr.trim() ? [`can’t inspect submodules: ${r.stderr.trim().split('\n').pop()}`] : [];
  const out: string[] = [];
  for (const block of r.stdout.split(/^@@ /m).filter(Boolean)) {
    const [path, ...lines] = block.split('\n').filter((l) => l.trim());
    if (skip.includes(path)) continue;
    if (lines.length) out.push(`${path}: ${lines.length} uncommitted change${lines.length > 1 ? 's' : ''}, unpushed commit${lines.length > 1 ? 's' : ''} or stash${lines.length > 1 ? 'es' : ''}`);
  }
  return out;
}

export async function fetch(cwd: string, opts: RunOptions = {}): Promise<boolean> {
  if (!(await hasRemote(cwd))) return false;
  const r = await git(cwd, ['fetch', '--quiet', '--prune', 'origin'], { timeoutMs: 120_000, ...opts });
  if (r.code !== 0) throw new CommandError(['git', 'fetch', 'origin'], r);
  return true;
}

/** "gone" when the branch's upstream was deleted on the remote; "merged" when it moved past where it started and is now in the base. */
export async function mergedOrGone(cwd: string, branch: string, base: string, startCommit?: string): Promise<'gone' | 'merged' | null> {
  const track = await git(cwd, ['for-each-ref', '--format=%(upstream)|%(upstream:track)', `refs/heads/${branch}`]);
  const [up, st] = track.stdout.trim().split('|');
  if (up && st?.includes('gone')) return 'gone';
  if (!startCommit || !(await refExists(cwd, `refs/remotes/origin/${base}`))) return null;
  const tip = (await git(cwd, ['rev-parse', `refs/heads/${branch}`])).stdout.trim();
  if (!tip || tip === startCommit) return null;
  return (await git(cwd, ['merge-base', '--is-ancestor', tip, `origin/${base}`])).code === 0 ? 'merged' : null;
}

export async function submodulePaths(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['config', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']);
  if (r.code !== 0) return [];
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split(' ').slice(1).join(' '));
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  return (await git(cwd, ['rev-parse', '--git-dir'])).code === 0;
}

export async function isIgnored(cwd: string, path: string): Promise<boolean> {
  return (await git(cwd, ['check-ignore', '-q', path])).code === 0;
}
