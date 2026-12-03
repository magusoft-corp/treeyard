import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Project } from '../../src/core/project.js';
import { serve } from '../../src/ui/server.js';
import { fixture, gitOnlyConfig } from '../helpers.js';

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function call(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: { host: `127.0.0.1:${port}`, ...opts.headers } }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

describe('ty ui server', () => {
  let ui: Awaited<ReturnType<typeof serve>>;
  let auth: Record<string, string>;

  beforeAll(async () => {
    const { main } = fixture({ config: gitOnlyConfig() });
    writeFileSync(join(main, 'local.secrets'), '');
    const p = await Project.open(main);
    await p.trust();
    await p.create({ key: 'UI-1', title: 'From the UI test' });
    ui = await serve(p, { port: 0, open: false, quiet: true });
    auth = { 'x-ty-token': ui.token };
  });
  afterAll(() => ui?.close());

  it('binds to 127.0.0.1 only', () => {
    expect((ui.server.address() as { address: string }).address).toBe('127.0.0.1');
  });

  it('hands the one-time link to the page in the fragment, never in a cookie', async () => {
    const r = await call(ui.port, `/?t=${ui.token}`);
    expect(r.status).toBe(302);
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.headers.location).toBe(`/#t=${ui.token}`);
    expect((await call(ui.port, '/?t=wrong')).status).toBe(403);
  });

  it('refuses requests without the session token', async () => {
    expect((await call(ui.port, '/api/state')).status).toBe(401);
    expect((await call(ui.port, '/api/state', { headers: { 'x-ty-token': 'deadbeef' } })).status).toBe(401);
    expect((await call(ui.port, '/api/state', { headers: { cookie: `ty_session=${ui.token}` } })).status).toBe(401);
    expect((await call(ui.port, `/api/state?t=${ui.token}`)).status).toBe(200);
    const post = await call(ui.port, `/api/plan?t=${ui.token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(post.status).toBe(401);
  });

  it('answers malformed requests with 400', async () => {
    const json = { ...auth, 'content-type': 'application/json' };
    expect((await call(ui.port, '/api/plan', { method: 'POST', headers: json, body: '{bad' })).status).toBe(400);
    expect((await call(ui.port, '/api/plan', { method: 'POST', headers: json, body: 'null' })).status).toBe(400);
    expect((await call(ui.port, '/api/workspaces/%E0%A4%A', { headers: auth })).status).toBe(400);
  });

  it('refuses other Host headers (DNS rebinding) and other origins (cross-site requests)', async () => {
    expect((await call(ui.port, '/api/state', { headers: { ...auth, host: `evil.example:${ui.port}` } })).status).toBe(421);
    const post = await call(ui.port, '/api/workspaces/UI-1/stop', { method: 'POST', headers: { ...auth, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
    expect(post.status).toBe(403);
  });

  it('accepts only JSON bodies for actions', async () => {
    const r = await call(ui.port, '/api/plan', { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '{}' });
    expect(r.status).toBe(415);
  });

  it('serves the page with a strict content security policy', async () => {
    const r = await call(ui.port, '/', { headers: auth });
    expect(r.status).toBe(200);
    expect(String(r.headers['content-security-policy'])).toMatch(/default-src 'self'/);
    expect(r.body).toContain('<script src="app.js"');
    expect((await call(ui.port, '/../package.json', { headers: auth })).status).toBe(404);
  });

  it('returns state and plans from the shared core', async () => {
    const st = JSON.parse((await call(ui.port, '/api/state', { headers: auth })).body);
    expect(st.workspaces.map((w: { key: string }) => w.key)).toEqual(['UI-1']);
    expect(st.trust.trusted).toBe(true);
    const plan = JSON.parse((await call(ui.port, '/api/plan', { method: 'POST', headers: { ...auth, 'content-type': 'application/json', origin: `http://127.0.0.1:${ui.port}` }, body: JSON.stringify({ key: 'UI-1' }) })).body);
    expect(plan.keyError).toBe('UI-1 already has a workspace');
  });
});
