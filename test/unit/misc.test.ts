import { describe, expect, it } from 'vitest';
import { branchError, normalizeBranch, versionAtLeast } from '../../src/core/git.js';
import { defaultBranch, normalizeKey, slugify, summarizeTests } from '../../src/core/project.js';
import { renderTemplate } from '../../src/core/templates.js';
import { diffLines, trustHash } from '../../src/core/trust.js';
import { baseImages, imageTag } from '../../src/core/images.js';
import { quote, run } from '../../src/core/exec.js';

describe('keys and branches', () => {
  it('pulls the ticket key out of URLs and branch names', () => {
    expect(normalizeKey('https://tracker.example.com/browse/shop-160')).toBe('SHOP-160');
    expect(normalizeKey('feature/SHOP-12-retry')).toBe('SHOP-12');
    expect(normalizeKey('shop-7')).toBe('SHOP-7');
    expect(normalizeKey('spike-login')).toBe('spike-login');
  });

  it('builds default branch names from the key and title', () => {
    expect(defaultBranch('SHOP-1', 'Round order totals correctly in checkout!')).toBe('feature/SHOP-1-round-order-totals-correctly');
    expect(defaultBranch('SHOP-1')).toBe('feature/SHOP-1');
    expect(slugify('  ')).toBe('');
  });

  it('checks branch names the way git does', () => {
    expect(branchError('feature/x')).toBe('');
    expect(branchError('')).toMatch(/Enter/);
    expect(branchError('a b')).toMatch(/spaces/);
    for (const b of ['a..b', '/a', 'a/', 'a.lock', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[', 'a\\b', 'a@{1}', '@', 'a//b', 'a/.b']) expect(branchError(b)).toMatch(/isn’t a valid/);
    expect(normalizeBranch(' origin/feature/x ')).toBe('feature/x');
    expect(normalizeBranch('refs/heads/main')).toBe('main');
  });

  it('compares versions', () => {
    expect(versionAtLeast('2.53.0', '2.38.0')).toBe(true);
    expect(versionAtLeast('2.38', '2.38.0')).toBe(true);
    expect(versionAtLeast('2.9.5', '2.38.0')).toBe(false);
  });
});

describe('test summaries', () => {
  it('reads jest, node --test and vitest output', () => {
    expect(summarizeTests('Tests:       2 failed, 41 passed, 43 total', false)).toBe('2 failed · 41 passed');
    expect(summarizeTests('Tests:       16 passed, 16 total', true)).toBe('16 / 16 passed');
    expect(summarizeTests('# tests 3\n# pass 3\n# fail 0', true)).toBe('3 / 3 passed');
    expect(summarizeTests('# pass 2\n# fail 1', false)).toBe('1 failed · 2 passed');
    expect(summarizeTests('Tests  1 failed | 9 passed (10)', false)).toBe('1 failed · 9 passed');
    expect(summarizeTests('whatever', true)).toBe('passed');
  });
});

describe('templates', () => {
  it('fills variables and refuses unknown ones', () => {
    expect(renderTemplate('API=http://127.0.0.1:{{ API_PORT }}/{{TY_KEY}}', { API_PORT: '20101', TY_KEY: 'A-1' })).toBe('API=http://127.0.0.1:20101/A-1');
    expect(() => renderTemplate('{{NOPE}} {{ALSO}}', {}, 'x.tpl')).toThrow('x.tpl uses unknown variables: NOPE, ALSO');
  });
});

describe('trust', () => {
  it('hashes files independent of order', () => {
    expect(trustHash({ a: '1', b: '2' })).toBe(trustHash({ b: '2', a: '1' }));
    expect(trustHash({ a: '1' })).not.toBe(trustHash({ a: '2' }));
  });

  it('diffs changed lines with context', () => {
    const d = diffLines('a\nb\nc\nd\ne', 'a\nb\nX\nd\ne');
    expect(d).toEqual([
      { t: ' ', s: 'b' },
      { t: '-', s: 'c' },
      { t: '+', s: 'X' },
      { t: ' ', s: 'd' },
    ]);
  });
});

describe('images and commands', () => {
  it('finds base images, skipping build stages', () => {
    expect(baseImages('FROM node:22 AS build\nRUN x\nFROM --platform=linux/amd64 nginx:1.27\nFROM build\nFROM scratch')).toEqual(['node:22', 'nginx:1.27']);
  });

  it('tags shared and private images', () => {
    expect(imageTag('shop', 'api', 'abc')).toBe('treeyard/shop-api:abc');
    expect(imageTag('shop', 'api', 'abc', 'SHOP-1')).toBe('treeyard/shop-api:shop-1-abc');
  });

  it('quotes commands for display only', () => {
    expect(quote(['docker', 'compose', 'exec', 'api', 'echo', "it's here"])).toBe(`docker compose exec api echo 'it'\\''s here'`);
  });

  it('reports a timeout as a timeout, not a cancel', async () => {
    const lines: string[] = [];
    const r = await run(['sleep', '5'], { timeoutMs: 100, onLine: (l) => lines.push(l) });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBe(124);
    expect(r.stderr).toBe('Timed out after 0.1 s');
    expect(lines).toEqual(['Timed out after 0.1 s']);
    expect((await run(['true'], { timeoutMs: 5000 })).timedOut).toBeUndefined();
  });
});
