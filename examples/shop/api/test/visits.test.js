import { test } from 'node:test';
import assert from 'node:assert/strict';

const base = process.env.API_URL ?? 'http://127.0.0.1:3000';

test('counts visits', async () => {
  const a = await (await fetch(`${base}/api/visits`)).json();
  const b = await (await fetch(`${base}/api/visits`)).json();
  assert.equal(b.visits, a.visits + 1);
});

test('serves the seeded greeting', async () => {
  const r = await (await fetch(`${base}/api/visits`)).json();
  assert.equal(r.greeting, 'hello from the seeded test data');
});
