/**
 * The Treeyard MCP server: JSON-RPC 2.0 over stdio, one message per line (MCP stdio transport).
 * Agents register it with `ty agents add` and start it as `ty mcp`.
 */
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { Project, normalizeKey, type CreateInput, type RepoChoice } from './core/project.js';
import { findConfigFile } from './core/config.js';
import { listProjects } from './core/projects.js';
import { treeyardVersion } from './core/machine.js';
import { readJournal, type ProgressEvent } from './core/journal.js';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/** Lines of command output kept in a tool result. */
const TAIL = 200;

const INSTRUCTIONS = `Treeyard gives each task its own git worktrees and its own isolated Docker Compose stack on its own ports.
Use it to work on a task without touching the developer's main checkout or stack:
create_workspace, then edit files under the returned root folder, run_tests / run_checks there, and remove_workspace when done.
get_workspace returns the folders, branches, ports, URLs and environment of a workspace.
Tools act on the project in the current folder; pass "project" (a folder path) when the agent runs elsewhere or the machine has several projects (list_projects).
Treeyard never trusts a project's hooks on an agent's behalf: when a tool says the project isn't trusted, ask the developer to run \`ty trust\`.`;

type Json = Record<string, unknown>;
type Schema = Json;

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (args: Json, ctx: CallContext) => Promise<unknown>;
}

interface CallContext {
  signal: AbortSignal;
  cwd: string;
}

class ToolError extends Error {}

const str = (description: string) => ({ type: 'string', description });
const PROJECT = { project: str('Folder of the project (its main checkout or any of its workspaces). Default: the current folder, else the only registered project.') };
const KEY = { key: str('Workspace key, e.g. SHOP-142') };
const REPO_CHOICE = {
  type: 'object',
  properties: {
    name: str('Repo name from treeyard.config.ts'),
    branch: str('Branch to check out or create; default: feature/<key>-<title>'),
    base: str('Base branch for a new branch'),
    detached: { type: 'boolean', description: 'Check out detached (to review a branch already checked out elsewhere)' },
  },
  required: ['name'],
  additionalProperties: false,
};
const object = (properties: Json, required: string[] = []) => ({ type: 'object', properties: { ...PROJECT, ...properties }, required, additionalProperties: false });

function tail(lines: string[]): { output: string; truncated: boolean } {
  return { output: lines.slice(-TAIL).join('\n'), truncated: lines.length > TAIL };
}

async function openProject(args: Json, cwd: string): Promise<Project> {
  if (typeof args.project === 'string' && args.project) return Project.open(args.project);
  const here = await Project.open(cwd).catch(() => null);
  if (here && (await findConfigFile(here.root))) return here;
  const all = await listProjects();
  if (all.length === 1) return Project.open(all[0].root);
  throw new ToolError(
    all.length
      ? `${cwd} is not in a Treeyard project; pass "project", one of: ${all.map((p) => p.root).join(', ')}`
      : `${cwd} is not in a Treeyard project and none is registered; pass "project" with the folder of a project that has a treeyard.config.ts`,
  );
}

const keyOf = (args: Json) => {
  if (typeof args.key !== 'string' || !args.key) throw new ToolError('"key" is required');
  return normalizeKey(args.key);
};

const stepper = (log: string[]) => (e: ProgressEvent) => {
  if (e.type === 'step' && (e.status === 'done' || e.status === 'failed' || e.status === 'undone')) log.push(`${e.status}: step ${e.index + 1}`);
  else if (e.type === 'plan') log.push(`plan: ${e.steps.map((s) => s.label).join(' → ')}`);
  else if (e.type === 'log') log.push(e.line);
};

export const TOOLS: Tool[] = [
  {
    name: 'list_projects',
    title: 'List projects',
    description: 'Treeyard projects registered on this machine and the project of the current folder.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (_a, ctx) => {
      const here = await Project.open(ctx.cwd).catch(() => null);
      return {
        current: here && (await findConfigFile(here.root)) ? { name: here.name, root: here.root } : null,
        registered: await listProjects(),
      };
    },
  },
  {
    name: 'list_workspaces',
    title: 'List workspaces',
    description: 'Workspaces of the project: key, title, state of the stack, branches and folder.',
    inputSchema: object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      return { project: p.name, workspaces: await p.list({ git: false }) };
    },
  },
  {
    name: 'get_workspace',
    title: 'Get workspace',
    description: 'Folders, branches, stack state, ports, URLs, environment variables and named commands of one workspace. Use the root folder for every file edit of the task.',
    inputSchema: object(KEY, ['key']),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a, ctx) => (await openProject(a, ctx.cwd)).env(keyOf(a)),
  },
  {
    name: 'plan_workspace',
    title: 'Plan workspace',
    description: 'Dry run of create_workspace: the folder, branches, services and ports it would use, and anything that blocks it. Changes nothing.',
    inputSchema: object(
      {
        ...KEY,
        title: str('Short title, used in the branch name'),
        repos: { type: 'array', items: REPO_CHOICE, description: 'Repos (submodules or nested repos) to include' },
        root: { ...REPO_CHOICE, required: [], description: 'Branch choice for the root repo' },
        optional: { type: 'array', items: { type: 'string' }, description: 'Optional compose services to turn on' },
      },
      ['key'],
    ),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a, ctx) => (await openProject(a, ctx.cwd)).plan(createInput(a)),
  },
  {
    name: 'create_workspace',
    title: 'Create workspace',
    description: 'Creates a workspace for a task: a worktree of the root repo plus worktrees of the chosen repos, on new branches, with its own stack on its own port block. A failed create stops and keeps its finished steps, so the developer sees it in Treeyard and can retry or roll it back. Returns the same details as get_workspace.',
    inputSchema: object(
      {
        ...KEY,
        title: str('Short title, used in the branch name'),
        repos: { type: 'array', items: REPO_CHOICE, description: 'Repos (submodules or nested repos) to include' },
        root: { ...REPO_CHOICE, required: [], description: 'Branch choice for the root repo' },
        optional: { type: 'array', items: { type: 'string' }, description: 'Optional compose services to turn on' },
        start: { type: 'boolean', description: 'Start the stack (default true)' },
      },
      ['key'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      const input = createInput(a);
      const plan = await p.plan(input);
      if (!plan.trusted) throw new ToolError(`${p.name}'s hooks and compose files aren't trusted yet. Ask the developer to review them with \`ty trust\` in ${p.root}; an agent can't trust them.`);
      const problems = plan.problems.filter(Boolean);
      if (problems.length) throw new ToolError(`Can't create ${plan.key}: ${problems.join('; ')}`);
      const log: string[] = [];
      try {
        await p.create(input, stepper(log), ctx.signal);
      } catch (e) {
        throw new ToolError(`${(e as Error).message}\n${tail(log).output}`);
      }
      return p.env(plan.key);
    },
  },
  {
    name: 'start_stack',
    title: 'Start stack',
    description: 'Starts (or restarts) the workspace’s Docker Compose stack and host services.',
    inputSchema: object(KEY, ['key']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      const lines: string[] = [];
      const started = await p.start(keyOf(a), {}, (l) => lines.push(l));
      return { started, ...tail(lines) };
    },
  },
  {
    name: 'stop_stack',
    title: 'Stop stack',
    description: 'Stops the workspace’s stack; its data volumes stay.',
    inputSchema: object(KEY, ['key']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      const lines: string[] = [];
      await p.stop(keyOf(a), (l) => lines.push(l));
      return { stopped: true, ...tail(lines) };
    },
  },
  {
    name: 'run_tests',
    title: 'Run tests',
    description: 'Runs the project’s test command inside the workspace’s own stack, against its own database. Returns pass/fail, a summary and the end of the output.',
    inputSchema: object({ ...KEY, pattern: str('Test file or name pattern passed to the test command') }, ['key']),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      const lines: string[] = [];
      const r = await p.test(keyOf(a), typeof a.pattern === 'string' ? a.pattern : '', (l) => lines.push(l), ctx.signal);
      return { ...r, ...tail(lines) };
    },
  },
  {
    name: 'run_checks',
    title: 'Run checks',
    description: 'Runs every configured check (lint, type check, tests) of the workspace’s repos in order.',
    inputSchema: object(KEY, ['key']),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      const lines: string[] = [];
      const r = await p.check(keyOf(a), (l) => lines.push(l), ctx.signal);
      return { ...r, ...tail(lines) };
    },
  },
  {
    name: 'run_command',
    title: 'Run command',
    description: 'Runs one of the project’s named commands (listed under "run" by get_workspace) in the workspace, e.g. migrate or seed.',
    inputSchema: object({ ...KEY, name: str('Command name'), args: { type: 'array', items: { type: 'string' }, description: 'Extra arguments' } }, ['key', 'name']),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      if (typeof a.name !== 'string' || !a.name) throw new ToolError('"name" is required');
      const lines: string[] = [];
      const args = Array.isArray(a.args) ? a.args.map(String) : [];
      const r = await p.runCommand(keyOf(a), a.name, args, (l) => lines.push(l), ctx.signal);
      return { ...r, ...tail(lines) };
    },
  },
  {
    name: 'get_logs',
    title: 'Get logs',
    description: 'The latest log lines of the workspace’s stack, or of one service.',
    inputSchema: object({ ...KEY, service: str('Service name; default: every service'), lines: { type: 'integer', minimum: 1, maximum: 2000, description: 'How many lines (default 200)' } }, ['key']),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      const lines: string[] = [];
      const n = Math.min(2000, Math.max(1, Number(a.lines) || TAIL));
      await p.logs(keyOf(a), typeof a.service === 'string' && a.service ? a.service : undefined, { tail: n }, (l) => lines.push(l), ctx.signal);
      return { output: lines.slice(-n).join('\n') };
    },
  },
  {
    name: 'get_diff',
    title: 'Get diff',
    description: 'Changes of the workspace against each repo’s base branch, per repo.',
    inputSchema: object({ ...KEY, stat: { type: 'boolean', description: 'Only a summary of changed files' } }, ['key']),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a, ctx) => (await openProject(a, ctx.cwd)).diff(keyOf(a), { stat: !!a.stat }),
  },
  {
    name: 'remove_workspace',
    title: 'Remove workspace',
    description: 'Removes the workspace: its stack and data volumes, its worktrees and its port block. Refuses while there are uncommitted changes. Branches stay. Only remove a workspace the developer asked you to remove or that you created for this task.',
    inputSchema: object(KEY, ['key']),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    run: async (a, ctx) => {
      const p = await openProject(a, ctx.cwd);
      const key = keyOf(a);
      const journal = await readJournal(p.config.name, key);
      const resume = journal?.op === 'remove';
      const plan = resume ? null : await p.removePlan(key);
      if (plan?.dirty.length)
        throw new ToolError(`Can't remove ${key}: uncommitted changes in ${plan.dirty.map((d) => `${d.repo} (${d.changes.map((c) => c.file).join(', ')})`).join('; ')}. Commit, stash or discard them first.`);
      const log: string[] = [];
      try {
        await p.remove(key, { resume }, stepper(log));
      } catch (e) {
        throw new ToolError(`${(e as Error).message}\n${tail(log).output}`);
      }
      return { removed: key, unpushed: plan?.unpushed ?? [], note: 'Branches stay in git; only the folders, stack and volumes are gone.' };
    },
  },
];

function createInput(a: Json): CreateInput {
  const choice = (x: unknown): RepoChoice => {
    const o = (x ?? {}) as Json;
    return { name: String(o.name ?? ''), branch: typeof o.branch === 'string' ? o.branch : undefined, base: typeof o.base === 'string' ? o.base : undefined, detached: o.detached === true || undefined };
  };
  const root = a.root ? choice({ ...(a.root as Json), name: 'root' }) : undefined;
  return {
    key: keyOf(a),
    title: typeof a.title === 'string' ? a.title : undefined,
    root: root ? { branch: root.branch, base: root.base, detached: root.detached } : undefined,
    repos: Array.isArray(a.repos) ? a.repos.map(choice) : [],
    optional: Array.isArray(a.optional) ? a.optional.map(String) : [],
    start: a.start === false ? false : undefined,
  };
}

export interface ServeOptions {
  input?: Readable;
  output?: Writable;
  cwd?: string;
}

/** Serves MCP until the input closes. */
export async function serveMcp(o: ServeOptions = {}): Promise<void> {
  const input = o.input ?? process.stdin;
  const output = o.output ?? process.stdout;
  const cwd = o.cwd ?? process.cwd();
  const version = await treeyardVersion();
  const running = new Map<string | number, AbortController>();
  const pending = new Set<Promise<void>>();
  const send = (m: Json) => output.write(`${JSON.stringify(m)}\n`);
  const error = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  const one = async (m: unknown): Promise<Json | null> => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return error(null, INVALID_REQUEST, 'invalid request: expected a JSON-RPC 2.0 object');
    const msg = m as Json;
    const id = msg.id as string | number | undefined;
    const isRequest = id !== undefined && id !== null;
    if (typeof msg.method !== 'string') return msg.result !== undefined || msg.error !== undefined ? null : error(id, INVALID_REQUEST, 'invalid request: expected a method');
    const params = (msg.params ?? {}) as Json;
    switch (msg.method) {
      case 'initialize': {
        const asked = String(params.protocolVersion ?? '');
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'treeyard', title: 'Treeyard', version },
            instructions: INSTRUCTIONS,
          },
        };
      }
      case 'ping':
        return isRequest ? { jsonrpc: '2.0', id, result: {} } : null;
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ run: _run, ...t }) => t) } };
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === params.name);
        if (!tool) return error(id, INVALID_PARAMS, `unknown tool: ${String(params.name)}`);
        const ac = new AbortController();
        if (isRequest) running.set(id, ac);
        try {
          const result = await tool.run((params.arguments ?? {}) as Json, { signal: ac.signal, cwd });
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result ?? null, null, 2) }], isError: false } };
        } catch (e) {
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: (e as Error).message }], isError: true } };
        } finally {
          if (isRequest) running.delete(id);
        }
      }
      case 'notifications/cancelled':
        running.get(params.requestId as string | number)?.abort();
        return null;
      default:
        if (msg.method.startsWith('notifications/')) return null;
        return isRequest ? error(id, METHOD_NOT_FOUND, `method not found: ${msg.method}`) : null;
    }
  };

  const handle = async (line: string) => {
    let m: unknown;
    try {
      m = JSON.parse(line);
    } catch (e) {
      send(error(null, PARSE_ERROR, `parse error: ${(e as Error).message}`));
      return;
    }
    if (Array.isArray(m)) {
      if (!m.length) return void send(error(null, INVALID_REQUEST, 'invalid request: empty batch'));
      const replies = (await Promise.all(m.map(one))).filter(Boolean);
      if (replies.length) output.write(`${JSON.stringify(replies)}\n`);
      return;
    }
    const reply = await one(m);
    if (reply) send(reply);
  };

  const rl = createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    // Tool calls run concurrently, so ping and cancellation are answered during a long call.
    const p = handle(line).finally(() => pending.delete(p));
    pending.add(p);
  }
  await Promise.all(pending);
}
