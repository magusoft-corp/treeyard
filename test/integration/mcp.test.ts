import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveMcp } from '../../src/mcp.js';
import { Project } from '../../src/core/project.js';
import { addProject } from '../../src/core/projects.js';
import { fixture, gitOnlyConfig, REPO } from '../helpers.js';

type Msg = { id?: number; result?: any; error?: { code: number; message: string } };

/** An MCP client talking to serveMcp over in-memory streams. */
function client(cwd: string) {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = serveMcp({ input, output, cwd });
  const waiting = new Map<number, (m: Msg) => void>();
  const loose: Msg[] = [];
  createInterface({ input: output }).on('line', (l) => {
    const m = JSON.parse(l) as Msg;
    if (typeof m.id === 'number' && waiting.has(m.id)) waiting.get(m.id)!(m);
    else loose.push(m);
  });
  let next = 1;
  const request = (method: string, params?: unknown) =>
    new Promise<Msg>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await request('tools/call', { name, arguments: args });
    const text = r.result.content[0].text as string;
    return { isError: r.result.isError as boolean, text, json: r.result.isError ? null : JSON.parse(text) };
  };
  return { input, request, call, loose, close: () => (input.end(), done) };
}

describe('MCP server', () => {
  let f: ReturnType<typeof fixture>;
  let c: ReturnType<typeof client>;

  beforeAll(async () => {
    f = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(f.main, 'local.secrets'), '');
    c = client(f.main);
  });
  afterAll(() => c?.close());

  it('negotiates the protocol and lists its tools', async () => {
    const init = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.result.protocolVersion).toBe('2025-06-18');
    expect(init.result.serverInfo.name).toBe('treeyard');
    expect(init.result.capabilities.tools).toBeDefined();
    expect(init.result.instructions).toMatch(/create_workspace/);
    expect((await c.request('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe('2025-11-25');
    c.input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    expect((await c.request('ping')).result).toEqual({});

    const tools = (await c.request('tools/list')).result.tools as Array<{ name: string; inputSchema: { type: string }; annotations: Record<string, boolean> }>;
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['list_workspaces', 'get_workspace', 'create_workspace', 'run_tests', 'remove_workspace']));
    for (const t of tools) expect(t.inputSchema.type).toBe('object');
    expect(tools.find((t) => t.name === 'remove_workspace')!.annotations.destructiveHint).toBe(true);
    expect(tools.find((t) => t.name === 'get_workspace')!.annotations.readOnlyHint).toBe(true);
  });

  it('answers protocol errors the JSON-RPC way', async () => {
    expect((await c.request('nope/never')).error!.code).toBe(-32601);
    expect((await c.request('tools/call', { name: 'no_such_tool' })).error!.code).toBe(-32602);
    c.input.write('{not json\n');
    await expect.poll(() => c.loose.some((m) => m.error?.code === -32700)).toBe(true);
  });

  it('refuses to create a workspace in a project the developer hasn’t trusted', async () => {
    const r = await c.call('create_workspace', { key: 'MCP-0' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/aren't trusted yet.*ty trust/);
  });

  it('creates, describes, lists and removes a workspace', async () => {
    await (await Project.open(f.main)).trust();
    const plan = await c.call('plan_workspace', { key: 'mcp-1', title: 'Agent task', repos: [{ name: 'api' }] });
    expect(plan.json.key).toBe('MCP-1');
    expect(plan.json.problems).toEqual([]);

    const made = await c.call('create_workspace', { key: 'mcp-1', title: 'Agent task', repos: [{ name: 'api' }] });
    expect(made.isError, made.text).toBe(false);
    expect(made.json.key).toBe('MCP-1');
    expect(made.json.branches.root).toBe('feature/MCP-1-agent-task');
    expect(existsSync(made.json.repos.api)).toBe(true);

    const ls = await c.call('list_workspaces');
    expect(ls.json.workspaces.map((w: { key: string }) => w.key)).toEqual(['MCP-1']);
    expect((await c.call('get_workspace', { key: 'MCP-1' })).json.root).toBe(made.json.root);

    writeFileSync(join(made.json.repos.api, 'scratch.txt'), 'wip');
    const refused = await c.call('remove_workspace', { key: 'MCP-1' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/uncommitted changes in api \(scratch\.txt\)/);
    execFileSync('rm', [join(made.json.repos.api, 'scratch.txt')]);

    const removed = await c.call('remove_workspace', { key: 'MCP-1' });
    expect(removed.isError, removed.text).toBe(false);
    expect(existsSync(made.json.root)).toBe(false);
    expect((await c.call('list_workspaces')).json.workspaces).toEqual([]);
  });

  it('finds the project from a workspace folder or the "project" argument, and says what to pass otherwise', async () => {
    const elsewhere = client('/');
    try {
      // One registered project: used from anywhere.
      expect((await elsewhere.call('list_workspaces')).json.project).toBe((await Project.open(f.main)).name);
      const home = process.env.TREEYARD_HOME;
      const other = fixture({ config: gitOnlyConfig() });
      process.env.TREEYARD_HOME = home;
      await addProject(other.main, 'other');
      const r = await elsewhere.call('list_workspaces');
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/not in a Treeyard project; pass "project", one of: /);
      expect((await elsewhere.call('list_workspaces', { project: other.main })).isError).toBe(false);
    } finally {
      await elsewhere.close();
    }
  });

  it('runs as `ty mcp` and keeps stdout for the protocol', async () => {
    const child = spawn(process.execPath, [join(REPO, 'dist/cli.js'), 'mcp'], { cwd: f.main, env: { ...process.env, TREEYARD_HOME: f.home }, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines: string[] = [];
    createInterface({ input: child.stdout }).on('line', (l) => lines.push(l));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_workspaces', arguments: {} } })}\n`);
    await expect.poll(() => lines.length, { timeout: 20_000 }).toBe(2);
    child.stdin.end();
    await new Promise((r) => child.on('exit', r));
    for (const l of lines) expect(JSON.parse(l).jsonrpc).toBe('2.0');
    expect(JSON.parse(lines[1]).result.isError).toBe(false);
  });
});
