import { describe, expect, it } from 'vitest';
import { ConfigError, keyPattern, loadConfig, portOffsets, validateConfig } from '../../src/core/config.js';
import { REPO } from '../helpers.js';
import { join } from 'node:path';

describe('config', () => {
  it('loads the example config, importing treeyard itself', async () => {
    const l = await loadConfig(join(REPO, 'examples/shop/root'));
    expect(l.config.name).toBe('shop');
    expect(Object.keys(l.config.repos!)).toEqual(['api', 'web']);
    expect(portOffsets(l.config)).toEqual({ API_PORT: 1, API_DEBUG_PORT: 29, WEB_PORT: 30, CACHE_PORT: 79 });
  });

  it('accepts a minimal config', () => {
    expect(validateConfig({ name: 'app' }).name).toBe('app');
  });

  it('reports every problem with its path', () => {
    const run = () =>
      validateConfig({
        name: 'Bad Name',
        repos: { root: { path: 'x' }, api: { path: '../outside', services: ['nope'] } },
        compose: {
          files: ['c.yml'],
          services: { a: { ports: { API_PORT: 1, lower: 2 } }, b: { ports: { B_PORT: 1 } }, c: { ports: { C_PORT: 100 } }, d: { http: 'X' } },
        },
        test: { run: 'npm test' },
        hooks: { postCreate: [{ run: ['x'], service: 'ghost' }] },
      });
    expect(run).toThrow(ConfigError);
    try {
      run();
    } catch (e) {
      const m = (e as Error).message;
      expect(m).toMatch(/^name:/m);
      expect(m).toMatch(/repos\.root: invalid repo name/);
      expect(m).toMatch(/repos\.api\.path: expected a relative path/);
      expect(m).toMatch(/repos\.api\.services: "nope"/);
      expect(m).toMatch(/ports\.lower: expected an UPPER_CASE/);
      expect(m).toMatch(/B_PORT: offset 1 is also used by API_PORT/);
      expect(m).toMatch(/C_PORT: expected an offset from 1 to 99/);
      expect(m).toMatch(/d\.http: must name one of its ports/);
      expect(m).toMatch(/test\.run: expected a non-empty list of strings \(no shell strings\)/);
      expect(m).toMatch(/hooks\.postCreate\[0\]\.service: unknown service "ghost"/);
    }
  });

  it('normalises the old test and seed keys into commands', () => {
    const c = validateConfig({ name: 'x', test: { run: ['npm', 'test'] }, seed: [{ run: ['npm', 'run', 'seed'] }] });
    expect(c.commands).toEqual({ test: { run: ['npm', 'test'] }, seed: [{ run: ['npm', 'run', 'seed'] }] });
  });

  it('checks commands, steps, references and cycles', () => {
    const ok = validateConfig({
      name: 'x',
      commands: { a: { run: ['a'], description: 'A' }, b: ['a', { run: ['b'] }], c: { steps: ['b'] } },
      hooks: { postCreate: ['c'] },
      checks: { lint: 'a' },
    });
    expect(Object.keys(ok.commands!)).toEqual(['a', 'b', 'c']);
    expect(() => validateConfig({ name: 'x', commands: { a: ['b'], b: ['a'] } })).toThrow(/commands\.a: refers to itself/);
    expect(() => validateConfig({ name: 'x', hooks: { postStart: ['ghost'] } })).toThrow(/hooks\.postStart\[0\]: unknown command "ghost"/);
    expect(() => validateConfig({ name: 'x', commands: { Bad: { run: ['x'] } } })).toThrow(/commands\.Bad: expected a lowercase name/);
    expect(() => validateConfig({ name: 'x', commands: { a: { run: 'npm test' } } })).toThrow(/commands\.a\.run: expected a non-empty list/);
    expect(() => validateConfig({ name: 'x', test: { run: ['a'] }, commands: { test: { run: ['b'] } } })).toThrow(/either test or commands\.test/);
  });

  it('checks types of mounts, limits and the workspaces folder, and host repos', () => {
    const m = (() => {
      try {
        validateConfig({
          name: 'x',
          repos: { api: { path: 'api' } },
          compose: { files: ['c.yml'], readOnlyMounts: '../shared', services: { a: { host: { run: ['x'], repo: 'ghost' } }, b: { host: { run: ['x'], repo: 'api' } } } },
          workspaces: { dir: 42 },
          limits: { maxRunning: '3', idleStopMinutes: -1, memoryPerStack: 1.5 },
        });
      } catch (e) {
        return (e as Error).message;
      }
      return '';
    })();
    expect(m).toMatch(/compose\.readOnlyMounts: expected a list of paths/);
    expect(m).toMatch(/compose\.services\.a\.host\.repo: unknown repo "ghost"/);
    expect(m).not.toMatch(/services\.b\.host/);
    expect(m).toMatch(/workspaces\.dir: expected a path/);
    expect(m).toMatch(/limits\.maxRunning: expected a number/);
    expect(m).toMatch(/limits\.idleStopMinutes: expected a number/);
    expect(m).not.toMatch(/memoryPerStack/);
    expect(() => validateConfig({ name: 'x', limits: { maxRunning: 0 } })).toThrow(/limits\.maxRunning: expected a whole number/);
    expect(validateConfig({ name: 'x', compose: { files: ['c.yml'], readOnlyMounts: ['../shared'] }, workspaces: { dir: '../ws' }, limits: { maxRunning: 2, idleStopMinutes: 0 } }).name).toBe('x');
  });

  it('keeps template, copy, dockerfile and context paths inside the root', () => {
    const bad = (cfg: object, re: RegExp) => expect(() => validateConfig({ name: 'x', ...cfg })).toThrow(re);
    bad({ files: [{ target: '.env', template: '/etc/passwd' }] }, /files\[0\]\.template: expected a relative path/);
    bad({ files: [{ target: '.env', copy: '../../.ssh/id_rsa' }] }, /files\[0\]\.copy: expected a relative path/);
    bad({ images: { api: { dockerfile: '/tmp/Dockerfile', env: 'API_IMAGE' } } }, /images\.api\.dockerfile: expected a relative path/);
    bad({ images: { api: { dockerfile: 'api/Dockerfile', context: '../..', env: 'API_IMAGE' } } }, /images\.api\.context: expected a relative path/);
    expect(
      validateConfig({
        name: 'x',
        files: [{ target: '.env', template: 'config/env.tpl' }, { target: 'a.json', copy: true }, { target: 'b.json', copy: 'conf/b.json' }],
        images: { api: { dockerfile: 'api/Dockerfile', context: '.', env: 'API_IMAGE' } },
      }).name,
    ).toBe('x');
  });

  it('accepts ticket keys and slugs by default', () => {
    const re = keyPattern({ name: 'x' });
    for (const k of ['SHOP-142', 'AB1-7', 'fix-login', 'spike']) expect(re.test(k)).toBe(true);
    for (const k of ['shop 1', '../x', 'SHOP_1', '', 'Fix-Login']) expect(re.test(k)).toBe(false);
  });
});
