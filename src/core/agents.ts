/**
 * Registers the Treeyard MCP server (`ty mcp`) with AI agents installed on this computer,
 * by editing each agent's own configuration file.
 *
 * Edits keep every other key, comment and the layout of the file, are written atomically
 * (temp file + rename) and back the original up once to `<file>.treeyard-backup`.
 * A file that can't be parsed is never written; the error says why.
 */
import { chmod, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { findNodeAtLocation, parse, parseTree, printParseErrorCode, type ParseError } from 'jsonc-parser';
import { parse as parseToml } from 'smol-toml';
import { paths } from './paths.js';
import { readJson, updateJson } from './fsutil.js';

/** The name Treeyard is registered under in every agent. */
export const SERVER_NAME = 'treeyard';

export type Os = 'linux' | 'darwin';

/** Environment variables that move agent config folders. */
const VARS = ['CLAUDE_CONFIG_DIR', 'GEMINI_CLI_HOME', 'CODEX_HOME', 'QWEN_HOME', 'COPILOT_HOME', 'CLINE_DIR', 'XDG_CONFIG_HOME', 'PATH'] as const;
type Var = (typeof VARS)[number];

/** Where to look: the OS, the home folder and the variables that move config folders. */
export interface Env {
  os: Os;
  home: string;
  vars: Partial<Record<Var, string>>;
}

export function currentEnv(): Env {
  const os: Os = process.platform === 'darwin' ? 'darwin' : 'linux';
  // A stand-in home with no variables, for tests and sandboxes: real agent configs stay untouched.
  if (process.env.TREEYARD_AGENTS_HOME) return { os, home: process.env.TREEYARD_AGENTS_HOME, vars: {} };
  const vars: Env['vars'] = {};
  for (const v of VARS) if (process.env[v]) vars[v] = process.env[v];
  return { os, home: process.env.HOME || homedir(), vars };
}

const dirVar = (e: Env, name: Var) => e.vars[name] || undefined;
const xdgConfig = (e: Env) => dirVar(e, 'XDG_CONFIG_HOME') ?? join(e.home, '.config');
/** The OS's per-user application settings folder. */
const appConfig = (e: Env) => (e.os === 'darwin' ? join(e.home, 'Library/Application Support') : xdgConfig(e));

function onPath(e: Env, program: string): boolean {
  for (const dir of (e.vars.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    try {
      if (statSync(join(dir, program)).isFile()) return true;
    } catch {}
  }
  return false;
}

/** How an agent starts the server: a program and its arguments. */
export interface ServerCommand {
  command: string;
  args: string[];
}

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/**
 * The command for this machine: the machine service's `current` version when it is installed,
 * so agents follow its updates, else this copy of Treeyard. Both run with this Node.
 */
export function detectCommand(): ServerCommand | null {
  const wrapper = process.env.TREEYARD_TY;
  if (wrapper && existsSync(wrapper)) return { command: wrapper, args: ['mcp'] };
  const service = join(paths.current(), 'node_modules', 'treeyard', 'dist', 'cli.js');
  if (existsSync(service)) return { command: process.execPath, args: [service, 'mcp'] };
  const own = join(PACKAGE_ROOT, 'dist', 'cli.js');
  if (!existsSync(own)) return null;
  return { command: process.execPath, args: [realpathSync(own), 'mcp'] };
}

/** The node binary or the Treeyard script no longer exists (Node upgraded, project moved). */
export function isStale(c: ServerCommand): boolean {
  return [c.command, ...c.args.filter((a) => a.endsWith('.js'))].some((p) => isAbsolute(p) && !existsSync(p));
}

export const sameCommand = (a: ServerCommand, b: ServerCommand) => a.command === b.command && a.args.length === b.args.length && a.args.every((x, i) => x === b.args[i]);

/** `command arg…`, quoted where needed, for display. */
export function displayCommand(c: ServerCommand): string {
  return [c.command, ...c.args].map((s) => (s === '' || /[\s"']/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s)).join(' ');
}

/** The usual `mcpServers` JSON for agents Treeyard doesn't know. */
export function snippet(c: ServerCommand): string {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: { command: c.command, args: c.args } } }, null, 2);
}

/** The shape of the `treeyard` entry an agent expects. */
type Shape =
  /** `{"command": "…", "args": []}` plus fixed extra fields. */
  | { kind: 'plain'; extra: Record<string, unknown> }
  /** opencode: `{"type": "local", "command": ["…", args…], "enabled": true}`. */
  | { kind: 'opencode' }
  /** Grok CLI: an element of an array, `{"id": "treeyard", "transport": "stdio", …}`. */
  | { kind: 'grok' };

type Format = { kind: 'json'; path: string[]; shape: Shape } | { kind: 'codex-toml' };

export interface Client {
  /** Stable id for the CLI and the UI (`claude-code`, `codex`…). */
  id: string;
  /** Product name shown to people. */
  name: string;
  config: (e: Env) => string;
  /** Folders (or files) that exist once the agent is installed or was used. */
  markers: (e: Env) => string[];
  /** Programs on PATH that mean the agent is installed. */
  programs: string[];
  format: Format;
}

const plain = (path: string[], extra: Record<string, unknown> = {}): Format => ({ kind: 'json', path, shape: { kind: 'plain', extra } });
const STDIO = { type: 'stdio' };
const codexHome = (e: Env) => dirVar(e, 'CODEX_HOME') ?? join(e.home, '.codex');
const geminiDir = (e: Env) => join(dirVar(e, 'GEMINI_CLI_HOME') ?? e.home, '.gemini');
const qwenDir = (e: Env) => dirVar(e, 'QWEN_HOME') ?? join(e.home, '.qwen');
const copilotHome = (e: Env) => dirVar(e, 'COPILOT_HOME') ?? join(e.home, '.copilot');
const clineDir = (e: Env) => dirVar(e, 'CLINE_DIR') ?? join(e.home, '.cline');
const zedDir = (e: Env) => (e.os === 'darwin' ? join(e.home, '.config/zed') : join(xdgConfig(e), 'zed'));

/** Every supported agent, in display order. Paths and shapes follow each agent's docs. */
export const CLIENTS: Client[] = [
  // User scope lives in ~/.claude.json ($CLAUDE_CONFIG_DIR/.claude.json when that is set).
  {
    id: 'claude-code',
    name: 'Claude Code',
    config: (e) => join(dirVar(e, 'CLAUDE_CONFIG_DIR') ?? e.home, '.claude.json'),
    markers: (e) => [join(e.home, '.claude'), join(e.home, '.claude.json')],
    programs: ['claude'],
    format: plain(['mcpServers'], { type: 'stdio', env: {} }),
  },
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    config: (e) => join(appConfig(e), 'Claude/claude_desktop_config.json'),
    markers: (e) => [join(appConfig(e), 'Claude')],
    programs: [],
    format: plain(['mcpServers']),
  },
  {
    id: 'codex',
    name: 'Codex',
    config: (e) => join(codexHome(e), 'config.toml'),
    markers: (e) => [codexHome(e)],
    programs: ['codex'],
    format: { kind: 'codex-toml' },
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    config: (e) => join(geminiDir(e), 'settings.json'),
    markers: (e) => [geminiDir(e)],
    programs: ['gemini'],
    format: plain(['mcpServers']),
  },
  {
    id: 'cursor',
    name: 'Cursor',
    config: (e) => join(e.home, '.cursor/mcp.json'),
    markers: (e) => [join(e.home, '.cursor')],
    programs: ['cursor'],
    format: plain(['mcpServers'], STDIO),
  },
  {
    id: 'vscode',
    name: 'VS Code',
    config: (e) => join(appConfig(e), 'Code/User/mcp.json'),
    markers: (e) => [join(appConfig(e), 'Code/User')],
    programs: ['code'],
    format: plain(['servers'], STDIO),
  },
  {
    id: 'vscode-insiders',
    name: 'VS Code Insiders',
    config: (e) => join(appConfig(e), 'Code - Insiders/User/mcp.json'),
    markers: (e) => [join(appConfig(e), 'Code - Insiders/User')],
    programs: ['code-insiders'],
    format: plain(['servers'], STDIO),
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    config: (e) => join(copilotHome(e), 'mcp-config.json'),
    markers: (e) => [copilotHome(e)],
    programs: ['copilot'],
    format: plain(['mcpServers'], { type: 'local', tools: ['*'] }),
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    config: (e) => join(e.home, '.codeium/windsurf/mcp_config.json'),
    markers: (e) => [join(e.home, '.codeium/windsurf')],
    programs: ['windsurf'],
    format: plain(['mcpServers']),
  },
  {
    id: 'zed',
    name: 'Zed',
    config: (e) => join(zedDir(e), 'settings.json'),
    markers: (e) => [zedDir(e)],
    programs: ['zed', 'zeditor'],
    format: plain(['context_servers']),
  },
  {
    id: 'opencode',
    name: 'opencode',
    config: (e) => {
      const dir = join(xdgConfig(e), 'opencode');
      return existsSync(join(dir, 'opencode.jsonc')) && !existsSync(join(dir, 'opencode.json')) ? join(dir, 'opencode.jsonc') : join(dir, 'opencode.json');
    },
    markers: (e) => [join(xdgConfig(e), 'opencode')],
    programs: ['opencode'],
    format: { kind: 'json', path: ['mcp'], shape: { kind: 'opencode' } },
  },
  {
    id: 'grok',
    name: 'Grok CLI',
    config: (e) => join(e.home, '.grok/user-settings.json'),
    markers: (e) => [join(e.home, '.grok')],
    programs: ['grok'],
    format: { kind: 'json', path: ['mcp', 'servers'], shape: { kind: 'grok' } },
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    config: (e) => join(qwenDir(e), 'settings.json'),
    markers: (e) => [qwenDir(e)],
    programs: ['qwen'],
    format: plain(['mcpServers']),
  },
  {
    id: 'cline',
    name: 'Cline',
    config: (e) => join(clineDir(e), 'data/settings/cline_mcp_settings.json'),
    markers: (e) => [clineDir(e)],
    programs: ['cline'],
    format: plain(['mcpServers'], { type: 'stdio', disabled: false, autoApprove: [] }),
  },
  {
    id: 'kiro',
    name: 'Kiro',
    config: (e) => join(e.home, '.kiro/settings/mcp.json'),
    markers: (e) => [join(e.home, '.kiro')],
    programs: ['kiro', 'kiro-cli'],
    format: plain(['mcpServers'], { disabled: false }),
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    config: (e) => join(e.home, '.lmstudio/mcp.json'),
    markers: (e) => [join(e.home, '.lmstudio')],
    programs: ['lms'],
    format: plain(['mcpServers']),
  },
];

const CLAUDE_PROFILE = 'claude-code@';
const expandHome = (path: string, home: string) => (path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path);

/**
 * Claude Code in one more config folder (a CLAUDE_CONFIG_DIR profile), as its own agent:
 * people with several profiles start each with a different CLAUDE_CONFIG_DIR.
 */
function claudeProfile(id: string): Client {
  const dir = id.slice(CLAUDE_PROFILE.length);
  return {
    id,
    name: `Claude Code (${dir})`,
    config: (e) => join(expandHome(dir, e.home), '.claude.json'),
    markers: (e) => [expandHome(dir, e.home)],
    programs: [],
    format: plain(['mcpServers'], { type: 'stdio', env: {} }),
  };
}

export const client = (id: string): Client | undefined => (id.startsWith(CLAUDE_PROFILE) && id.length > CLAUDE_PROFILE.length ? claudeProfile(id) : CLIENTS.find((c) => c.id === id));

/** CLAUDE_CONFIG_DIR of this user's running processes (Linux), so profiles started by direnv, aliases or other apps are found. */
async function runningClaudeDirs(): Promise<string[]> {
  if (process.platform !== 'linux') return [];
  const uid = process.getuid?.();
  const out = new Set<string>();
  for (const pid of await readdir('/proc').catch(() => [] as string[])) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      if (uid !== undefined && (await stat(`/proc/${pid}`)).uid !== uid) continue;
      const env = await readFile(`/proc/${pid}/environ`, 'latin1');
      const v = env.split('\0').find((x) => x.startsWith('CLAUDE_CONFIG_DIR='));
      if (v) out.add(v.slice('CLAUDE_CONFIG_DIR='.length));
    } catch {}
  }
  return [...out];
}

/**
 * Claude Code config folders besides the one `claude-code` stands for: the default (~) when
 * CLAUDE_CONFIG_DIR moves it, folders seen in this or a running process, and ones seen before.
 */
export async function claudeProfiles(e: Env = currentEnv()): Promise<Client[]> {
  const sandbox = !!process.env.TREEYARD_AGENTS_HOME;
  const prefs = await readPrefs();
  const seen = [...(prefs.claudeDirs ?? []), ...(e.vars.CLAUDE_CONFIG_DIR ? [e.vars.CLAUDE_CONFIG_DIR] : []), ...(sandbox ? [] : await runningClaudeDirs())];
  const found = [...new Set(seen.filter((d) => isAbsolute(expandHome(d, e.home))).map((d) => tilde(expandHome(d, e.home).replace(/\/+$/, ''), e.home)))].filter((d) =>
    existsSync(expandHome(d, e.home)),
  );
  const fresh = found.filter((d) => !(prefs.claudeDirs ?? []).includes(d));
  if (fresh.length) await updateJson<AgentPrefs>(prefsFile(), { registered: [], suggested: [] }, (p) => ({ ...p, claudeDirs: [...new Set([...(p.claudeDirs ?? []), ...fresh])] }));
  const base = dirname(client('claude-code')!.config(e));
  const dirs = e.vars.CLAUDE_CONFIG_DIR ? ['~', ...found] : found;
  return [...new Set(dirs)].filter((d) => expandHome(d, e.home) !== base).map((d) => claudeProfile(CLAUDE_PROFILE + d));
}

/** Every agent Treeyard knows on this computer, Claude Code profiles included. */
export async function clients(e: Env = currentEnv()): Promise<Client[]> {
  const profiles = await claudeProfiles(e);
  const at = CLIENTS.findIndex((c) => c.id === 'claude-code') + 1;
  return [...CLIENTS.slice(0, at), ...profiles, ...CLIENTS.slice(at)];
}

export function isInstalled(c: Client, e: Env): boolean {
  return c.markers(e).some((p) => existsSync(p)) || c.programs.some((p) => onPath(e, p));
}

export type Registration = { kind: 'none' } | { kind: 'registered'; command: ServerCommand } | { kind: 'unreadable'; message: string };

export interface Status {
  client: Client;
  installed: boolean;
  config: string;
  registration: Registration;
}

/** What a register or unregister call did. */
export type Change = 'added' | 'updated' | 'removed' | 'unchanged';

export class AgentConfigError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
  }
}

async function read(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new AgentConfigError(path, (e as Error).message);
  }
}

/** The status of one agent (reads its configuration file only when it exists). */
export async function status(c: Client, e: Env): Promise<Status> {
  const config = c.config(e);
  let registration: Registration;
  try {
    const text = await read(config);
    const command = text === null ? null : lookup(c, text);
    registration = command ? { kind: 'registered', command } : { kind: 'none' };
  } catch (err) {
    registration = { kind: 'unreadable', message: err instanceof AgentConfigError ? err.message.slice(config.length + 2) : (err as Error).message };
  }
  return { client: c, installed: isInstalled(c, e) || registration.kind === 'registered', config, registration };
}

export async function statuses(e: Env = currentEnv()): Promise<Status[]> {
  return Promise.all((await clients(e)).map((c) => status(c, e)));
}

/** Registers (or updates) Treeyard in one agent's configuration. */
export async function register(c: Client, e: Env, command: ServerCommand): Promise<Change> {
  const path = c.config(e);
  const text = await read(path);
  const old = text ?? '';
  let next: string;
  try {
    next = c.format.kind === 'json' ? jsonSet(old, c.format.path, c.format.shape, command) : codexSet(old, command);
  } catch (err) {
    throw new AgentConfigError(path, (err as Error).message);
  }
  if (next === old) return 'unchanged';
  const was = text !== null && lookup(c, old) !== null;
  await write(path, next, text !== null);
  return was ? 'updated' : 'added';
}

/** Removes Treeyard from one agent's configuration; everything else stays. */
export async function unregister(c: Client, e: Env): Promise<Change> {
  const path = c.config(e);
  const text = await read(path);
  if (text === null) return 'unchanged';
  let next: string | null;
  try {
    next = c.format.kind === 'json' ? jsonRemove(text, c.format.path, c.format.shape) : codexRemove(text);
  } catch (err) {
    throw new AgentConfigError(path, (err as Error).message);
  }
  if (next === null) return 'unchanged';
  await write(path, next, true);
  return 'removed';
}

/**
 * Points registrations whose server no longer exists (Node upgraded, a project moved) at
 * `command`. Only the given agents are read; returns those it updated.
 */
export async function repairStale(e: Env, ids: string[], command: ServerCommand): Promise<Client[]> {
  const fixed: Client[] = [];
  for (const id of ids) {
    const c = client(id);
    if (!c) continue;
    const s = await status(c, e);
    if (s.registration.kind !== 'registered' || sameCommand(s.registration.command, command) || !isStale(s.registration.command)) continue;
    if (await register(c, e, command).then(() => true, () => false)) fixed.push(c);
  }
  return fixed;
}

function lookup(c: Client, text: string): ServerCommand | null {
  return c.format.kind === 'json' ? jsonGet(text, c.format.path, c.format.shape) : codexGet(text);
}

/** The backup Treeyard makes before it first changes a file. */
export const backupPath = (path: string) => `${path}.treeyard-backup`;

/** Writes atomically (temp file in the same folder, then rename), keeping the file's mode; a symlinked config is written through. */
async function write(path: string, text: string, existed: boolean): Promise<void> {
  try {
    const target = (await lstat(path).catch(() => null))?.isSymbolicLink() ? await realpath(path) : path;
    await mkdir(dirname(target), { recursive: true });
    const mode = existed ? (await stat(target)).mode & 0o7777 : undefined;
    if (existed && !existsSync(backupPath(target))) await copyFile(target, backupPath(target));
    const tmp = `${target}.treeyard-${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, text, { flag: 'wx' });
      if (mode !== undefined) await chmod(tmp, mode);
      await rename(tmp, target);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  } catch (err) {
    throw new AgentConfigError(path, (err as Error).message);
  }
}

// ---------- JSON with comments ----------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function jsonLoad(text: string): Obj {
  if (!text.trim()) return {};
  const errors: ParseError[] = [];
  const v = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length) {
    const at = text.slice(0, errors[0].offset).split('\n').length;
    throw new Error(`line ${at}: ${printParseErrorCode(errors[0].error)}`);
  }
  if (!isObj(v)) throw new Error('the file is not a JSON object');
  return v;
}

/** The container at `path`: undefined when missing, an error when it is the wrong type. */
function jsonContainer(doc: Obj, path: string[], array: boolean): Obj | unknown[] | undefined {
  let cur: unknown = doc;
  for (let i = 0; i < path.length; i++) {
    if (!isObj(cur)) throw new Error(`${path.slice(0, i).join('.')} is not an object`);
    cur = cur[path[i]];
    if (cur === undefined) return undefined;
  }
  if (array ? !Array.isArray(cur) : !isObj(cur)) throw new Error(`${path.join('.')} is not ${array ? 'an array' : 'an object'}`);
  return cur as Obj | unknown[];
}

function jsonCurrent(text: string, path: string[], shape: Shape): { entry: Obj; index?: number } | null {
  const doc = jsonLoad(text);
  if (shape.kind === 'grok') {
    const list = jsonContainer(doc, path, true) as unknown[] | undefined;
    const index = list?.findIndex((x) => isObj(x) && x.id === SERVER_NAME) ?? -1;
    return index >= 0 ? { entry: list![index] as Obj, index } : null;
  }
  const servers = jsonContainer(doc, path, false) as Obj | undefined;
  const entry = servers?.[SERVER_NAME];
  if (entry === undefined) return null;
  if (!isObj(entry)) throw new Error(`${[...path, SERVER_NAME].join('.')} is not an object`);
  return { entry };
}

const jsonStrings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function jsonGet(text: string, path: string[], shape: Shape): ServerCommand | null {
  const cur = jsonCurrent(text, path, shape);
  if (!cur) return null;
  if (shape.kind === 'opencode') {
    const [command = '', ...args] = jsonStrings(cur.entry.command);
    return { command, args };
  }
  return { command: typeof cur.entry.command === 'string' ? cur.entry.command : '', args: jsonStrings(cur.entry.args) };
}

function jsonEntry(shape: Shape, c: ServerCommand): Obj {
  if (shape.kind === 'opencode') return { type: 'local', command: [c.command, ...c.args], enabled: true };
  if (shape.kind === 'grok') return { id: SERVER_NAME, label: 'Treeyard', enabled: true, transport: 'stdio', command: c.command, args: c.args, env: {} };
  const { type, ...rest } = shape.extra;
  return { ...(type === undefined ? {} : { type }), command: c.command, args: c.args, ...rest };
}

/** The indentation unit of the file: a tab, or the smallest run of spaces that starts a line. */
function jsonUnit(text: string): string {
  const indents = [...text.matchAll(/\n([ \t]+)\S/g)].map((m) => m[1]);
  if (indents.some((i) => i.startsWith('\t'))) return '\t';
  const n = Math.min(...indents.map((i) => i.length).filter((x) => x > 0));
  return ' '.repeat(Number.isFinite(n) ? n : 2);
}

/** The leading whitespace of the line holding `offset`. */
const lineIndent = (text: string, offset: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', offset - 1) + 1))![0];

/** `value` as JSON, its lines after the first indented to sit at `indent`. */
const render = (value: unknown, indent: string, unit: string, eol: string) => JSON.stringify(value, null, unit).split('\n').join(eol + indent);

const splice = (text: string, from: number, to: number, insert: string) => text.slice(0, from) + insert + text.slice(to);

/**
 * Sets `path` to `value` (a missing last array index appends), changing only the text of that value
 * or of the inserted member, so every other line, comment and layout stays as it was.
 */
function jsonPut(text: string, path: (string | number)[], value: unknown): string {
  const unit = jsonUnit(text);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const root = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  if (!root) throw new Error('the file is not a JSON object');
  const existing = findNodeAtLocation(root, path);
  if (existing) return splice(text, existing.offset, existing.offset + existing.length, render(value, lineIndent(text, existing.offset), unit, eol));
  // The deepest container that exists, and what goes into it.
  let depth = path.length - 1;
  let parent = findNodeAtLocation(root, path.slice(0, depth));
  while (!parent) parent = findNodeAtLocation(root, path.slice(0, --depth));
  let inner: unknown = value;
  for (let i = path.length - 1; i > depth; i--) inner = { [path[i] as string]: inner };
  const seg = path[depth];
  if (parent.type !== (typeof seg === 'number' ? 'array' : 'object')) throw new Error(`${path.slice(0, depth).join('.') || 'the file'} is not ${typeof seg === 'number' ? 'an array' : 'an object'}`);
  const outer = lineIndent(text, parent.offset);
  const indent = outer + unit;
  const name = typeof seg === 'number' ? '' : `${JSON.stringify(seg)}: `;
  const member = name + render(inner, indent, unit, eol);
  const kids = parent.children ?? [];
  if (kids.length) {
    const last = kids[kids.length - 1];
    const lastEnd = last.offset + last.length;
    if (!text.slice(parent.offset, lastEnd).includes('\n')) return splice(text, lastEnd, lastEnd, `, ${name}${JSON.stringify(inner, null, 1).replace(/\n\s*/g, ' ')}`);
    return splice(text, lastEnd, lastEnd, `,${eol}${lineIndent(text, last.offset)}${member}`);
  }
  const close = parent.offset + parent.length - 1;
  return splice(text, parent.offset + 1, close, `${eol}${indent}${member}${eol}${outer}`);
}

/** Removes the member or element at `path`, with its separator, leaving the rest as it was. */
function jsonDelete(text: string, path: (string | number)[]): string {
  const root = parseTree(text, [], { allowTrailingComma: true, disallowComments: false })!;
  let node = findNodeAtLocation(root, path)!;
  if (node.parent?.type === 'property') node = node.parent;
  const siblings = node.parent!.children!;
  const i = siblings.indexOf(node);
  if (i > 0) return splice(text, siblings[i - 1].offset + siblings[i - 1].length, node.offset + node.length, '');
  if (siblings.length > 1) return splice(text, node.offset, siblings[1].offset, '');
  const container = node.parent!;
  return splice(text, container.offset + 1, container.offset + container.length - 1, '');
}

function jsonSet(text: string, path: string[], shape: Shape, c: ServerCommand): string {
  const cur = jsonCurrent(text, path, shape);
  const ours = jsonEntry(shape, c);
  // Keep fields the user added (env, timeouts…) and their order; ours win, except that
  // empty defaults (env: {}, autoApprove: []) never replace what the user put there.
  const merged: Obj = cur ? { ...cur.entry } : ours;
  if (cur)
    for (const [k, v] of Object.entries(ours)) {
      const emptyDefault = (Array.isArray(v) && !v.length && k !== 'args') || (isObj(v) && !Object.keys(v).length);
      if (!emptyDefault || !(k in merged)) merged[k] = v;
    }
  if (cur && JSON.stringify(merged) === JSON.stringify(cur.entry)) return text;
  const base = text.trim() ? text : '{}\n';
  if (shape.kind === 'grok') {
    const list = jsonContainer(jsonLoad(base), path, true);
    if (!list) return jsonPut(base, path, [merged]);
    return jsonPut(base, [...path, cur?.index ?? (list as unknown[]).length], merged);
  }
  return jsonPut(base, [...path, SERVER_NAME], merged);
}

function jsonRemove(text: string, path: string[], shape: Shape): string | null {
  const cur = jsonCurrent(text, path, shape);
  if (!cur) return null;
  return jsonDelete(text, shape.kind === 'grok' ? [...path, cur.index!] : [...path, SERVER_NAME]);
}


// ---------- Codex config.toml ----------

const HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:treeyard|"treeyard"|'treeyard')\s*\]\s*(?:#.*)?$/;
const ANY_HEADER = /^\s*\[/;

function tomlLoad(text: string): Obj {
  try {
    return parseToml(text) as Obj;
  } catch (e) {
    throw new Error((e as Error).message.split('\n')[0]);
  }
}

function tomlServers(doc: Obj): Obj | undefined {
  const s = doc.mcp_servers;
  if (s === undefined) return undefined;
  if (!isObj(s)) throw new Error('mcp_servers is not a table');
  return s;
}

function codexGet(text: string): ServerCommand | null {
  const e = tomlServers(tomlLoad(text))?.[SERVER_NAME];
  if (!isObj(e)) return null;
  return { command: typeof e.command === 'string' ? e.command : '', args: Array.isArray(e.args) ? e.args.filter((x): x is string => typeof x === 'string') : [] };
}

/** The lines of the `[mcp_servers.treeyard]` table: [header, end) or null. */
function codexSection(lines: string[]): [number, number] | null {
  const start = lines.findIndex((l) => HEADER.test(l));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !ANY_HEADER.test(lines[end])) end++;
  while (end > start + 1 && !lines[end - 1].trim()) end--;
  return [start, end];
}

const tomlStr = (s: string) => JSON.stringify(s);
const codexBody = (c: ServerCommand) => [`command = ${tomlStr(c.command)}`, `args = [${c.args.map(tomlStr).join(', ')}]`];

function codexSet(text: string, c: ServerCommand): string {
  const doc = tomlLoad(text);
  const existing = codexGet(text);
  if (existing && sameCommand(existing, c)) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const at = codexSection(lines);
  let next: string;
  if (at) {
    const [start, end] = at;
    const kept: string[] = [];
    for (let i = start + 1; i < end; i++) {
      const key = /^\s*(command|args)\s*=/.exec(lines[i])?.[1];
      if (!key) {
        kept.push(lines[i]);
        continue;
      }
      // Skip a multi-line args array up to its closing bracket.
      if (key === 'args' && !/\]\s*(#.*)?$/.test(lines[i])) while (i + 1 < end && !/\]\s*(#.*)?$/.test(lines[++i]));
    }
    next = [...lines.slice(0, start + 1), ...codexBody(c), ...kept, ...lines.slice(end)].join(eol);
  } else {
    if (tomlServers(doc)?.[SERVER_NAME] !== undefined) throw new Error('mcp_servers.treeyard is written inline; change it by hand');
    if (/^\s*mcp_servers\s*=/m.test(text)) throw new Error('mcp_servers is an inline table; add treeyard to it by hand');
    const trimmed = text.replace(/\s+$/, '');
    next = `${trimmed}${trimmed ? eol + eol : ''}[mcp_servers.treeyard]${eol}${codexBody(c).join(eol)}${eol}`;
  }
  const check = codexGet(next);
  if (!check || !sameCommand(check, c)) throw new Error('could not update mcp_servers.treeyard safely; change it by hand');
  return next;
}

function codexRemove(text: string): string | null {
  if (!codexGet(text) && tomlServers(tomlLoad(text))?.[SERVER_NAME] === undefined) return null;
  const lines = text.split(/\r?\n/);
  const at = codexSection(lines);
  if (!at) throw new Error('mcp_servers.treeyard is written inline; remove it by hand');
  let [start] = at;
  let end = at[1];
  while (end < lines.length && !lines[end].trim() && end < lines.length - 1) end++;
  if (start > 0 && !lines[start - 1].trim() && end >= lines.length - 1) start--;
  const next = [...lines.slice(0, start), ...lines.slice(end)].join(text.includes('\r\n') ? '\r\n' : '\n');
  if (codexGet(next)) throw new Error('could not remove mcp_servers.treeyard safely; remove it by hand');
  return next;
}


// ---------- bookkeeping ----------

export interface AgentPrefs {
  /** Agents Treeyard registered with (kept pointing at the server when it moves). */
  registered: string[];
  /** Agents already offered once in the UI. */
  suggested: string[];
  /** Claude Code config folders (CLAUDE_CONFIG_DIR) seen on this computer, `~/…` when in the home folder. */
  claudeDirs?: string[];
}

const prefsFile = () => join(paths.home(), 'agents.json');

export async function readPrefs(): Promise<AgentPrefs> {
  return { registered: [], suggested: [], ...(await readJson<Partial<AgentPrefs>>(prefsFile(), {})) };
}

/** Records agents as offered and (some of them) as registered or removed. */
export async function remember(opts: { offered?: string[]; registered?: string[]; removed?: string[] }): Promise<AgentPrefs> {
  return updateJson<AgentPrefs>(prefsFile(), { registered: [], suggested: [] }, (p) => {
    const add = (list: string[], ids: string[] = []) => [...new Set([...list, ...ids])];
    return {
      ...p,
      registered: add(p.registered ?? [], opts.registered).filter((id) => !opts.removed?.includes(id)),
      suggested: add(add(p.suggested ?? [], opts.offered), opts.registered),
    };
  });
}

/** Installed agents without Treeyard that were never offered. */
export async function suggestions(e: Env = currentEnv()): Promise<Client[]> {
  const prefs = await readPrefs();
  const out: Client[] = [];
  for (const c of await clients(e)) {
    if (prefs.suggested.includes(c.id) || prefs.registered.includes(c.id) || !isInstalled(c, e)) continue;
    if ((await status(c, e)).registration.kind === 'none') out.push(c);
  }
  return out;
}

/** "Codex", "Codex and Cursor", "Claude Code, Codex and Cursor". */
export function names(clients: Client[]): string {
  const n = clients.map((c) => c.name);
  return n.length <= 1 ? (n[0] ?? '') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

/** The UI and CLI state of one agent. */
export type RowState = 'not-set-up' | 'ready' | 'other-copy' | 'moved' | 'unreadable';

export function rowState(s: Status, current: ServerCommand | null): { state: RowState; detail: string } {
  const r = s.registration;
  if (r.kind === 'none') return { state: 'not-set-up', detail: 'Not set up' };
  if (r.kind === 'unreadable') return { state: 'unreadable', detail: `Can't read its settings (${r.message}); fix or remove the file, then try again` };
  if (current && sameCommand(r.command, current)) return { state: 'ready', detail: 'Can use Treeyard' };
  if (isStale(r.command)) return { state: 'moved', detail: 'Set up, but Treeyard or Node has moved since; update it' };
  return { state: 'other-copy', detail: 'Set up with another copy of Treeyard' };
}

export const pending = (state: RowState) => state === 'not-set-up' || state === 'other-copy' || state === 'moved';

/** `~/…` for paths in the home folder. */
export function tilde(path: string, home = currentEnv().home): string {
  return path.startsWith(home + '/') ? `~/${path.slice(home.length + 1)}` : path;
}
