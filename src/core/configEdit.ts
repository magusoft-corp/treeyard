import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { generateCode, parseModule, type ProxifiedModule } from 'magicast';
import { getDefaultExportOptions } from 'magicast/helpers';
import { ConfigError, evalConfig, type TreeyardConfig } from './config.js';
import { writeTextAtomic } from './fsutil.js';

/** One change to the config: set `value` at `path`, or remove the key when `value` is undefined. */
export interface ConfigOp {
  path: string[];
  value?: unknown;
}

export interface EditableConfig {
  file: string;
  /** Hash of the file text the values were read from; a save with another hash is stale. */
  hash: string;
  values: EditableValues;
  /** Why the file can't be edited here, when it can't. */
  readOnly: string | null;
}

export interface EditableValues {
  name: string;
  base: string;
  tracker: string;
  cache: boolean;
  workspaces: { dir: string; keyPattern: string };
  limits: { memoryPerStack: number | null; maxRunning: number | null; idleStopMinutes: number | null; cacheMaxAgeDays: number | null; cacheMaxGb: number | null };
  agent: string[];
  terminal: string[];
  compose: { files: string[]; mainProject: string; services: Record<string, { ports: Record<string, number>; http: string; memory: number | null; optional: string }> } | null;
  repos: Record<string, { path: string; base: string; services: string[] }>;
}

const LIMITS = ['memoryPerStack', 'maxRunning', 'idleStopMinutes', 'cacheMaxAgeDays', 'cacheMaxGb'] as const;

/** The values the editor shows, read from the loaded (evaluated) config. */
export function editableValues(c: TreeyardConfig): EditableValues {
  return {
    name: c.name,
    base: c.base ?? '',
    tracker: c.tracker ?? '',
    cache: c.cache ?? true,
    workspaces: { dir: c.workspaces?.dir ?? '', keyPattern: c.workspaces?.keyPattern ?? '' },
    limits: Object.fromEntries(LIMITS.map((k) => [k, c.limits?.[k] ?? null])) as EditableValues['limits'],
    agent: c.agent?.run ?? [],
    terminal: c.terminal?.run ?? [],
    compose: c.compose
      ? {
          files: c.compose.files ?? [],
          mainProject: c.compose.mainProject ?? '',
          services: Object.fromEntries(Object.entries(c.compose.services ?? {}).map(([n, s]) => [n, { ports: s.ports ?? {}, http: s.http ?? '', memory: s.memory ?? null, optional: s.optional ?? '' }])),
        }
      : null,
    repos: Object.fromEntries(Object.entries(c.repos ?? {}).map(([n, r]) => [n, { path: r.path, base: r.base ?? '', services: r.services ?? [] }])),
  };
}

const textHash = (t: string) => createHash('sha256').update(t).digest('hex');

/** Paths the editor may change; anything else in the file (commands, hooks, checks…) is left as written. */
export function editablePath(path: string[]): boolean {
  const [a, b, c, d, ...rest] = path;
  if (rest.length || path.some((x) => typeof x !== 'string' || !x)) return false;
  // Repo and service names that are Object.prototype members confuse the AST proxy (and plain objects).
  if (path.some((x) => x in Object.prototype)) return false;
  if (path.length === 1) return ['name', 'base', 'tracker', 'cache', 'compose', 'agent', 'terminal'].includes(a);
  if (a === 'workspaces') return path.length === 2 && ['dir', 'keyPattern'].includes(b);
  if (a === 'limits') return path.length === 2 && (LIMITS as readonly string[]).includes(b);
  if (a === 'agent' || a === 'terminal') return path.length === 2 && b === 'run';
  if (a === 'repos') return path.length === 2 || (path.length === 3 && ['path', 'base', 'services'].includes(c));
  if (a === 'compose' && path.length === 2) return ['files', 'mainProject'].includes(b);
  if (a === 'compose' && b === 'services') return path.length === 3 || (path.length === 4 && ['ports', 'http', 'memory', 'optional'].includes(d));
  return false;
}

type Node = { type: string; [k: string]: unknown };

/** Whether a node is plain data (strings, numbers, booleans, lists and objects of them), safe to replace. */
function plainData(n: Node | undefined): boolean {
  if (!n) return true;
  switch (n.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
      return true;
    case 'TemplateLiteral':
      return (n.expressions as unknown[]).length === 0;
    case 'UnaryExpression':
      return n.operator === '-' && (n.argument as Node).type === 'NumericLiteral';
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
      return plainData(n.expression as Node);
    case 'ArrayExpression':
      return (n.elements as Node[]).every((e) => e && plainData(e));
    case 'ObjectExpression':
      return (n.properties as Node[]).every((p) => isProp(p) && plainData(p.value as Node));
    default:
      return false;
  }
}

// Parsed properties are ObjectProperty; ones magicast adds are Property.
const isProp = (p: Node) => (p.type === 'ObjectProperty' || p.type === 'Property') && !p.computed;

function keyName(p: Node): string | null {
  const k = p.key as Node;
  if (p.computed) return null;
  if (k.type === 'Identifier') return k.name as string;
  if (k.type === 'StringLiteral') return k.value as string;
  return null;
}

/** The object literal at `path` in the config, created when missing; throws when the file builds it in code. */
function objectAt(root: Record<string, unknown>, path: string[], create: boolean): Record<string, unknown> | null {
  let o = root as Record<string, unknown> & { $type?: string; $ast?: Node };
  for (const [i, seg] of path.entries()) {
    const ast = o.$ast as Node;
    const props = ast.properties as Node[];
    if (props.some((p) => !isProp(p))) throw new ConfigError(`${path.slice(0, i).join('.') || 'The config'} is built with spreads, methods or computed keys; edit it in the file`);
    const has = props.some((p) => keyName(p) === seg);
    if (!has) {
      if (!create) return null;
      o[seg] = {};
    }
    const next = o[seg] as typeof o;
    if (!next || next.$type !== 'object') throw new ConfigError(`${path.slice(0, i + 1).join('.')} is computed in code; edit it in the file`);
    o = next;
  }
  const props = (o.$ast as Node).properties as Node[];
  if (props.some((p) => !isProp(p))) throw new ConfigError(`${path.join('.')} is built with spreads, methods or computed keys; edit it in the file`);
  return o;
}

function applyOp(mod: ProxifiedModule, op: ConfigOp): void {
  if (!editablePath(op.path)) throw new ConfigError(`${op.path.join('.')} can't be changed here; edit it in the file`);
  const root = getDefaultExportOptions(mod) as unknown as Record<string, unknown> & { $type?: string };
  if (root.$type !== 'object') throw new ConfigError('The config’s default export isn’t an object literal; edit it in the file');
  const parent = objectAt(root, op.path.slice(0, -1), op.value !== undefined);
  const leaf = op.path[op.path.length - 1];
  if (!parent) return;
  const prop = ((parent.$ast as Node).properties as Node[]).find((p) => keyName(p) === leaf);
  // A whole repo or service may go even when it holds code (checks, host commands); a value is replaced only when it is plain data.
  const whole = op.value === undefined && (op.path[0] === 'repos' || op.path[1] === 'services' || op.path.length === 1);
  if (prop && !whole && !plainData(prop.value as Node)) throw new ConfigError(`${op.path.join('.')} is computed in code; edit it in the file`);
  if (op.value === undefined) delete parent[leaf];
  else parent[leaf] = op.value;
}

/** Applies the changes to the config source, keeping everything else in it, comments included. */
export function editConfigText(text: string, ops: ConfigOp[]): string {
  let mod: ProxifiedModule;
  try {
    mod = parseModule(text);
  } catch (e) {
    throw new ConfigError(`The config doesn't parse: ${(e as Error).message.split('\n')[0]}`);
  }
  for (const op of ops) applyOp(mod, op);
  return generateCode(mod, { format: { quote: 'single', trailingComma: true, objectCurlySpacing: true } }).code.replace(/\n*$/, '\n');
}

/** Why the editor can't change this config at all, or null. */
function readOnlyReason(text: string): string | null {
  try {
    const root = getDefaultExportOptions(parseModule(text)) as unknown as { $type?: string };
    return root.$type === 'object' ? null : 'The default export isn’t an object literal';
  } catch (e) {
    return (e as Error).message.split('\n')[0];
  }
}

export async function readEditable(file: string, config: TreeyardConfig): Promise<EditableConfig> {
  const text = await readFile(file, 'utf8');
  return { file, hash: textHash(text), values: editableValues(config), readOnly: readOnlyReason(text) };
}

/**
 * Saves changes to the config file: refuses a stale hash, checks the edited file loads and validates,
 * then replaces the file in one rename.
 */
export async function saveConfig(file: string, hash: string, ops: ConfigOp[], o: { canRename: boolean }): Promise<{ hash: string; config: TreeyardConfig }> {
  const st = await lstat(file);
  if (st.isSymbolicLink()) throw new ConfigError(`${file} is a symbolic link; edit the file it points to`);
  const text = await readFile(file, 'utf8');
  if (textHash(text) !== hash) throw Object.assign(new ConfigError('The config file changed since it was opened; reload and try again'), { status: 409 });
  const next = editConfigText(text, ops);
  const config = await evalConfig(next, file);
  if (ops.some((x) => x.path[0] === 'name' && x.path.length === 1) && !o.canRename) throw new ConfigError('The project has workspaces, whose stacks and folders carry its name; remove them before renaming the project');
  await writeTextAtomic(file, next, { mode: st.mode & 0o777 });
  return { hash: textHash(next), config };
}
