import { diffLines, type DiffLine } from './trust.js';

/**
 * Config migrations: text rewrites of treeyard.config.ts that this version knows how to make, so an update can
 * show (and `ty migrate` apply) the exact change instead of asking people to edit by hand.
 */
export interface Migration {
  id: string;
  /** What changes, for the update card and `ty migrate`. */
  describe: string;
  /** Returns the rewritten text, or null when the config doesn't need this migration. */
  apply: (text: string) => string | null;
}

/** The text of a top-level property of the object passed to defineConfig (or exported), with its span. */
interface Prop {
  key: string;
  start: number;
  end: number;
  value: string;
}

/** Scans the config's top-level object literal, skipping strings, comments and nested brackets. */
export function topLevelProps(text: string): { props: Prop[]; open: number; close: number } | null {
  const m = /defineConfig\s*\(\s*\{|export\s+default\s*\{/.exec(text);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const props: Prop[] = [];
  let i = open + 1;
  let depth = 0;
  let propStart = -1;
  let key = '';
  let valueStart = -1;
  const finish = (end: number) => {
    if (key && valueStart >= 0) props.push({ key, start: propStart, end, value: text.slice(valueStart, end).trim().replace(/,\s*$/, '') });
    key = '';
    valueStart = -1;
    propStart = -1;
  };
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      i = text.indexOf('\n', i);
      if (i < 0) return null;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
      if (i <= 0) return null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      for (i++; i < text.length && text[i] !== q; i++) if (text[i] === '\\') i++;
      continue;
    }
    if (depth === 0 && key === '' && /[A-Za-z_$]/.test(ch)) {
      const km = /^([A-Za-z_$][\w$]*)\s*:/.exec(text.slice(i));
      if (km) {
        propStart = i;
        key = km[1];
        valueStart = i + km[0].length;
        i += km[0].length - 1;
        continue;
      }
    }
    if ('{[('.includes(ch)) depth++;
    else if ('}])'.includes(ch)) {
      if (depth === 0) {
        finish(i);
        return { props, open, close: i };
      }
      depth--;
    } else if (ch === ',' && depth === 0) {
      finish(i + 1);
    }
  }
  return null;
}

function removeProp(text: string, p: Prop): string {
  let end = p.end;
  while (end < text.length && /[ \t]/.test(text[end])) end++;
  if (text[end] === '\n') end++;
  let start = p.start;
  while (start > 0 && /[ \t]/.test(text[start - 1])) start--;
  return text.slice(0, start) + text.slice(end);
}

export const MIGRATIONS: Migration[] = [
  {
    id: 'commands-from-test-and-seed',
    describe: 'Top-level `test` and `seed` move into `commands`, where they keep their meaning (`ty test`, seeding on create).',
    apply(text) {
      const parsed = topLevelProps(text);
      if (!parsed) return null;
      const moved = parsed.props.filter((p) => p.key === 'test' || p.key === 'seed');
      if (!moved.length) return null;
      const existing = parsed.props.find((p) => p.key === 'commands');
      if (existing && moved.some((m) => new RegExp(`(^|[\\s{,])${m.key}\\s*:`).test(existing.value))) return null;
      const indent = /\n([ \t]*)\S/.exec(text.slice(parsed.open))?.[1] ?? '  ';
      const entries = moved.map((m) => `${indent}${indent}${m.key}: ${m.value.replace(/\n/g, `\n${indent}`)},`).join('\n');
      let out = text;
      for (const m of [...moved].sort((a, b) => b.start - a.start)) out = removeProp(out, m);
      const again = topLevelProps(out)!;
      const cmd = again.props.find((p) => p.key === 'commands');
      if (cmd) {
        const brace = out.indexOf('{', cmd.start + 'commands'.length);
        return `${out.slice(0, brace + 1)}\n${entries}${out.slice(brace + 1)}`;
      }
      let at = again.close;
      while (at > 0 && /\s/.test(out[at - 1])) at--;
      const needsComma = out[at - 1] !== ',' && out[at - 1] !== '{';
      return `${out.slice(0, at)}${needsComma ? ',' : ''}\n${indent}commands: {\n${entries}\n${indent}},${out.slice(at)}`;
    },
  },
];

export interface MigrationPlan {
  applied: Array<{ id: string; describe: string }>;
  text: string;
  diff: DiffLine[];
}

/** The migrations this version would apply to a config text, the result, and the diff. */
export function planMigrations(text: string): MigrationPlan {
  let out = text;
  const applied: MigrationPlan['applied'] = [];
  for (const m of MIGRATIONS) {
    const next = m.apply(out);
    if (next !== null && next !== out) {
      out = next;
      applied.push({ id: m.id, describe: m.describe });
    }
  }
  return { applied, text: out, diff: applied.length ? diffLines(text, out) : [] };
}
