import { describe, expect, it } from 'vitest';
import { hostname } from 'node:os';
import { isLoopback, lanAddresses, networkHosts } from '../../src/core/network.js';
import { hostOnly } from '../../src/ui/server.js';

describe('network sessions', () => {
  it('treats only this machine’s loopback addresses as local', () => {
    for (const a of ['127.0.0.1', '127.0.1.1', '::1', '::ffff:127.0.0.1']) expect([a, isLoopback(a)]).toEqual([a, true]);
    for (const a of ['192.168.1.20', '10.0.0.5', '::ffff:192.168.1.20', 'fe80::1', '100.64.0.1', '127.0.0.1.evil', '', undefined]) expect([a, isLoopback(a)]).toEqual([a, false]);
  });

  it('accepts the machine’s addresses, its name and the extra names as hosts', () => {
    const hosts = networkHosts(['Box.Tailnet.ts.net ', '']);
    expect(hosts).toContain('box.tailnet.ts.net');
    expect(hosts).toContain(hostname().toLowerCase());
    for (const a of lanAddresses()) expect(hosts).toContain(a);
    expect(hosts).not.toContain('');
    expect(hosts).not.toContain('127.0.0.1');
  });

  it('keeps host-only routes away from network sessions', () => {
    for (const [m, p] of [
      ['POST', '/api/trust'],
      ['GET', '/api/agents'],
      ['POST', '/api/agents/register'],
      ['POST', '/api/projects'],
      ['POST', '/api/projects/remove'],
      ['POST', '/api/machine/update'],
      ['GET', '/api/desktop/update'],
      ['POST', '/api/desktop/update'],
      ['POST', '/api/settings'],
      ['POST', '/api/network'],
      ['POST', '/api/network/rotate'],
      ['POST', '/api/workspaces/A-1/code'],
      ['POST', '/api/workspaces/A-1/terminal'],
      ['POST', '/api/workspaces/A-1/debug'],
      ['POST', '/api/workspaces/A-1/agent'],
    ])
      expect([p, hostOnly(m, p)]).toEqual([p, true]);
    for (const [m, p] of [
      ['GET', '/api/state'],
      ['GET', '/api/trust'],
      ['GET', '/api/network'],
      ['POST', '/api/workspaces'],
      ['POST', '/api/workspaces/A-1/start'],
      ['POST', '/api/workspaces/A-1/remove'],
      ['GET', '/api/workspaces/A-1/logs'],
      ['GET', '/api/ports'],
    ])
      expect([p, hostOnly(m, p)]).toEqual([p, false]);
  });
});
