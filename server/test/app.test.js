const test = require('node:test');
const assert = require('node:assert/strict');
const { getConfig } = require('../config/env');

process.env.TURSO_DATABASE_URL = 'libsql://localhost';
process.env.TURSO_AUTH_TOKEN = 'test-token';
process.env.GEMINI_API_KEY = 'test-key';

const { createApp } = require('../app');
const { db } = require('../db/client');
const { getToolDefinitions, executeTool } = require('../tools');
const { runToolLoop, MAX_TOOL_ITERATIONS } = require('../services/toolLoop');
const { chatWithTools } = require('../services/geminiService');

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
