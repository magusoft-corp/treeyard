import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'jsonc-parser';
import { backupPath, claudeProfiles, client, isStale, register, repairStale, rowState, status, unregister, type Env, type ServerCommand } from '../../src/core/agents.js';

const cmd: ServerCommand = { command: '/usr/bin/env', args: ['node', 'mcp'] };
const cmd2: ServerCommand = { command: '/bin/sh', args: ['-c', 'ty mcp'] };

/** A temp home with no inherited variables, so real agent configs are never touched. */
function env(): Env {
  return { os: 'linux', home: realpathSync(mkdtempSync(join(tmpdir(), 'ty-agents-'))), vars: {} };
}

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const agent = (id: string) => client(id)!;

describe('agent registration', () => {
  it('adds Treeyard to Claude Code keeping comments, other servers and the indentation', async () => {
    const e = env();
    const file = join(e.home, '.claude.json');
    const before = '{\n    // mine\n    "theme": "dark",\n    "mcpServers": {\n        "other": { "command": "x", "env": { "A": "1" } }\n    }\n}\n';
    put(file, before);
    expect(await register(agent('claude-code'), e, cmd)).toBe('added');
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('// mine');
    expect(text).toContain('"other": { "command": "x", "env": { "A": "1" } }');
    expect(text).toContain('\n        "treeyard": {\n            "type": "stdio",');
    expect(parse(text).mcpServers.treeyard).toEqual({ type: 'stdio', command: cmd.command, args: cmd.args, env: {} });
    expect(readFileSync(backupPath(file), 'utf8')).toBe(before);

    expect(await register(agent('claude-code'), e, cmd)).toBe('unchanged');
    expect((await status(agent('claude-code'), e)).registration).toEqual({ kind: 'registered', command: cmd });

    expect(await unregister(agent('claude-code'), e)).toBe('removed');
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await unregister(agent('claude-code'), e)).toBe('unchanged');
  });

  it('follows tabs and one-line files', async () => {
    const e = env();
    const file = join(e.home, '.claude.json');
    put(file, '{\n\t"mcpServers": {}\n}\n');
    await register(agent('claude-code'), e, cmd);
    expect(readFileSync(file, 'utf8')).toMatch(/^\{\n\t"mcpServers": \{\n\t\t"treeyard": \{\n\t\t\t"type": "stdio",/);
    put(file, '{ "theme": "dark" }');
    await register(agent('claude-code'), e, cmd);
    expect(readFileSync(file, 'utf8')).toBe('{ "theme": "dark", "mcpServers": { "treeyard": { "type": "stdio", "command": "/usr/bin/env", "args": [ "node", "mcp" ], "env": {} } } }');
  });

  it('follows CLAUDE_CONFIG_DIR and other variables that move config folders', async () => {
    const e = env();
    e.vars.CLAUDE_CONFIG_DIR = join(e.home, 'alt');
    e.vars.CODEX_HOME = join(e.home, 'cx');
    expect(agent('claude-code').config(e)).toBe(join(e.home, 'alt', '.claude.json'));
    expect(agent('codex').config(e)).toBe(join(e.home, 'cx', 'config.toml'));
    await register(agent('claude-code'), e, cmd);
    expect(existsSync(join(e.home, '.claude.json'))).toBe(false);
    expect(existsSync(join(e.home, 'alt', '.claude.json'))).toBe(true);
  });

  it('registers Claude Code in every CLAUDE_CONFIG_DIR profile it has seen', async () => {
    const e = env();
    process.env.TREEYARD_HOME = mkdtempSync(join(tmpdir(), 'ty-home-'));
    mkdirSync(join(e.home, 'profiles/work'), { recursive: true });
    e.vars.CLAUDE_CONFIG_DIR = join(e.home, 'profiles/work');
    expect((await claudeProfiles(e)).map((c) => c.id)).toEqual(['claude-code@~']);
    delete e.vars.CLAUDE_CONFIG_DIR;
    const [work] = await claudeProfiles(e);
    expect(work.id).toBe('claude-code@~/profiles/work');
    expect(work.name).toBe('Claude Code (~/profiles/work)');
    await register(agent(work.id), e, cmd);
    expect((await status(agent('claude-code@~/profiles/work'), e)).registration).toEqual({ kind: 'registered', command: cmd });
    expect(existsSync(join(e.home, 'profiles/work/.claude.json'))).toBe(true);
    expect(existsSync(join(e.home, '.claude.json'))).toBe(false);
  });

  it('updates an entry in place and keeps the fields the user added', async () => {
    const e = env();
    const file = join(e.home, '.cursor/mcp.json');
    put(file, JSON.stringify({ mcpServers: { treeyard: { command: 'old', args: [], env: { DEBUG: '1' }, timeout: 30 } } }, null, 2));
    expect(await register(agent('cursor'), e, cmd)).toBe('updated');
    expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers.treeyard).toEqual({ command: cmd.command, args: cmd.args, env: { DEBUG: '1' }, timeout: 30, type: 'stdio' });
  });

  it('never writes a file it can’t parse, and says why', async () => {
    const e = env();
    const file = join(e.home, '.cursor/mcp.json');
    put(file, '{ "mcpServers": { ');
    const s = await status(agent('cursor'), e);
    expect(s.registration.kind).toBe('unreadable');
    expect(rowState(s, cmd).state).toBe('unreadable');
    await expect(register(agent('cursor'), e, cmd)).rejects.toThrow(/mcp\.json: line 1/);
    expect(readFileSync(file, 'utf8')).toBe('{ "mcpServers": { ');
    put(file, '{ "mcpServers": [] }');
    await expect(register(agent('cursor'), e, cmd)).rejects.toThrow(/mcpServers is not an object/);
  });

  it('creates a missing config file and its folders', async () => {
    const e = env();
    expect(await register(agent('vscode'), e, cmd)).toBe('added');
    const file = join(e.home, '.config/Code/User/mcp.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ servers: { treeyard: { type: 'stdio', command: cmd.command, args: cmd.args } } });
    expect(existsSync(backupPath(file))).toBe(false);
  });

  it('writes through a symlinked config', async () => {
    const e = env();
    const real = join(e.home, 'dotfiles/mcp.json');
    put(real, '{}\n');
    mkdirSync(join(e.home, '.cursor'));
    symlinkSync(real, join(e.home, '.cursor/mcp.json'));
    await register(agent('cursor'), e, cmd);
    expect(JSON.parse(readFileSync(real, 'utf8')).mcpServers.treeyard.command).toBe(cmd.command);
  });

  it('edits Codex config.toml as text, keeping comments and other tables', async () => {
    const e = env();
    const file = join(e.home, '.codex/config.toml');
    const before = '# my codex\nmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n';
    put(file, before);
    expect(await register(agent('codex'), e, cmd)).toBe('added');
    expect(readFileSync(file, 'utf8')).toBe(`${before}\n[mcp_servers.treeyard]\ncommand = "/usr/bin/env"\nargs = ["node", "mcp"]\n`);

    put(file, `${before}\n[mcp_servers.treeyard]\ncommand = "old"\nargs = [\n  "a",\n]\nenv = { DEBUG = "1" }\n\n[profiles.x]\nmodel = "o3"\n`);
    expect(await register(agent('codex'), e, cmd)).toBe('updated');
    const updated = readFileSync(file, 'utf8');
    expect(updated).toContain('[mcp_servers.treeyard]\ncommand = "/usr/bin/env"\nargs = ["node", "mcp"]\nenv = { DEBUG = "1" }\n\n[profiles.x]');
    expect(await register(agent('codex'), e, cmd)).toBe('unchanged');

    expect(await unregister(agent('codex'), e)).toBe('removed');
    expect(readFileSync(file, 'utf8')).toBe(`${before}\n[profiles.x]\nmodel = "o3"\n`);

    put(file, 'mcp_servers = { other = { command = "x" } }\n');
    await expect(register(agent('codex'), e, cmd)).rejects.toThrow(/inline table/);
    put(file, 'model = \n');
    expect((await status(agent('codex'), e)).registration.kind).toBe('unreadable');
  });

  it('writes the opencode and Grok shapes', async () => {
    const e = env();
    await register(agent('opencode'), e, cmd);
    expect(JSON.parse(readFileSync(join(e.home, '.config/opencode/opencode.json'), 'utf8')).mcp.treeyard).toEqual({ type: 'local', command: [cmd.command, ...cmd.args], enabled: true });
    expect((await status(agent('opencode'), e)).registration).toEqual({ kind: 'registered', command: cmd });

    const grok = join(e.home, '.grok/user-settings.json');
    put(grok, JSON.stringify({ mcp: { servers: [{ id: 'other', command: 'x' }] } }));
    await register(agent('grok'), e, cmd);
    await register(agent('grok'), e, cmd2);
    const servers = JSON.parse(readFileSync(grok, 'utf8')).mcp.servers;
    expect(servers.map((s: { id: string }) => s.id)).toEqual(['other', 'treeyard']);
    expect(servers[1]).toMatchObject({ transport: 'stdio', command: cmd2.command, args: cmd2.args });
    await unregister(agent('grok'), e);
    expect(JSON.parse(readFileSync(grok, 'utf8')).mcp.servers).toEqual([{ id: 'other', command: 'x' }]);
  });

  it('tells this copy, another copy and a moved server apart, and repairs moved ones', async () => {
    const e = env();
    const gone: ServerCommand = { command: join(e.home, 'old-node/bin/node'), args: [join(e.home, 'gone/cli.js'), 'mcp'] };
    expect(isStale(gone)).toBe(true);
    expect(isStale(cmd)).toBe(false);
    await register(agent('cursor'), e, gone);
    await register(agent('gemini'), e, cmd2);
    expect(rowState(await status(agent('cursor'), e), cmd).state).toBe('moved');
    expect(rowState(await status(agent('gemini'), e), cmd).state).toBe('other-copy');
    expect((await repairStale(e, ['cursor', 'gemini', 'nope'], cmd)).map((c) => c.id)).toEqual(['cursor']);
    expect(rowState(await status(agent('cursor'), e), cmd).state).toBe('ready');
    expect(rowState(await status(agent('gemini'), e), cmd).state).toBe('other-copy');
  });

  it('detects installed agents from their folders and programs on PATH', async () => {
    const e = env();
    expect((await status(agent('codex'), e)).installed).toBe(false);
    mkdirSync(join(e.home, '.codex'));
    expect((await status(agent('codex'), e)).installed).toBe(true);
    const bin = join(e.home, 'bin');
    put(join(bin, 'gemini'), '#!/bin/sh\n');
    e.vars.PATH = bin;
    expect((await status(agent('gemini'), e)).installed).toBe(true);
  });
});
