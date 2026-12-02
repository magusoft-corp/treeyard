import { test } from 'node:test';
import assert from 'node:assert/strict';

test('answers on /health', async () => {
  const r = await fetch(`${process.env.API_URL ?? 'http://127.0.0.1:3000'}/health`);
  assert.equal(await r.text(), 'ok');
});
