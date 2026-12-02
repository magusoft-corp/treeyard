#!/usr/bin/env node
// Many processes reserve port blocks at once, for several rounds; every slot must be unique.
// Usage: node scripts/lock-stress.mjs [rounds] [processes]
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rounds = Number(process.argv[2] ?? 10);
const procs = Number(process.argv[3] ?? 30);
const registry = fileURLToPath(new URL('../dist/core/registry.js', import.meta.url));
const child = `
  import { reserveWorkspace } from ${JSON.stringify(registry)};
  const k = process.argv[1];
  const w = await reserveWorkspace({ project: 'p', projectRoot: '/x', key: k, title: k, path: '/x/' + k, createdAt: '', lastActivity: '', status: 'ready', root: {}, repos: [], runtimes: {}, optional: [], cache: true, portOverrides: {}, generated: [], images: {} }, true);
  console.log(w.slot);`;

let failed = false;
for (let r = 1; r <= rounds; r++) {
  const home = mkdtempSync(join(tmpdir(), 'ty-lock-'));
  const outs = await Promise.all(
    Array.from(
      { length: procs },
      (_, i) =>
        new Promise((resolve) => {
          const c = spawn(process.execPath, ['--input-type=module', '-e', child, `K-${i}`], { env: { ...process.env, TREEYARD_HOME: home } });
          let out = '';
          c.stdout.on('data', (d) => (out += d));
          c.stderr.on('data', (d) => (out += d));
          c.on('close', (code) => resolve(code === 0 ? out.trim() : `error: ${out.trim()}`));
        }),
    ),
  );
  const unique = new Set(outs).size;
  const ok = unique === procs && outs.every((o) => /^\d+$/.test(o));
  console.log(`round ${r}: ${unique} unique slots of ${procs}${ok ? '' : `  ✕ ${outs.join(' | ')}`}`);
  failed ||= !ok;
}
process.exit(failed ? 1 : 0);
