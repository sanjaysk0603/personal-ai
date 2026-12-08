const test = require('node:test');
const assert = require('node:assert/strict');
const { getConfig } = require('../config/env');

process.env.TURSO_DATABASE_URL = 'libsql://localhost';
process.env.TURSO_AUTH_TOKEN = 'test-token';
process.env.GEMINI_API_KEY = 'test-key';

const { createApp } = require('../app');

test('startup config reports all missing required variables', () => {
  assert.throws(
    () => getConfig({}),
    /GEMINI_API_KEY, TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, API_SECRET/,
  );
});

test('health route is public and reports status', async t => {
  const server = createApp('test-secret').listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('chat keeps secret authentication and message validation', async t => {
  const server = createApp('test-secret').listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/chat`;

  const unauthorized = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'hello' }),
  });
  assert.equal(unauthorized.status, 401);

  const invalid = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-secret': 'test-secret' },
    body: JSON.stringify({}),
  });
  assert.equal(invalid.status, 400);
});
