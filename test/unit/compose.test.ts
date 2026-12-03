import { describe, expect, it } from 'vitest';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkConfig, parseSize, stackName, withDependencies, type ResolvedConfig } from '../../src/core/compose.js';

const input = { project: 'ty-shop-abc-1', root: '/ws/ABC-1', block: { lo: 20100, hi: 20199 }, readOnlyMounts: ['../shared'] };

const cfg = (services: ResolvedConfig['services'], extra: Partial<ResolvedConfig> = {}): ResolvedConfig => ({ name: 'ty-shop-abc-1', services, ...extra });

describe('compose safety check', () => {
  it('accepts a safe stack', () => {
    expect(
      checkConfig(
        cfg(
          {
            api: { ports: [{ host_ip: '127.0.0.1', published: '20101', target: 3000 }], volumes: [{ type: 'bind', source: '/ws/ABC-1/services/api', target: '/app' }, { type: 'volume', source: 'data', target: '/data' }] },
          },
          { volumes: { data: { name: 'ty-shop-abc-1_data' } }, networks: { default: { name: 'ty-shop-abc-1_default' } } },
        ),
        input,
      ),
    ).toEqual([]);
  });

  it('rejects ports on every interface, outside the block, random or ranged', () => {
    const errs = checkConfig(
      cfg({
        a: { ports: [{ published: '20101', target: 1 }] },
        b: { ports: [{ host_ip: '0.0.0.0', published: '20102', target: 1 }] },
        c: { ports: [{ host_ip: '127.0.0.1', published: '5432', target: 5432 }] },
        d: { ports: [{ target: 8080 }] },
        e: { ports: [{ host_ip: '127.0.0.1', published: '20101-20105', target: 1 }] },
      }),
      input,
    );
    expect(errs.join('\n')).toMatch(/a: .*binds every interface/);
    expect(errs.join('\n')).toMatch(/b: .*binds 0\.0\.0\.0/);
    expect(errs.join('\n')).toMatch(/c: port 5432 is outside the workspace's block 20100–20199/);
    expect(errs.join('\n')).toMatch(/d: .*random host port/);
    expect(errs.join('\n')).toMatch(/e: port range/);
  });

  it('rejects fixed names and host networking', () => {
    const errs = checkConfig(
      cfg({ db: { container_name: 'postgres' }, x: { network_mode: 'host' } }, { volumes: { data: { name: 'shared-data' }, ext: { external: true } }, networks: { n: { name: 'global' } } }),
      input,
    );
    expect(errs).toHaveLength(5);
  });

  it('allows declared read-only mounts outside the workspace, and only read-only', () => {
    const errs = checkConfig(
      cfg({
        ok: { volumes: [{ type: 'bind', source: '/ws/shared/models', target: '/m', read_only: true }] },
        rw: { volumes: [{ type: 'bind', source: '/ws/shared/models', target: '/m' }] },
        bad: { volumes: [{ type: 'bind', source: '/etc', target: '/etc', read_only: true }] },
        sneaky: { volumes: [{ type: 'bind', source: '/ws/ABC-10', target: '/x' }] },
      }),
      input,
    );
    expect(errs.some((e) => e.startsWith('ok:'))).toBe(false);
    expect(errs.some((e) => e.startsWith('rw:') && e.includes('read-only'))).toBe(true);
    expect(errs.some((e) => e.startsWith('bad:'))).toBe(true);
    expect(errs.some((e) => e.startsWith('sneaky:'))).toBe(true);
  });

  it('follows symlinks out of the workspace and rejects host-path volumes', () => {
    const ws = mkdtempSync(join(tmpdir(), 'ty-ws-'));
    symlinkSync(tmpdir(), join(ws, 'escape'));
    const errs = checkConfig(cfg({ a: { volumes: [{ type: 'bind', source: join(ws, 'escape', 'x'), target: '/x' }] } }, { volumes: { d: { name: 'ty-shop-abc-1_d', driver_opts: { type: 'none', o: 'bind', device: '/etc' } } } }), { ...input, root: ws });
    expect(errs.some((e) => e.startsWith('a: bind mount'))).toBe(true);
    expect(errs.some((e) => e.includes('driver_opts.device'))).toBe(true);
  });

  it('rejects host privileges, devices and namespaces shared outside the stack', () => {
    const errs = checkConfig(
      cfg({
        priv: { privileged: true },
        dev: { devices: [{ source: '/dev/sda', target: '/dev/sda', permissions: 'rwm' }] },
        caps: { cap_add: ['SYS_ADMIN'] },
        pid: { pid: 'host' },
        ipc: { ipc: 'host' },
        uts: { uts: 'host' },
        net: { network_mode: 'container:abc' },
        pidc: { pid: 'container:xyz' },
        sec: { security_opt: ['seccomp:unconfined'] },
        ok: { network_mode: 'service:db', ipc: 'shareable', security_opt: ['no-new-privileges:true'] },
      }),
      input,
    );
    for (const s of ['priv', 'dev', 'caps', 'pid', 'ipc', 'uts', 'net', 'pidc', 'sec']) expect(errs.some((e) => e.startsWith(`${s}:`))).toBe(true);
    expect(errs.some((e) => e.startsWith('ok:'))).toBe(false);
  });

  it('requires build contexts inside the workspace', () => {
    const errs = checkConfig(
      cfg({
        ok: { build: { context: '/ws/ABC-1/services/api', additional_contexts: { img: 'docker-image://alpine' } } },
        remote: { build: { context: 'https://github.com/x/y.git' } },
        out: { build: { context: '/ws/outside' } },
        extra: { build: { context: '/ws/ABC-1', additional_contexts: { etc: '/etc' } } },
      }),
      input,
    );
    expect(errs.map((e) => e.split(':')[0]).sort()).toEqual(['extra', 'out']);
  });

  it('treats secret and config files like bind mounts', () => {
    const errs = checkConfig(
      cfg({}, {
        secrets: { inws: { file: '/ws/ABC-1/secret.txt' }, shared: { file: '/ws/shared/key' }, passwd: { file: '/etc/passwd' } },
        configs: { ssh: { file: '/home/u/.ssh/id_rsa' } },
      }),
      input,
    );
    expect(errs).toHaveLength(2);
    expect(errs.some((e) => e.startsWith('secrets.passwd:'))).toBe(true);
    expect(errs.some((e) => e.startsWith('configs.ssh:'))).toBe(true);
  });

  it('skips port checks for internal-only stacks, whose ports Treeyard resets', () => {
    expect(checkConfig(cfg({ a: { ports: [{ host_ip: '127.0.0.1', published: '0', target: 1 }] } }), { ...input, block: null })).toEqual([]);
  });
});

describe('compose helpers', () => {
  it('names stacks ty-<project>-<key> in compose-safe lowercase', () => {
    expect(stackName('shop', 'SHOP-142')).toBe('ty-shop-shop-142');
    expect(stackName('shop', 'fix.login')).toBe('ty-shop-fix-login');
  });

  it('adds dependencies transitively', () => {
    const c = cfg({ api: { depends_on: { db: {}, cache: {} } }, db: {}, cache: { depends_on: { net: {} } }, net: {}, web: {} });
    expect(withDependencies(c, ['api']).sort()).toEqual(['api', 'cache', 'db', 'net']);
  });

  it('parses docker sizes', () => {
    expect(parseSize('1.5GiB')).toBe(1.5 * 1024 ** 3);
    expect(parseSize('20MB')).toBe(20e6);
    expect(parseSize('0B')).toBe(0);
    expect(parseSize('n/a')).toBe(0);
  });
});
