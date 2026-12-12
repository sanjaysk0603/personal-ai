const test = require('node:test');
const assert = require('node:assert/strict');
const { getConfig } = require('../config/env');

process.env.TURSO_DATABASE_URL = 'libsql://localhost';
process.env.TURSO_AUTH_TOKEN = 'test-token';
process.env.GEMINI_API_KEY = 'test-key';

const { checkModels } = require('../utils/modelCheck');
const { saveFact, getRelevantFacts } = require('../services/memoryService');
const { getUsageStats, losAngelesMidnight } = require('../services/memoryService');
const { saveUsage } = require('../services/memoryService');
const { createChatService } = require('../services/chatService');
const { createApp } = require('../app');
const { secretMatches } = require('../middleware/requireSecret');
const { db } = require('../db/client');
const { getToolDefinitions, executeTool } = require('../tools');
const { runToolLoop, MAX_TOOL_ITERATIONS } = require('../services/toolLoop');
const {
  chatWithTools,
  createGeminiClient,
  GeminiServiceError,
  FRIENDLY_ERROR,
} = require('../services/geminiService');

test('startup config reports all missing required variables', () => {
  assert.throws(
    () => getConfig({}),
    /GEMINI_API_KEY, TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, API_SECRET/,
  );
});

test('trust proxy defaults to one hop and accepts an environment override', () => {
  const base = { GEMINI_API_KEY: 'key', TURSO_DATABASE_URL: 'url', TURSO_AUTH_TOKEN: 'token', API_SECRET: 'secret' };
  assert.equal(getConfig(base).trustProxy, 1);
  assert.equal(getConfig({ ...base, TRUST_PROXY: '2' }).trustProxy, '2');
  assert.equal(getConfig({ ...base, TRUST_PROXY: 'false' }).trustProxy, 'false');
});

test('chat failure logs route, client status, and cause without prompt or secrets', async t => {
  const { logger } = require('../utils/logger');
  const originalError = logger.error;
  const records = [];
  logger.error = (fields, message) => records.push({ fields, message });
  const prompt = 'private prompt text';
  const server = createApp('test-secret', async () => { throw new Error(prompt); }).listen(0);
  t.after(() => { server.close(); logger.error = originalError; });
  await new Promise(resolve => server.once('listening', resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-secret': 'test-secret' },
    body: JSON.stringify({ message: prompt }),
  });
  assert.equal(response.status, 500);
  assert.deepEqual(records[0].fields, { route: '/chat', status: 500, cause: 'internal' });
  assert.equal(JSON.stringify(records).includes(prompt), false);
  assert.equal(JSON.stringify(records).includes('test-secret'), false);
});

test('API secret comparison handles equal, unequal, and missing values', () => {
  assert.equal(secretMatches('abc123', 'abc123'), true);
  assert.equal(secretMatches('abc123', 'abc124'), false);
  assert.equal(secretMatches('abc123', 'short'), false);
  assert.equal(secretMatches('abc123', undefined), false);
});

test('model checker lists capabilities and checks configured model availability', async () => {
  let requestedUrl;
  const listUrls = [];
  const result = await checkModels({
    apiKey: 'mock-secret', fallbackModel: 'fallback-chat',
    fetchImpl: async (url, init) => {
      if (url.includes(':generateContent')) {
        assert.equal(JSON.parse(init.body).contents[0].parts[0].text, 'Reply OK');
        return { ok: url.includes('gemini-3.1-flash-lite') || url.includes('fallback-chat'), status: url.includes('gemini-3.1-flash-lite') || url.includes('fallback-chat') ? 200 : 403 };
      }
      if (url.includes(':embedContent')) {
        assert.equal(JSON.parse(init.body).content.parts[0].text, 'test');
        return { ok: true, status: 200, json: async () => ({ embedding: { values: [0.1, 0.2, 0.3] } }) };
      }
      requestedUrl = url;
      listUrls.push(url);
      const page = new URL(url).searchParams.get('pageToken');
      return { ok: true, json: async () => page ? ({ models: [
        { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/fallback-chat', supportedGenerationMethods: ['generateContent'] },
      ] }) : ({ models: [
        { name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] },
      ], nextPageToken: 'page-2' }) };
    },
  });
  assert.match(requestedUrl, /v1beta\/models\?/);
  assert.equal(new URL(requestedUrl).searchParams.get('key'), 'mock-secret');
  assert.equal(listUrls.length, 2);
  assert.equal(new URL(listUrls[0]).searchParams.get('pageSize'), '1000');
  assert.equal(new URL(listUrls[1]).searchParams.get('pageToken'), 'page-2');
  assert.equal(result.configured.chat.available, true);
  assert.equal(result.configured.fallback.available, true);
  assert.equal(result.configured.embedding.available, true);
  assert.deepEqual(result.generationChecks.map(item => item.model), [
    'gemini-3.1-flash-lite', 'fallback-chat', 'gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite',
  ]);
  assert.equal(result.generationChecks[0].worksOnFreeKey, true);
  assert.equal(result.generationChecks[2].status, 403);
  assert.deepEqual(result.embeddingCheck, { model: 'gemini-embedding-001', status: 200, vectorLength: 3 });
});

test('check-models loads without importing the database client', () => {
  const Module = require('node:module');
  const originalLoad = Module._load;
  const scriptPath = require.resolve('../check-models');
  const modelCheckPath = require.resolve('../utils/modelCheck');
  delete require.cache[scriptPath];
  delete require.cache[modelCheckPath];
  Module._load = function guardedLoad(request, parent, isMain) {
    if (request.includes('db/client')) throw new Error('Database client must not be loaded by check-models.');
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    assert.doesNotThrow(() => require('../check-models'));
  } finally {
    Module._load = originalLoad;
  }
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

test('memory and profile routes require auth and expose/delete stored facts', async t => {
  const originalExecute = db.execute;
  const statements = [];
  db.execute = async statement => {
    statements.push(statement);
    const sql = typeof statement === 'string' ? statement : statement.sql;
    if (sql.includes('SELECT id, content, importance')) return { rows: [{ id: 7, content: 'Likes tea', importance: 4, createdAt: '2026-01-01' }] };
    if (sql.includes('SELECT content FROM conversation_summaries')) return { rows: [{ content: 'Prefers tea.' }] };
    return { rows: [] };
  };
  const server = createApp('test-secret').listen(0);
  t.after(() => { server.close(); db.execute = originalExecute; });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const unauth = await fetch(`${base}/memories`);
  assert.equal(unauth.status, 401);
  const headers = { 'x-api-secret': 'test-secret' };
  const memories = await fetch(`${base}/memories`, { headers });
  assert.equal((await memories.json()).memories[0].content, 'Likes tea');
  const profile = await fetch(`${base}/profile`, { headers });
  assert.deepEqual(await profile.json(), { summary: 'Prefers tea.', facts: ['Likes tea'] });
  const deleted = await fetch(`${base}/memories/7`, { method: 'DELETE', headers });
  assert.deepEqual(await deleted.json(), { deleted: true });
  assert.ok(statements.some(item => (typeof item === 'string' ? item : item.sql).startsWith('DELETE FROM facts')));
});

test('conversation endpoints validate, paginate oldest first, and delete messages without facts', async t => {
  const originalExecute = db.execute;
  const statements = [];
  db.execute = async statement => {
    statements.push(statement);
    const sql = typeof statement === 'string' ? statement : statement.sql;
    if (sql.startsWith('INSERT INTO conversations')) return { lastInsertRowid: 15 };
    if (sql.includes('SELECT c.id, c.title')) return { rows: [{ id: 15, title: 'Chat', last_message_preview: `  ${'This is a long message with line breaks\n and extra   spaces '.repeat(4)}  `, updated_at: 'now' }] };
    if (sql.startsWith('UPDATE conversations')) return { rowsAffected: 1 };
    if (sql.startsWith('DELETE FROM conversations')) return { rowsAffected: 1 };
    if (sql.includes('FROM conversations WHERE id')) return { rows: [{ id: 15, title: 'Chat' }] };
    if (sql.includes('FROM messages WHERE conversation_id = ? AND id < ?')) return { rows: [
      { id: 3, role: 'assistant', content: 'second' }, { id: 2, role: 'user', content: 'first' },
    ] };
    return { rowsAffected: 2, rows: [] };
  };
  const server = createApp('conv-secret').listen(0);
  t.after(() => { server.close(); db.execute = originalExecute; });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'x-api-secret': 'conv-secret', 'Content-Type': 'application/json' };
  const created = await fetch(`${base}/conversations`, { method: 'POST', headers, body: JSON.stringify({ title: 'Chat' }) });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).id, 15);
  const listed = await fetch(`${base}/conversations`, { headers });
  const conversation = (await listed.json()).conversations[0];
  assert.equal(conversation.last_message_preview.length, 80);
  assert.equal(conversation.lastMessagePreview, conversation.last_message_preview);
  assert.equal(conversation.updatedAt, conversation.updated_at);
  assert.ok(!/\s{2}|\n/.test(conversation.lastMessagePreview));
  assert.ok(conversation.lastMessagePreview.endsWith('…'));
  const page = await fetch(`${base}/conversations/15/messages?limit=2&before=4`, { headers });
  assert.deepEqual((await page.json()).messages.map(item => item.id), [2, 3]);
  for (const request of [
    fetch(`${base}/conversations/not-a-number`, { method: 'DELETE', headers }),
    fetch(`${base}/conversations/not-a-number`, { method: 'PATCH', headers, body: JSON.stringify({ title: 'Renamed' }) }),
    fetch(`${base}/conversations/not-a-number/messages`, { headers }),
  ]) {
    const response = await request;
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.message, 'conversationId must be a positive integer.');
  }
  const invalid = await fetch(`${base}/conversations/15/messages?limit=201`, { headers });
  assert.equal(invalid.status, 400);
  const renamed = await fetch(`${base}/conversations/15`, { method: 'PATCH', headers, body: JSON.stringify({ title: 'Renamed' }) });
  assert.equal((await renamed.json()).title, 'Renamed');
  const deleted = await fetch(`${base}/conversations/15`, { method: 'DELETE', headers });
  assert.deepEqual(await deleted.json(), { deleted: true });
  assert.ok(statements.some(item => (typeof item === 'string' ? item : item.sql).startsWith('DELETE FROM messages')));
  assert.ok(!statements.some(item => (typeof item === 'string' ? item : item.sql).startsWith('DELETE FROM facts')));
});

test('chat and stream coerce numeric conversation IDs and name invalid IDs', async t => {
  const received = [];
  const server = createApp('id-secret', async (_message, options) => {
    received.push(['chat', options.conversationId]);
    return { reply: 'ok' };
  }, async (_message, _onText, options) => {
    received.push(['stream', options.conversationId]);
    return { reply: 'ok' };
  }).listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'x-api-secret': 'id-secret', 'Content-Type': 'application/json' };
  for (const route of ['/chat', '/chat/stream']) {
    for (const value of [10, '10']) {
      const response = await fetch(`${base}${route}`, { method: 'POST', headers, body: JSON.stringify({ message: 'hello', conversationId: value }) });
      assert.equal(response.status, 200);
      await response.text();
      assert.equal(received.at(-1)[1], 10);
    }
    for (const value of ['invalid', 0, -1, true]) {
      const response = await fetch(`${base}${route}`, { method: 'POST', headers, body: JSON.stringify({ message: 'hello', conversationId: value }) });
      assert.equal(response.status, 400);
      assert.deepEqual((await response.json()).error, { code: 'VALIDATION_ERROR', message: 'conversationId must be a positive integer.' });
    }
  }
});

test('private chat options pass through and writing tools are disabled', async t => {
  let received;
  const server = createApp('private-secret', async (_message, options) => {
    received = options;
    return { reply: 'Private reply', toolsUsed: [], sources: [], usage: { totalTokens: 2 } };
  }).listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/chat`, {
    method: 'POST', headers: { 'x-api-secret': 'private-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'private test', private: true }),
  });
  assert.equal(response.status, 200);
  assert.equal(received.private, true);
  const names = getToolDefinitions({ privateMode: true }).map(item => item.name);
  assert.ok(!names.includes('save_note'));
  assert.ok(!names.includes('create_reminder'));
  await assert.rejects(() => executeTool('save_note', { content: 'hidden' }, { privateMode: true }), /private mode/);
});

test('private chat reads long-term memory, saves usage only, and does not create or persist text', async () => {
  const calls = [];
  const service = createChatService({
    getRelevantFacts: async () => { calls.push('recall'); return ['likes tea']; },
    getRecentMessages: async () => { calls.push('history'); return []; },
    getConversationSummary: async () => '',
    chatWithTools: async (_history, _instruction, options) => {
      assert.equal(options.privateMode, true);
      return { reply: 'private response', toolsUsed: [], sources: [], usage: { totalTokens: 9 } };
    },
    saveUsage: async usage => calls.push(['usage', usage.totalTokens]),
    saveMessage: async () => calls.push('message-write'),
    createConversation: async () => { calls.push('conversation-create'); return 1; },
    extractFacts: async () => { calls.push('extract'); return []; },
    saveFact: async () => calls.push('fact-write'),
    summarizeOlderConversation: async () => calls.push('summarize'),
  });
  const result = await service.sendChatMessage('private words', { private: true });
  assert.equal(result.conversationId, null);
  assert.ok(calls.includes('recall'));
  assert.deepEqual(calls.filter(Array.isArray), [['usage', 9]]);
  assert.equal(calls.some(call => typeof call === 'string' && /write|create|extract|summarize/.test(call)), false);
});

test('chat forwards images to Gemini but persists only a marker', async () => {
  const saved = [];
  const image = { mimeType: 'image/png', data: 'aGVsbG8=' };
  const service = createChatService({
    getRelevantFacts: async () => [], getRecentMessages: async () => [], getConversationSummary: async () => '',
    createConversation: async () => 23, getConversationTitle: () => 'Picture question',
    chatWithTools: async history => {
      assert.deepEqual(history.at(-1).parts[0], { inlineData: image });
      return { reply: 'A picture.', toolsUsed: [], sources: [], usage: { totalTokens: 5 } };
    },
    saveMessage: async (role, content) => saved.push({ role, content }), touchConversation: async () => {},
    summarizeOlderConversation: async () => {}, extractFacts: async () => [], saveFact: async () => {}, saveUsage: async () => {},
  });
  await service.sendChatMessage('What is this?', { images: [image] });
  assert.equal(saved[0].content, 'What is this?\n[image attached]');
  assert.equal(JSON.stringify(saved).includes(image.data), false);
});

test('chat image validation enforces image types and count', async t => {
  const server = createApp('image-secret', async () => ({ reply: 'ok' })).listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/chat`;
  const request = body => fetch(url, { method: 'POST', headers: { 'x-api-secret': 'image-secret', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await request({ message: 'hi', images: [{ mimeType: 'image/gif', data: 'aGVsbG8=' }] })).status, 400);
  assert.equal((await request({ message: 'hi', images: Array.from({ length: 4 }, () => ({ mimeType: 'image/png', data: 'aGVsbG8=' })) })).status, 400);
  assert.equal((await request({ message: 'hi', images: [{ mimeType: 'image/png', data: '%%%' }] })).status, 400);
});

test('mocked Gemini receives image as inlineData parts', async () => {
  const originalFetch = global.fetch;
  const image = { mimeType: 'image/webp', data: 'aGVsbG8=' };
  let requestBody;
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { role: 'model', parts: [{ text: 'An image.' }] } }] }) };
  };
  try {
    const client = createGeminiClient({ fetchImpl: global.fetch });
    await client.chatWithTools([{ role: 'user', parts: [{ inlineData: image }, { text: 'Describe this.' }] }]);
    assert.deepEqual(requestBody.contents[0].parts[0], { inlineData: image });
  } finally { global.fetch = originalFetch; }
});

test('notes, reminders, export, and briefing endpoints use mocked database records', async t => {
  const originalExecute = db.execute;
  const statements = [];
  db.execute = async statement => {
    statements.push(statement);
    const sql = typeof statement === 'string' ? statement : statement.sql;
    if (sql.includes('SELECT id, content AS text, created_at AS createdAt FROM notes')) return { rows: [{ id: 2, text: 'Note', createdAt: 'today' }] };
    if (sql.includes('SELECT id, content AS text, due_at AS dueAt, done FROM reminders')) return { rows: [{ id: 4, text: 'Call', dueAt: '2026-12-10T10:00:00+05:30', done: 0 }] };
    if (sql.startsWith('INSERT INTO reminders')) return { lastInsertRowid: 4 };
    if (sql.startsWith('SELECT id, content AS text, due_at AS dueAt, done FROM reminders WHERE')) return { rows: [{ id: 4, text: 'Call', dueAt: '2026-12-10T10:00:00+05:30', done: 0 }] };
    if (sql.startsWith('DELETE FROM notes') || sql.startsWith('DELETE FROM reminders')) return { rowsAffected: 1 };
    if (sql.startsWith('SELECT id, title, created_at AS createdAt')) return { rows: [{ id: 1, title: 'Trip' }] };
    if (sql.startsWith('SELECT id, conversation_id AS conversationId')) return { rows: [{ id: 9, conversationId: 1, content: 'Saved text' }] };
    if (sql.startsWith('SELECT id, content, importance')) return { rows: [{ id: 3, content: 'Likes tea', importance: 4 }] };
    if (sql.includes('FROM notes ORDER BY id')) return { rows: [{ id: 2, text: 'Note' }] };
    if (sql.includes('FROM reminders ORDER BY id')) return { rows: [{ id: 4, text: 'Call', dueAt: '2026-12-10T10:00:00+05:30', done: 0 }] };
    return { rowsAffected: 1, rows: [] };
  };
  const server = createApp('data-secret').listen(0);
  t.after(() => { server.close(); db.execute = originalExecute; });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'x-api-secret': 'data-secret', 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${base}/notes`, { headers })).status, 200);
  assert.equal((await fetch(`${base}/notes/2`, { method: 'DELETE', headers })).status, 200);
  const created = await fetch(`${base}/reminders`, { method: 'POST', headers, body: JSON.stringify({ text: 'Call', dueAt: '2026-12-09T10:00:00+05:30' }) });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).done, false);
  assert.equal((await fetch(`${base}/reminders/4`, { method: 'PATCH', headers, body: JSON.stringify({ done: true }) })).status, 200);
  assert.equal((await fetch(`${base}/reminders`, { headers })).status, 200);
  const exported = await fetch(`${base}/export?conversationId=1`, { headers });
  assert.equal((await exported.json()).messages[0].content, 'Saved text');
  const briefing = await fetch(`${base}/briefing`, { headers });
  assert.equal((await briefing.json()).date, new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()));
  assert.ok(!statements.some(item => (typeof item === 'string' ? item : item.sql).includes('GEMINI_API_KEY')));
});

test('briefing classifies due-today and overdue reminders in Asia/Kolkata without Gemini', async () => {
  const originalExecute = db.execute;
  db.execute = async () => ({ rows: [
    { id: 1, text: 'Due today', dueAt: '2026-12-09T10:00:00+05:30', done: 0 },
    { id: 2, text: 'Overdue', dueAt: '2026-12-08T23:59:00+05:30', done: 0 },
    { id: 3, text: 'Completed', dueAt: '2026-12-08T10:00:00+05:30', done: 1 },
  ] });
  try {
    const briefing = await require('../services/memoryService').getBriefing(new Date('2026-12-09T05:00:00Z'));
    assert.equal(briefing.date, '2026-12-09');
    assert.deepEqual(briefing.counts, { dueToday: 1, overdue: 1 });
    assert.equal(briefing.remindersDueToday[0].text, 'Due today');
    assert.equal(briefing.overdueReminders[0].text, 'Overdue');
  } finally { db.execute = originalExecute; }
});

test('memory facts deduplicate by embedding similarity and refresh importance', async () => {
  const originalExecute = db.execute;
  const originalFetch = global.fetch;
  const saved = [{ id: 3, embedding: JSON.stringify([1, 0]) }];
  const writes = [];
  global.fetch = async (_url, options) => {
    const text = JSON.parse(options.body).content.parts[0].text;
    return { ok: true, status: 200, json: async () => ({ embedding: { values: text === 'near-duplicate' ? [0.99, 0.01] : [1, 0] } }) };
  };
  db.execute = async statement => {
    const sql = typeof statement === 'string' ? statement : statement.sql;
    writes.push({ sql, args: statement.args || [] });
    if (sql === 'SELECT id, embedding FROM facts') return { rows: saved };
    if (sql.startsWith('UPDATE facts')) return { rowsAffected: 1 };
    return { lastInsertRowid: 8 };
  };
  try {
    const result = await saveFact('near-duplicate', 5);
    assert.deepEqual(result, { id: 3, updated: true });
    assert.match(writes[1].sql, /^UPDATE facts/);
    assert.equal(writes[1].args[2], 5);
  } finally { db.execute = originalExecute; global.fetch = originalFetch; }
});

test('memory recall ranking combines similarity, importance, and recency', async () => {
  const originalExecute = db.execute;
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ embedding: { values: [1, 0] } }) });
  db.execute = async () => ({ rows: [
    { id: 1, content: 'old important', embedding: '[1,0]', importance: 5, created_at: '2020-01-01' },
    { id: 2, content: 'new important', embedding: '[1,0]', importance: 5, created_at: new Date().toISOString() },
    { id: 3, content: 'new low priority', embedding: '[1,0]', importance: 1, created_at: new Date().toISOString() },
  ] });
  try {
    assert.deepEqual(await getRelevantFacts('query', 3), ['new important', 'old important', 'new low priority']);
  } finally { db.execute = originalExecute; global.fetch = originalFetch; }
});

test('usage stats calculate budget percent and Los Angeles day boundary', async () => {
  const originalExecute = db.execute;
  db.execute = async () => ({ rows: [{ today: 250, all_time: 925, requests_today: 3 }] });
  try {
    const stats = await getUsageStats(1000, true, new Date('2026-12-08T20:00:00Z'));
    assert.equal(stats.todayTotalTokens, 250);
    assert.equal(stats.allTimeTotalTokens, 925);
    assert.equal(stats.requestsToday, 3);
    assert.equal(stats.percentUsedToday, 25);
    assert.equal((await getUsageStats(1000000, false)).percentUsedToday, null);
    assert.equal(losAngelesMidnight(new Date('2026-12-08T20:00:00Z')), '2026-12-08T08:00:00.000Z');
    assert.equal(losAngelesMidnight(new Date('2026-03-08T20:00:00Z')), '2026-03-08T08:00:00.000Z');
    assert.equal(losAngelesMidnight(new Date('2026-11-01T20:00:00Z')), '2026-11-01T07:00:00.000Z');
  } finally { db.execute = originalExecute; }
});

test('usage comparisons include rows after reset and exclude rows before it with UTC text formats', async () => {
  const originalExecute = db.execute;
  const records = [
    { timestamp: '2026-12-08 07:59:59', total_tokens: 900 },
    { timestamp: '2026-12-08 08:00:01', total_tokens: 125 },
  ];
  db.execute = async statement => {
    assert.match(statement.sql, /datetime\(timestamp\) >= datetime\(\?\)/);
    const midnight = Date.parse(statement.args[0]);
    const today = records.filter(record => Date.parse(`${record.timestamp.replace(' ', 'T')}Z`) >= midnight);
    return { rows: [{ today: today.reduce((sum, item) => sum + item.total_tokens, 0), all_time: 1025, requests_today: today.length }] };
  };
  try {
    const stats = await getUsageStats(1000, true, new Date('2026-12-08T08:01:00Z'));
    assert.equal(stats.todayTotalTokens, 125);
    assert.equal(stats.requestsToday, 1);
    assert.equal(stats.percentUsedToday, 12.5);
  } finally { db.execute = originalExecute; }
});

test('configured usage budget reports zero percent on a zero-usage day', async () => {
  const originalExecute = db.execute;
  db.execute = async () => ({ rows: [{ today: 0, all_time: 120, requests_today: 0 }] });
  try {
    const stats = await getUsageStats(1000000, true, new Date('2026-12-08T20:00:00Z'));
    assert.equal(stats.percentUsedToday, 0);
    assert.equal(typeof stats.percentUsedToday, 'number');
  } finally { db.execute = originalExecute; }
});

test('GET /usage is authenticated and returns token totals and budget percent', async t => {
  const originalExecute = db.execute;
  process.env.DAILY_TOKEN_BUDGET = '2000';
  db.execute = async () => ({ rows: [{ today: 500, all_time: 1200, requests_today: 2 }] });
  const server = createApp('usage-secret').listen(0);
  t.after(() => { server.close(); db.execute = originalExecute; delete process.env.DAILY_TOKEN_BUDGET; });
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/usage`;
  assert.equal((await fetch(url)).status, 401);
  const response = await fetch(url, { headers: { 'x-api-secret': 'usage-secret' } });
  assert.deepEqual(await response.json(), {
    todayTotalTokens: 500, allTimeTotalTokens: 1200, requestsToday: 2,
    dailyTokenBudget: 2000, percentUsedToday: 25,
  });
});

test('startup schema creates usage log and messages persist usage counts', async () => {
  const { init } = require('../db/schema');
  const originalExecute = db.execute;
  const statements = [];
  db.execute = async statement => {
    statements.push(statement);
    if (statement === 'PRAGMA table_info(messages)') return { rows: [{ name: 'id' }] };
    if (statement === 'SELECT COUNT(*) AS count FROM messages WHERE conversation_id IS NULL') return { rows: [{ count: 2 }] };
    if (statement === 'PRAGMA table_info(facts)') return { rows: [{ name: 'importance' }] };
    if (typeof statement === 'object' && statement.sql.startsWith('INSERT INTO conversations')) return { lastInsertRowid: 19 };
    return { rows: [] };
  };
  try {
    await init();
    await saveUsage({ model: 'gemini-test', promptTokens: 10, outputTokens: 4, totalTokens: 14 });
    assert.ok(statements.some(sql => String(sql).includes('CREATE TABLE IF NOT EXISTS usage_log')));
    assert.ok(statements.some(sql => String(sql).includes('CREATE TABLE IF NOT EXISTS conversations')));
    assert.ok(statements.some(sql => String(sql).includes('ALTER TABLE reminders ADD COLUMN done')));
    assert.ok(statements.some(item => typeof item === 'object' && item.sql.startsWith('UPDATE messages SET conversation_id')));
    const insert = statements.find(item => typeof item === 'object' && item.sql.startsWith('INSERT INTO usage_log'));
    assert.deepEqual(insert.args, ['gemini-test', 10, 4, 14]);
  } finally { db.execute = originalExecute; }
});

test('chat stream route validates, authenticates, and emits text and final SSE events', async t => {
  const server = createApp('test-secret', undefined, async (message, onText) => {
    assert.equal(message, 'stream me');
    onText('piece');
    return { toolsUsed: ['calculator'], sources: [] };
  }).listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/chat/stream`;
  const unauthorized = await fetch(url, { method: 'POST', body: JSON.stringify({ message: 'stream me' }) });
  assert.equal(unauthorized.status, 401);
  const invalid = await fetch(url, { method: 'POST', headers: { 'x-api-secret': 'test-secret', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(invalid.status, 400);
  const response = await fetch(url, { method: 'POST', headers: { 'x-api-secret': 'test-secret', 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'stream me' }) });
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const body = await response.text();
  assert.match(body, /event: text\ndata: {"text":"piece"}/);
  assert.match(body, /event: final\ndata: {"toolsUsed":\["calculator"\],"sources":\[\]}/);
});

test('chat routes apply separate per-IP rate limits and validation errors are consistent', async t => {
  let chatCalls = 0;
  let streamCalls = 0;
  const server = createApp('rate-secret', async () => { chatCalls += 1; return { reply: 'ok' }; }, async (_message, onText) => {
    streamCalls += 1; onText('ok'); return { toolsUsed: [], sources: [] };
  }, { chatRateLimitMax: 1, streamRateLimitMax: 1, rateLimitWindowMs: 60000 }).listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'x-api-secret': 'rate-secret', 'Content-Type': 'application/json' };
  const invalid = await fetch(`${base}/chat`, { method: 'POST', headers, body: JSON.stringify({ message: '' }) });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, 'VALIDATION_ERROR');
  const chatReq = () => fetch(`${base}/chat`, { method: 'POST', headers, body: JSON.stringify({ message: 'hi' }) });
  assert.equal((await chatReq()).status, 200);
  assert.equal((await chatReq()).status, 429);
  const streamReq = () => fetch(`${base}/chat/stream`, { method: 'POST', headers, body: JSON.stringify({ message: 'hi' }) });
  assert.equal((await streamReq()).status, 200);
  assert.equal((await streamReq()).status, 429);
  assert.equal(chatCalls, 1);
  assert.equal(streamCalls, 1);
});

test('Gemini failures return a short friendly JSON error without provider details', async t => {
  const server = createApp('test-secret', async () => {
    const cause = new Error('Provider request failed for test-key; prompt: Hello');
    cause.status = 503;
    throw new GeminiServiceError(cause);
  }).listen(0);
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-secret': 'test-secret' },
    body: JSON.stringify({ message: 'Hello' }),
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: { code: 'SERVICE_UNAVAILABLE', message: FRIENDLY_ERROR } });
});

test('tool registry disables web search when Tavily is not configured', async () => {
  delete process.env.TAVILY_API_KEY;
  const names = getToolDefinitions().map(tool => tool.name);
  assert.ok(names.includes('calculator'));
  assert.ok(names.includes('save_note'));
  assert.ok(!names.includes('web_search'));
  await assert.rejects(() => executeTool('web_search', { query: 'recent news' }), /unavailable/);
});

test('calculator parses arithmetic without evaluating JavaScript', async () => {
  const result = await executeTool('calculator', { expression: '(2 + 3) * 4 ^ 2' });
  assert.equal(result.result, 80);
  await assert.rejects(() => executeTool('calculator', { expression: 'process.exit()' }));
  await assert.rejects(() => executeTool('calculator', { expression: '4 / 0' }), /zero/);
  for (const expression of ['18% of 2450', '18 percent of 2450', 'What is 18 percent of 2450?', '2450 * 18 / 100']) {
    assert.equal((await executeTool('calculator', { expression })).result, 441);
  }
});

test('current datetime tool reports an Asia/Kolkata ISO timestamp', async () => {
  const result = await executeTool('get_current_datetime');
  assert.equal(result.timeZone, 'Asia/Kolkata');
  assert.match(result.iso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/);
});

test('tool loop executes calls and continues until the model returns text', async () => {
  const turns = [];
  const calls = [];
  const result = await runToolLoop({
    contents: [{ role: 'user', parts: [{ text: 'What is 2 + 2?' }] }],
    tools: [],
    generate: async contents => {
      turns.push(contents);
      if (turns.length === 1) {
        return { candidates: [{ content: { role: 'model', parts: [{
          functionCall: { name: 'web_search', args: { query: 'recent news' } },
        }] } }] };
      }
      return { candidates: [{ content: { parts: [{ text: 'The answer is 4.' }] } }] };
    },
    execute: async (name, args) => {
      calls.push({ name, args });
      return {
        results: [{ title: 'Example story', url: 'https://example.com/story', snippet: 'A short result.' }],
        sources: [{ title: 'Example story', url: 'https://example.com/story' }],
      };
    },
  });

  assert.equal(result.reply, 'The answer is 4.');
  assert.deepEqual(result.toolsUsed, ['web_search']);
  assert.deepEqual(result.sources, [{ title: 'Example story', url: 'https://example.com/story' }]);
  assert.deepEqual(calls, [{ name: 'web_search', args: { query: 'recent news' } }]);
  assert.equal(turns.length, 2);
  assert.equal(turns[1][2].role, 'function');
});

test('tool failures and invalid results are returned to Gemini and safely logged', async () => {
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  const contents = [{ role: 'user', parts: [{ text: 'private full user prompt' }] }];
  let turn = 0;
  try {
    const result = await runToolLoop({
      contents,
      tools: [],
      generate: async () => {
        turn += 1;
        if (turn === 1) return { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'broken_tool', args: { query: 'private tool input' } } }] } }] };
        if (turn === 2) return { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'bad_result', args: {} } }] } }] };
        return { candidates: [{ content: { role: 'model', parts: [{ text: 'I can answer without the tool.' }] } }] };
      },
      execute: async name => {
        if (name === 'broken_tool') {
          const error = new Error('private tool input leaked; token test-key');
          error.status = 503;
          throw error;
        }
        return undefined;
      },
    });

    assert.equal(result.reply, 'I can answer without the tool.');
    const functionTurns = contents.filter(item => item.role === 'function');
    assert.equal(functionTurns.length, 2);
    assert.deepEqual(functionTurns.map(item => item.parts[0].functionResponse.name), ['broken_tool', 'bad_result']);
    assert.deepEqual(functionTurns[0].parts[0].functionResponse.response.error, {
      name: 'Error', message: '[redacted] leaked; token [redacted]', httpStatus: 503,
    });
    assert.equal(JSON.stringify(logs).includes('private full user prompt'), false);
    assert.equal(JSON.stringify(logs).includes('test-key'), false);
  } finally {
    console.error = originalError;
  }
});

test('tool loop stops after five model turns', async () => {
  let calls = 0;
  const result = await runToolLoop({
    contents: [],
    tools: [],
    generate: async () => {
      calls += 1;
      return { candidates: [{ content: { role: 'model', parts: [{
        functionCall: { name: 'calculator', args: { expression: '1 + 1' } },
      }] } }] };
    },
    execute: async () => ({ result: 2 }),
  });

  assert.equal(calls, MAX_TOOL_ITERATIONS);
  assert.match(result.reply, /five tool-call limit/);
});

test('web search sends a basic five-result Tavily request and returns citations', async () => {
  process.env.TAVILY_API_KEY = 'test-tavily-key';
  const originalFetch = global.fetch;
  let request;
  global.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      json: async () => ({
        results: Array.from({ length: 6 }, (_, index) => ({
          title: `Result ${index + 1}`,
          url: `https://example.com/${index + 1}`,
          content: 'Short result snippet',
        })),
      }),
    };
  };

  try {
    const result = await executeTool('web_search', { query: 'latest test news' });
    const body = JSON.parse(request.options.body);
    assert.equal(request.url, 'https://api.tavily.com/search');
    assert.equal(request.options.headers.Authorization, 'Bearer test-tavily-key');
    assert.equal(body.search_depth, 'basic');
    assert.equal(body.max_results, 5);
    assert.equal(result.results.length, 5);
    assert.deepEqual(result.sources[0], { title: 'Result 1', url: 'https://example.com/1' });
  } finally {
    global.fetch = originalFetch;
    delete process.env.TAVILY_API_KEY;
  }
});

test('Gemini chat sends tool declarations and completes a function call turn', async () => {
  const originalFetch = global.fetch;
  const requestBodies = [];
  global.fetch = async (url, options) => {
    requestBodies.push({ url, body: JSON.parse(options.body) });
    const content = requestBodies.length === 1
      ? { role: 'model', parts: [{ functionCall: { name: 'calculator', args: { expression: '6 * 7' } } }] }
      : { role: 'model', parts: [{ text: '42' }] };
    return { ok: true, json: async () => ({ candidates: [{ content }] }) };
  };

  try {
    const result = await chatWithTools([{ role: 'user', text: 'What is 6 times 7?' }], 'Use tools when helpful.');
    assert.equal(requestBodies.length, 2);
    assert.match(requestBodies[0].url, /models\/gemini-3\.1-flash-lite:generateContent/);
    assert.ok(requestBodies[0].body.tools[0].functionDeclarations.some(tool => tool.name === 'calculator'));
    assert.equal(requestBodies[1].body.contents.at(-1).role, 'function');
    assert.equal(result.reply, '42');
    assert.deepEqual(result.toolsUsed, ['calculator']);
    assert.deepEqual(result.sources, []);
  } finally {
    global.fetch = originalFetch;
  }
});

test('tool-loop response adds usage metadata across mocked Gemini calls', async () => {
  const originalFetch = global.fetch;
  let request = 0;
  global.fetch = async () => {
    request += 1;
    const content = request === 1
      ? { role: 'model', parts: [{ functionCall: { name: 'calculator', args: { expression: '3 * 4' } } }] }
      : { role: 'model', parts: [{ text: '12' }] };
    const usageMetadata = request === 1
      ? { promptTokenCount: 20, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 25 }
      : { promptTokenCount: 30, candidatesTokenCount: 4, thoughtsTokenCount: 1, totalTokenCount: 35 };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content }], usageMetadata }) };
  };
  try {
    const { chatWithTools } = require('../services/geminiService');
    const result = await chatWithTools([{ role: 'user', text: '3 times 4' }]);
    assert.equal(request, 2);
    assert.deepEqual(result.usage, { promptTokens: 50, outputTokens: 10, totalTokens: 60, model: 'gemini-3.1-flash-lite' });
  } finally { global.fetch = originalFetch; }
});

test('Gemini retries embedding requests three times with exponential jitter', async () => {
  const statuses = [429, 503, 200];
  const delays = [];
  let calls = 0;
  const client = createGeminiClient({
    fetchImpl: async () => {
      calls += 1;
      const status = statuses.shift();
      return {
        ok: status === 200,
        status,
        json: async () => status === 200
          ? { embedding: { values: [0.1, 0.2] } }
          : {},
      };
    },
    sleep: async milliseconds => delays.push(milliseconds),
    random: () => 0.5,
  });

  const embedding = await client.embed('sample text');
  assert.deepEqual(embedding, [0.1, 0.2]);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [350, 650]);
});

test('Gemini does not retry permanent client errors', async () => {
  delete process.env.GEMINI_FALLBACK_MODEL;
  let calls = 0;
  const client = createGeminiClient({
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 400, json: async () => ({}) };
    },
    sleep: async () => assert.fail('A client error must not be retried.'),
  });

  await assert.rejects(() => client.embed('sample text'), error => (
    error instanceof GeminiServiceError && error.message === FRIENDLY_ERROR
  ));
  assert.equal(calls, 1);
});

test('Gemini retries chat, then uses the configured fallback model once', async () => {
  process.env.GEMINI_FALLBACK_MODEL = 'gemini-test-fallback';
  const calls = [];
  const delays = [];
  const client = createGeminiClient({
    fetchImpl: async url => {
      calls.push(url);
      if (url.includes('gemini-test-fallback')) {
        return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Recovered.' }] } }] }) };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    },
    sleep: async milliseconds => delays.push(milliseconds),
    random: () => 0,
  });

  try {
    const reply = await client.chat([{ role: 'user', text: 'Hello' }]);
    assert.equal(reply, 'Recovered.');
    assert.equal(calls.length, 4);
    assert.equal(calls.filter(url => url.includes('gemini-test-fallback')).length, 1);
    assert.deepEqual(delays, [300, 600]);
  } finally {
    delete process.env.GEMINI_FALLBACK_MODEL;
  }
});

test('Gemini retries chat 404 responses, then switches to fallback model', async () => {
  process.env.GEMINI_FALLBACK_MODEL = 'gemini-test-fallback';
  const calls = [];
  const client = createGeminiClient({
    fetchImpl: async url => {
      calls.push(url);
      return url.includes('gemini-test-fallback')
        ? { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Recovered from 404.' }] } }] }) }
        : { ok: false, status: 404, json: async () => ({}) };
    }, sleep: async () => {}, random: () => 0,
  });
  try {
    assert.equal(await client.chat([{ role: 'user', text: 'hello' }]), 'Recovered from 404.');
    assert.equal(calls.length, 4);
    assert.equal(calls.filter(url => url.includes('gemini-test-fallback')).length, 1);
  } finally { delete process.env.GEMINI_FALLBACK_MODEL; }
});

test('Gemini tool loop falls back after primary retries and keeps using fallback', async () => {
  process.env.GEMINI_FALLBACK_MODEL = 'gemini-test-fallback';
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async url => {
    requests.push(url);
    if (url.includes('gemini-3.1-flash-lite')) return { ok: false, status: 503, json: async () => ({}) };
    const functionTurn = requests.filter(requestUrl => requestUrl.includes('gemini-test-fallback')).length;
    const content = functionTurn === 1
      ? { role: 'model', parts: [{ functionCall: { name: 'calculator', args: { expression: '2 + 2' } } }] }
      : { role: 'model', parts: [{ text: '4' }] };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content }] }) };
  };
  try {
    const client = createGeminiClient({ fetchImpl: global.fetch, sleep: async () => {}, random: () => 0 });
    const result = await client.chatWithTools([{ role: 'user', text: 'What is 2+2?' }]);
    assert.equal(result.reply, '4');
    assert.equal(requests.filter(url => url.includes('gemini-3.1-flash-lite')).length, 3);
    assert.equal(requests.filter(url => url.includes('gemini-test-fallback')).length, 2);
  } finally {
    global.fetch = originalFetch;
    delete process.env.GEMINI_FALLBACK_MODEL;
  }
});

test('Gemini streaming client emits mocked text chunks and returns final metadata', async () => {
  const chunks = [
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hello ' }] } }] })}\n\n`,
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'there.' }] } }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2, thoughtsTokenCount: 1, totalTokenCount: 11 } })}\n\n`,
  ].join('');
  const client = createGeminiClient({
    fetchImpl: async url => {
      const parsed = new URL(url);
      assert.equal(parsed.pathname, '/v1beta/models/gemini-3.1-flash-lite:streamGenerateContent');
      assert.equal(parsed.searchParams.get('alt'), 'sse');
      assert.equal(parsed.searchParams.get('key'), 'test-key');
      return { ok: true, status: 200, body: new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(chunks)); controller.close(); },
      }) };
    },
  });
  const streamed = [];
  const result = await client.streamChatWithTools([{ role: 'user', text: 'Say hello' }], '', value => streamed.push(value));
  assert.deepEqual(streamed, ['Hello ', 'there.']);
  assert.equal(result.reply, 'Hello there.');
  assert.deepEqual(result.toolsUsed, []);
  assert.deepEqual(result.sources, []);
  assert.deepEqual(result.usage, { promptTokens: 8, outputTokens: 3, totalTokens: 11, model: 'gemini-3.1-flash-lite' });
});

test('streaming 404 logs a secret-free path and switches to fallback model', async () => {
  process.env.GEMINI_FALLBACK_MODEL = 'gemini-stream-fallback';
  const requests = [];
  const client = createGeminiClient({
    fetchImpl: async url => {
      requests.push(url);
      if (url.includes('gemini-3.1-flash-lite')) return { ok: false, status: 404 };
      return { ok: true, body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Fallback works.' }] } }] })}\n\n`));
          controller.close();
        },
      }) };
    },
  });
  try {
    const result = await client.streamChatWithTools([{ role: 'user', text: 'hello' }], '', () => {});
    assert.equal(result.reply, 'Fallback works.');
    assert.equal(requests.length, 4);
    assert.ok(requests[3].includes('gemini-stream-fallback'));
  } finally {
    delete process.env.GEMINI_FALLBACK_MODEL;
  }
});

test('Gemini returns a friendly service error when primary and fallback fail', async () => {
  process.env.GEMINI_FALLBACK_MODEL = 'gemini-test-fallback';
  const calls = [];
  const client = createGeminiClient({
    fetchImpl: async url => {
      calls.push(url);
      return { ok: false, status: url.includes('gemini-test-fallback') ? 500 : 503, json: async () => ({ secret: 'not surfaced' }) };
    },
    sleep: async () => {},
    random: () => 0,
  });

  try {
    await assert.rejects(
      () => client.chat([{ role: 'user', text: 'Hello' }]),
      error => error instanceof GeminiServiceError && error.message === FRIENDLY_ERROR,
    );
    assert.equal(calls.length, 4);
    assert.equal(calls.filter(url => url.includes('gemini-test-fallback')).length, 1);
  } finally {
    delete process.env.GEMINI_FALLBACK_MODEL;
  }
});

test('notes and reminders are stored through database queries', async () => {
  const originalExecute = db.execute;
  const statements = [];
  db.execute = async statement => {
    statements.push(statement);
    if (typeof statement === 'object' && statement.sql.startsWith('INSERT INTO notes')) {
      return { lastInsertRowid: 5n };
    }
    return { rows: [] };
  };

  try {
    const note = await executeTool('save_note', { content: 'Pick up groceries' });
    const notes = await executeTool('list_notes');
    const reminder = await executeTool('create_reminder', {
      content: 'Call home',
      due_at: '2026-12-09T09:00:00+05:30',
    });
    const reminders = await executeTool('list_reminders');

    assert.equal(note.id, 5);
    assert.deepEqual(notes, []);
    assert.equal(reminder.content, 'Call home');
    assert.deepEqual(reminders, []);
    assert.equal(statements.length, 4);
    assert.match(statements[0].sql, /INSERT INTO notes/);
    assert.match(statements[2].sql, /INSERT INTO reminders/);
  } finally {
    db.execute = originalExecute;
  }
});
