import { join } from 'node:path';
import { keyPattern } from './config.js';
import { run, which } from './exec.js';
import * as G from './git.js';
import { normalizeKey, type Project } from './project.js';

const ROOT = 'root';
const PR_FIELDS = 'number,title,url,headRefName,baseRefName,state,isDraft,isCrossRepository,author,statusCheckRollup,reviewDecision,updatedAt';
const LIST_FIELDS = `${PR_FIELDS},labels,assignees,reviewRequests,latestReviews`;

export interface Pull {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  /** Head branch as the pull request names it. */
  branch: string;
  base: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  /** The head lives in a fork, so `origin` has no branch of that name. */
  fork: boolean;
  checks: string;
  review: string;
  updatedAt: string;
  labels: string[];
  assignees: string[];
  /** Users asked to review; teams aren't included. */
  requested: string[];
  /** Users who left a review, the author excluded. */
  reviewers: string[];
}

export interface PullFilter {
  repo?: string;
  label?: string;
  /** `mine`: you left a review; `not-mine`: you haven't; `pending`: neither approved nor changes requested. */
  review?: 'mine' | 'not-mine' | 'approved' | 'changes-requested' | 'pending';
  /** `involved`: any of assigned, requested or author. */
  me?: 'assigned' | 'requested' | 'author' | 'involved';
  draft?: boolean;
}

export const REVIEW_FILTERS = ['mine', 'not-mine', 'approved', 'changes-requested', 'pending'] as const;
export const ME_FILTERS = ['assigned', 'requested', 'author', 'involved'] as const;

export interface ReviewRepo {
  name: string;
  path: string;
  /** Has its own checkout in the main project. */
  available: boolean;
  /** The branch exists here, so this repo is part of the change. */
  hasBranch: boolean;
  /** Branch a worktree would check out, or the ref of a fork's pull request (`refs/remotes/pr/12`) to check out detached. */
  branch: string;
  detached: boolean;
  base: string;
  pr: Pull | null;
}

export interface ReviewTarget {
  query: string;
  branch: string;
  /** Suggested workspace key and title. */
  key: string;
  title: string;
  repos: ReviewRepo[];
  /** A workspace that already has this branch checked out. */
  workspace: string | null;
  warnings: string[];
}

export interface PullGroup {
  /** What to hand to `reviewTarget` to open this change. */
  query: string;
  branch: string;
  title: string;
  author: string;
  updatedAt: string;
  pulls: Pull[];
  workspace: string | null;
}

interface Repo {
  name: string;
  path: string;
  cwd: string;
  base: string;
  available: boolean;
}

interface GhPull {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  baseRefName: string;
  state: string;
  isDraft?: boolean;
  isCrossRepository?: boolean;
  author?: { login?: string };
  statusCheckRollup?: Array<{ conclusion?: string; state?: string; status?: string }>;
  reviewDecision?: string;
  updatedAt?: string;
  labels?: Array<{ name?: string }>;
  assignees?: Array<{ login?: string }>;
  reviewRequests?: Array<{ login?: string }>;
  latestReviews?: Array<{ author?: { login?: string } }>;
}

async function repos(p: Project): Promise<Repo[]> {
  const c = p.config;
  const out: Repo[] = [{ name: ROOT, path: '', cwd: p.root, base: c.base ?? 'main', available: true }];
  for (const [name, r] of Object.entries(c.repos ?? {})) out.push({ name, path: r.path, cwd: join(p.root, r.path), base: r.base ?? c.base ?? 'main', available: await p.repoAvailable(name).catch(() => false) });
  return out;
}

export function summarizeChecks(rollup: GhPull['statusCheckRollup']): string {
  const r = rollup ?? [];
  const failing = r.filter((x) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED'].includes(String(x.conclusion ?? x.state))).length;
  const pending = r.filter((x) => (x.status && x.status !== 'COMPLETED') || x.state === 'PENDING').length;
  return !r.length ? 'no checks' : failing ? `${failing} failing` : pending ? 'checks running' : 'checks passing';
}

function toPull(repo: string, j: GhPull): Pull {
  return {
    repo,
    number: j.number,
    title: j.title,
    url: j.url,
    author: j.author?.login ?? '',
    branch: j.headRefName,
    base: j.baseRefName,
    state: j.state.toLowerCase() as Pull['state'],
    draft: !!j.isDraft,
    fork: !!j.isCrossRepository,
    checks: summarizeChecks(j.statusCheckRollup),
    review: (j.reviewDecision ?? '').toLowerCase().replace(/_/g, ' '),
    updatedAt: j.updatedAt ?? '',
    labels: (j.labels ?? []).map((x) => x.name ?? '').filter(Boolean),
    assignees: (j.assignees ?? []).map((x) => x.login ?? '').filter(Boolean),
    requested: (j.reviewRequests ?? []).map((x) => x.login ?? '').filter(Boolean),
    reviewers: [...new Set((j.latestReviews ?? []).map((x) => x.author?.login ?? '').filter((x) => x && x !== j.author?.login))],
  };
}

const same = (a: string, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

/** Whether a pull request passes every criterion of the filter; `me` is your GitHub login. */
export function matchPull(x: Pull, f: PullFilter, me: string): boolean {
  if (f.repo && x.repo !== f.repo) return false;
  if (f.label && !x.labels.some((l) => same(l, f.label!))) return false;
  if (f.draft !== undefined && x.draft !== f.draft) return false;
  const mine = (list: string[]) => list.some((l) => same(l, me));
  if (f.review === 'mine' && !mine(x.reviewers)) return false;
  if (f.review === 'not-mine' && (mine(x.reviewers) || same(x.author, me))) return false;
  if (f.review === 'approved' && x.review !== 'approved') return false;
  if (f.review === 'changes-requested' && x.review !== 'changes requested') return false;
  if (f.review === 'pending' && ['approved', 'changes requested'].includes(x.review)) return false;
  if (f.me === 'assigned' && !mine(x.assignees)) return false;
  if (f.me === 'requested' && !mine(x.requested)) return false;
  if (f.me === 'author' && !same(x.author, me)) return false;
  if (f.me === 'involved' && !(mine(x.assignees) || mine(x.requested) || same(x.author, me))) return false;
  return true;
}

/** Groups with at least one pull request that passes the filter. */
export const filterPulls = (groups: PullGroup[], f: PullFilter, me: string) => groups.filter((g) => g.pulls.some((x) => matchPull(x, f, me)));

let login: Promise<string> | null = null;
/** Your GitHub login as gh knows it; empty when gh isn't signed in. */
function ghLogin(cwd: string): Promise<string> {
  login ??= run(['gh', 'api', 'user', '--jq', '.login'], { cwd, timeoutMs: 30_000, env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } })
    .then((r) => (r.code === 0 ? r.stdout.trim() : ''))
    .catch(() => '');
  return login.then((l) => {
    if (!l) login = null;
    return l;
  });
}

/** `host/owner/repo` of a git remote URL, lower-cased; null when it isn't a hosted repo URL. */
export function remoteSlug(url: string): string | null {
  const u = url.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:](.+)$/i.exec(u);
  if (!m || !m[2].includes('/')) return null;
  return `${m[1]}/${m[2]}`.toLowerCase();
}

export type Query = { kind: 'pr'; slug: string; number: number; url: string } | { kind: 'number'; repo: string; number: number } | { kind: 'branch'; branch: string };

/** Reads a pasted pull request link, `#12`, `api#12`, a branch link or a branch name. */
export function parseQuery(raw: string): Query {
  const q = raw.trim();
  if (!q) throw new Error('Paste a pull request link or a branch name');
  const pr = /^https?:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(q);
  if (pr) return { kind: 'pr', slug: `${pr[1]}/${pr[2]}/${pr[3]}`.toLowerCase(), number: Number(pr[4]), url: `https://${pr[1]}/${pr[2]}/${pr[3]}/pull/${pr[4]}` };
  const tree = /^https?:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/tree\/([^?#\s]+)/i.exec(q);
  if (tree) return { kind: 'branch', branch: validBranch(decodeURIComponent(tree[1])) };
  const num = /^([\w.-]*)#(\d+)$/.exec(q);
  if (num) return { kind: 'number', repo: num[1] || ROOT, number: Number(num[2]) };
  if (/^https?:\/\//i.test(q)) throw new Error('That link isn’t a pull request or a branch; paste one like https://github.com/owner/repo/pull/12');
  // GitHub's copy button gives `owner:branch` for forks.
  return { kind: 'branch', branch: validBranch(G.normalizeBranch(q.replace(/^[\w.-]+:(?!\/)/, ''))) };
}

/** A branch name goes into a fetch refspec, so it must be a plain name: no wildcards, no `:`. */
function validBranch(branch: string): string {
  const e = G.branchError(branch);
  if (e) throw new Error(e);
  return branch;
}

/** `-R host/owner/repo` of origin, so gh reads the repo Treeyard fetches from even when `upstream` is gh's default. */
async function ghRepo(cwd: string): Promise<string[]> {
  const url = await G.git(cwd, ['remote', 'get-url', 'origin']);
  const slug = url.code === 0 ? remoteSlug(url.stdout) : null;
  return slug ? ['-R', slug] : [];
}

const gh = async (cwd: string, args: string[]) => run(['gh', ...args, ...(await ghRepo(cwd))], { cwd, timeoutMs: 30_000, env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }).catch((e: Error) => ({ code: 1, stdout: '', stderr: e.message }));

const firstLine = (s: string) => s.trim().split('\n')[0] ?? '';

/** Makes `origin/<branch>` current; false when the remote has no such branch. */
async function fetchBranch(r: Repo, branch: string, warnings: string[]): Promise<boolean> {
  const local = () => G.refExists(r.cwd, `refs/heads/${branch}`);
  if (!(await G.hasRemote(r.cwd))) return local();
  const f = await G.git(r.cwd, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeoutMs: 60_000 });
  if (f.code === 0) {
    // A local branch of that name is what the worktree checks out, so bring it up to what was pushed.
    if ((await local()) && (await G.git(r.cwd, ['rev-parse', `refs/heads/${branch}`])).stdout !== (await G.git(r.cwd, ['rev-parse', `refs/remotes/origin/${branch}`])).stdout) {
      const ff = (await G.checkedOutAt(r.cwd, branch)) ? { code: 1 } : await G.git(r.cwd, ['fetch', '--quiet', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], { timeoutMs: 60_000 });
      if (ff.code !== 0) warnings.push(`${r.name}: your local ${branch} differs from origin’s and can’t be fast-forwarded; choose “detached” to see what was pushed`);
    }
    return true;
  }
  if (/couldn't find remote ref/i.test(f.stderr)) {
    if (!(await local())) return false;
    warnings.push(`${r.name}: origin has no ${branch} any more; using your local branch`);
    return true;
  }
  warnings.push(`${r.name}: can’t fetch origin (${firstLine(f.stderr) || 'no answer'}); using what is already here`);
  return (await G.refExists(r.cwd, `refs/remotes/origin/${branch}`)) || (await local());
}

/**
 * A fork's head isn't a branch on origin. It is kept as `refs/remotes/pr/<number>`: fetching origin doesn't prune it,
 * and its commits count as pushed when the workspace is removed. The worktree checks it out detached.
 */
async function fetchPullHead(r: Repo, number: number): Promise<string> {
  const f = await G.git(r.cwd, ['fetch', '--quiet', 'origin', `+refs/pull/${number}/head:refs/remotes/pr/${number}`], { timeoutMs: 60_000 });
  if (f.code !== 0) throw new Error(`${r.name}: can’t fetch pull request #${number} from origin (${firstLine(f.stderr) || 'no answer'})`);
  return `refs/remotes/pr/${number}`;
}

/** Words that look like a ticket prefix in a branch name (`patch-1`, `fix-2`) but aren't one. */
const NOT_A_TICKET = /^(?:patch|fix|hotfix|bugfix|bug|feature|feat|release|issue|pr|pull|step|part|v|version|test|try|wip)-\d+$/i;

function suggestKey(p: Project, branch: string, title: string, number?: number): string {
  const ok = (k: string) => !!k && keyPattern(p.config).test(k);
  const tickets = (s: string) => [...s.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]*-\d+)/g)].map((m) => m[1]).filter((t) => !NOT_A_TICKET.test(t));
  const ticket = tickets(branch)[0] ?? tickets(title)[0];
  const candidates = [
    ticket ? normalizeKey(ticket) : '',
    number ? normalizeKey(`pr-${number}`) : '',
    branch
      .split('/')
      .pop()!
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, ''),
  ];
  return candidates.find(ok) ?? '';
}

/** The workspace that has one of these repos on that branch or ref. */
async function workspaceOf(p: Project, heads: Array<{ repo: string; ref: string }>): Promise<string | null> {
  const recs = await p.records().catch(() => []);
  return recs.find((w) => [w.root, ...w.repos].some((r) => heads.some((h) => h.repo === r.name && h.ref === (r.branch ?? r.ref))))?.key ?? null;
}

/**
 * Finds what a pull request link or branch name means in this project: which repos carry the branch,
 * their pull requests, and a key and title for the workspace. Fetches the branch so a worktree can start from it.
 */
export async function reviewTarget(p: Project, raw: string): Promise<ReviewTarget> {
  const q = parseQuery(raw);
  const all = await repos(p);
  const warnings: string[] = [];
  const hasGh = !!(await which('gh'));
  let branch = '';
  let lead: Pull | null = null;
  /** The repo whose pull request is checked out by number, and its ref. */
  let forked: { repo: string; ref: string } | null = null;

  if (q.kind !== 'branch') {
    let repo: Repo | undefined;
    if (q.kind === 'number') {
      repo = all.find((r) => r.name === q.repo);
      if (!repo) throw new Error(`Unknown repo “${q.repo}”; this project has ${all.map((r) => r.name).join(', ')}`);
    } else {
      for (const r of all.filter((x) => x.available)) {
        const url = await G.git(r.cwd, ['remote', 'get-url', 'origin']);
        if (url.code === 0 && remoteSlug(url.stdout) === q.slug) {
          repo = r;
          break;
        }
      }
      if (!repo) throw new Error(`That pull request belongs to ${q.slug.split('/').slice(1).join('/')}, which isn’t the root or a repo of this project`);
    }
    if (!repo.available) throw new Error(`${repo.name} has no checkout in the main project; run \`git submodule update --init ${repo.path}\` there first`);
    if (hasGh) {
      const res = await gh(repo.cwd, ['pr', 'view', q.kind === 'pr' ? q.url : String(q.number), '--json', PR_FIELDS]);
      if (res.code === 0) lead = toPull(repo.name, JSON.parse(res.stdout));
      else warnings.push(`gh can’t read the pull request (${firstLine(res.stderr) || 'no answer'}); checking it out by number`);
    } else warnings.push('The GitHub CLI (gh) isn’t installed, so Treeyard can’t look for the same branch in other repos');
    if (lead && !lead.fork) branch = validBranch(lead.branch);
    else {
      forked = { repo: repo.name, ref: await fetchPullHead(repo, q.number) };
      branch = lead?.branch ?? forked.ref;
      if (lead) warnings.push(`#${lead.number} comes from a fork${lead.author ? ` (${lead.author})` : ''}: starting the stack builds and runs its code, so read the diff first`);
    }
  } else branch = q.branch;

  const out = await Promise.all(
    all.map(async (r): Promise<ReviewRepo> => {
      const row: ReviewRepo = { name: r.name, path: r.path, available: r.available, hasBranch: false, branch, detached: false, base: r.base, pr: null };
      if (!r.available) return row;
      if (forked?.repo === r.name) return { ...row, hasBranch: true, branch: forked.ref, detached: true, base: lead?.base ?? r.base, pr: lead };
      if (forked && !lead) return row;
      row.hasBranch = await fetchBranch(r, branch, warnings);
      if (row.hasBranch && (await G.checkedOutAt(r.cwd, branch)) && (await G.refExists(r.cwd, `refs/remotes/origin/${branch}`))) {
        row.detached = true;
        warnings.push(`${r.name}: ${branch} is already checked out in another folder, so the workspace gets it detached, at what origin has`);
      }
      if (lead?.repo === r.name) row.pr = lead;
      else if (hasGh && row.hasBranch) {
        const res = await gh(r.cwd, ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '10', '--json', PR_FIELDS]);
        if (res.code === 0) {
          const list = (JSON.parse(res.stdout) as GhPull[]).filter((x) => !x.isCrossRepository).map((x) => toPull(r.name, x));
          row.pr = list.find((x) => x.state === 'open') ?? list[0] ?? null;
        }
      }
      if (row.pr) row.base = row.pr.base;
      return row;
    }),
  );
  if (!out.some((r) => r.hasBranch)) throw new Error(`No repo of this project has the branch “${branch}” on origin`);
  const first = lead ?? out.find((r) => r.pr)?.pr ?? null;
  const title = first?.title ?? '';
  return {
    query: raw.trim(),
    branch,
    key: suggestKey(p, branch, title, first?.number ?? (q.kind === 'branch' ? undefined : q.number)),
    title,
    repos: out,
    workspace: await workspaceOf(p, out.filter((r) => r.hasBranch).map((r) => ({ repo: r.name, ref: r.branch }))),
    warnings,
  };
}

/** Open pull requests of the root and every repo, one entry per head branch, newest first, with your GitHub login as `me`. */
export async function listPulls(p: Project, filter: PullFilter = {}): Promise<{ gh: boolean; me: string; groups: PullGroup[]; errors: string[] }> {
  if (!(await which('gh'))) return { gh: false, me: '', groups: [], errors: [] };
  const errors: string[] = [];
  const all = (await repos(p)).filter((r) => r.available);
  if (filter.repo && !all.some((r) => r.name === filter.repo)) throw new Error(`Unknown repo “${filter.repo}”; this project has ${all.map((r) => r.name).join(', ')}`);
  const me = await ghLogin(p.root);
  if (!me && (filter.me || filter.review === 'mine' || filter.review === 'not-mine')) throw new Error('gh doesn’t know who you are; run `gh auth login`');
  const lists = await Promise.all(
    all
      .filter((r) => !filter.repo || r.name === filter.repo)
      .map(async (r) => {
        const res = await gh(r.cwd, ['pr', 'list', '--state', 'open', '--limit', '60', '--json', LIST_FIELDS]);
        if (res.code !== 0) {
          errors.push(`${r.name}: ${firstLine(res.stderr) || 'gh failed'}`);
          return [];
        }
        return (JSON.parse(res.stdout) as GhPull[]).map((x) => toPull(r.name, x));
      }),
  );
  const groups = new Map<string, PullGroup>();
  for (const pull of lists.flat()) {
    const id = pull.fork ? `${pull.repo === ROOT ? '' : pull.repo}#${pull.number}` : pull.branch;
    const g = groups.get(id) ?? { query: id, branch: pull.fork ? `refs/remotes/pr/${pull.number}` : pull.branch, title: pull.title, author: pull.author, updatedAt: pull.updatedAt, pulls: [], workspace: null };
    g.pulls.push(pull);
    if (pull.updatedAt > g.updatedAt) g.updatedAt = pull.updatedAt;
    groups.set(id, g);
  }
  const out = filterPulls([...groups.values()], filter, me).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const g of out) g.workspace = await workspaceOf(p, g.pulls.map((x) => ({ repo: x.repo, ref: g.branch })));
  return { gh: true, me, groups: out, errors };
}

const MAX_PATCH = 600_000;

/** One pull request with its description, changed files and patch. */
export async function pullDetail(p: Project, repoName: string, number: number): Promise<Pull & { body: string; additions: number; deletions: number; files: Array<{ path: string; additions: number; deletions: number }>; patch: string; truncated: boolean }> {
  const r = (await repos(p)).find((x) => x.name === repoName);
  if (!r || !r.available) throw new Error(`Unknown repo “${repoName}”`);
  if (!Number.isInteger(number) || number < 1) throw new Error('Bad pull request number');
  const res = await gh(r.cwd, ['pr', 'view', String(number), '--json', `${PR_FIELDS},body,files,additions,deletions`]);
  if (res.code !== 0) throw new Error(firstLine(res.stderr) || 'gh can’t read the pull request');
  const j = JSON.parse(res.stdout) as GhPull & { body?: string; additions?: number; deletions?: number; files?: Array<{ path: string; additions: number; deletions: number }> };
  const diff = await gh(r.cwd, ['pr', 'diff', String(number)]);
  const patch = diff.code === 0 ? diff.stdout : '';
  return { ...toPull(r.name, j), body: j.body ?? '', additions: j.additions ?? 0, deletions: j.deletions ?? 0, files: j.files ?? [], patch: patch.slice(0, MAX_PATCH), truncated: patch.length > MAX_PATCH };
}

/** Brings a workspace up to date with what its authors pushed: fast-forwards each branch, and a fork's pull request to its new head. */
export async function pullUpdates(p: Project, key: string): Promise<Array<{ repo: string; ok: boolean; result: string }>> {
  const w = await p.record(key);
  const out: Array<{ repo: string; ok: boolean; result: string }> = [];
  for (const r of [w.root, ...w.repos]) {
    const main = r.name === ROOT ? p.root : join(p.root, r.path);
    const tree = r.name === ROOT ? w.path : join(w.path, r.path);
    const before = (await G.git(tree, ['rev-parse', 'HEAD'])).stdout.trim();
    let res;
    if (r.branch) {
      if ((await G.git(tree, ['rev-parse', '--abbrev-ref', '@{upstream}'])).code !== 0) {
        out.push({ repo: r.name, ok: true, result: 'no upstream branch' });
        continue;
      }
      res = await G.git(tree, ['pull', '--ff-only', '--quiet'], { timeoutMs: 120_000 });
    } else {
      // Detached at a fork's pull request, or at a branch of origin that is checked out elsewhere.
      const pr = /^refs\/remotes\/pr\/(\d+)$/.exec(r.ref ?? '');
      const target = pr ? r.ref! : `refs/remotes/origin/${r.ref}`;
      const was = (await G.git(main, ['rev-parse', '--verify', '--quiet', target])).stdout.trim();
      if (!r.ref || !was || !(await G.hasRemote(main))) {
        out.push({ repo: r.name, ok: true, result: 'detached, left as it is' });
        continue;
      }
      res = await G.git(main, ['fetch', '--quiet', 'origin', `+${pr ? `refs/pull/${pr[1]}/head` : `refs/heads/${r.ref}`}:${target}`], { timeoutMs: 120_000 });
      if (res.code === 0) res = await G.git(tree, ['merge', '--ff-only', '--quiet', target]);
      // The author rewrote the history: follow it when nothing of the reviewer's would be lost.
      if (res.code !== 0 && before === was && !(await G.changes(tree)).length && (await G.git(tree, ['checkout', '--quiet', '--detach', target])).code === 0) {
        out.push({ repo: r.name, ok: true, result: 'history was rewritten; now at the new head' });
        continue;
      }
    }
    if (res.code !== 0) {
      out.push({ repo: r.name, ok: false, result: firstLine(res.stderr.replace(/^hint:.*$/gm, '').trim()) || 'git failed' });
      continue;
    }
    const n = Number((await G.git(tree, ['rev-list', '--count', `${before}..HEAD`])).stdout.trim() || 0);
    out.push({ repo: r.name, ok: true, result: n ? `${n} new commit${n === 1 ? '' : 's'}` : 'up to date' });
  }
  return out;
}
