const { db } = require('../db/client');
const { embed, chat } = require('./geminiService');
const { cosineSimilarity } = require('../utils/cosineSimilarity');
const DUPLICATE_THRESHOLD = 0.86;

async function saveMessage(role, content) {
  await db.execute({
    sql: 'INSERT INTO messages (role, content) VALUES (?, ?)',
    args: [role, content],
  });
}

async function getRecentMessages(limit = 8) {
  const result = await db.execute({
    sql: 'SELECT role, content FROM messages ORDER BY id DESC LIMIT ?',
    args: [limit],
  });
  return result.rows.reverse();
}

async function saveFact(content, importance = 3) {
  const vector = await embed(content);
  const existing = await db.execute('SELECT id, embedding FROM facts');
  const match = existing.rows.map(row => ({
    id: row.id,
    score: cosineSimilarity(vector, JSON.parse(row.embedding)),
  })).sort((a, b) => b.score - a.score)[0];
  if (match && match.score >= DUPLICATE_THRESHOLD) {
    await db.execute({
      sql: 'UPDATE facts SET content = ?, embedding = ?, importance = ? WHERE id = ?',
      args: [content, JSON.stringify(vector), clampImportance(importance), match.id],
    });
    return { id: match.id, updated: true };
  }
  const inserted = await db.execute({
    sql: 'INSERT INTO facts (content, embedding, importance) VALUES (?, ?, ?)',
    args: [content, JSON.stringify(vector), clampImportance(importance)],
  });
  return { id: Number(inserted.lastInsertRowid), updated: false };
}

function clampImportance(value) {
  return Math.min(5, Math.max(1, Number.isInteger(value) ? value : 3));
}

async function getRelevantFacts(query, topK = 5) {
  const queryVector = await embed(query);
  const result = await db.execute('SELECT id, content, embedding, importance, created_at FROM facts');
  const scored = result.rows.map(fact => ({
    id: fact.id,
    content: fact.content,
    similarity: cosineSimilarity(queryVector, JSON.parse(fact.embedding)),
    importance: Number(fact.importance || 3),
    createdAt: fact.created_at,
  }));
  scored.forEach(item => {
    const ageDays = Math.max(0, (Date.now() - (Date.parse(item.createdAt) || Date.now())) / 86400000);
    item.rank = item.similarity * 0.7 + item.importance / 5 * 0.2 + 0.1 / (1 + ageDays / 30);
  });
  scored.sort((a, b) => b.rank - a.rank);
  return scored.slice(0, topK).map(fact => fact.content);
}

async function listMemories() {
  const result = await db.execute('SELECT id, content, importance, created_at AS createdAt FROM facts ORDER BY created_at DESC');
  return result.rows;
}

async function deleteMemory(id) {
  await db.execute({ sql: 'DELETE FROM facts WHERE id = ?', args: [id] });
}

async function forgetMemories(query) {
  const vector = await embed(query);
  const rows = await db.execute('SELECT id, embedding FROM facts');
  const matches = rows.rows.filter(row => cosineSimilarity(vector, JSON.parse(row.embedding)) >= DUPLICATE_THRESHOLD);
  for (const match of matches) await deleteMemory(match.id);
  return matches.length;
}

async function getProfile() {
  const [facts, summary] = await Promise.all([
    listMemories(),
    db.execute('SELECT content FROM conversation_summaries ORDER BY id DESC LIMIT 1'),
  ]);
  return { summary: summary.rows[0]?.content || '', facts: facts.slice(0, 20).map(item => item.content) };
}

async function getConversationSummary() {
  const result = await db.execute('SELECT content FROM conversation_summaries ORDER BY id DESC LIMIT 1');
  return result.rows[0]?.content || '';
}

async function summarizeOlderConversation(threshold = 40, retainRecent = 8) {
  const countResult = await db.execute('SELECT COUNT(*) AS count FROM messages');
  if (Number(countResult.rows[0]?.count || 0) <= threshold) return;
  const summaryResult = await db.execute('SELECT content, through_message_id FROM conversation_summaries ORDER BY id DESC LIMIT 1');
  const throughId = Number(summaryResult.rows[0]?.through_message_id || 0);
  const older = await db.execute({
    sql: 'SELECT id, role, content FROM messages WHERE id > ? ORDER BY id DESC LIMIT -1 OFFSET ?',
    args: [throughId, retainRecent],
  });
  if (!older.rows.length) return;
  const messages = older.rows.reverse();
  const transcript = [summaryResult.rows[0]?.content, ...messages.map(item => `${item.role}: ${item.content}`)].filter(Boolean).join('\n');
  const summarized = await chat([{ role: 'user', text: transcript }], 'Summarize durable context about the user and ongoing conversations in a concise paragraph.');
  if (!summarized.trim()) return;
  const throughMessageId = Math.max(...messages.map(item => Number(item.id)));
  await db.execute({
    sql: 'INSERT INTO conversation_summaries (content, through_message_id) VALUES (?, ?)',
    args: [summarized.trim(), throughMessageId],
  });
}

async function saveUsage(usage) {
  if (!usage) return;
  await db.execute({
    sql: 'INSERT INTO usage_log (model, prompt_tokens, output_tokens, total_tokens) VALUES (?, ?, ?, ?)',
    args: [usage.model || 'unknown', usage.promptTokens || 0, usage.outputTokens || 0, usage.totalTokens || 0],
  });
}

function losAngelesMidnight(now = new Date()) {
  const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', timeZoneName: 'longOffset' }).formatToParts(now);
  const date = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
  const [, sign, hours, minutes = '0'] = date.timeZoneName.match(/GMT([+-])(\d{2}):(\d{2})/) || [];
  const offsetMinutes = (Number(hours || 0) * 60 + Number(minutes)) * (sign === '-' ? -1 : 1);
  return new Date(Date.UTC(Number(date.year), Number(date.month) - 1, Number(date.day)) - offsetMinutes * 60000).toISOString();
}

async function getUsageStats(dailyTokenBudget, percentEnabled) {
  const midnight = losAngelesMidnight();
  const result = await db.execute({
    sql: `SELECT
      COALESCE(SUM(CASE WHEN timestamp >= ? THEN total_tokens ELSE 0 END), 0) AS today,
      COALESCE(SUM(total_tokens), 0) AS all_time,
      COALESCE(SUM(CASE WHEN timestamp >= ? THEN 1 ELSE 0 END), 0) AS requests_today
      FROM usage_log`,
    args: [midnight, midnight],
  });
  const row = result.rows[0] || {};
  const today = Number(row.today || 0);
  return {
    todayTotalTokens: today,
    allTimeTotalTokens: Number(row.all_time || 0),
    requestsToday: Number(row.requests_today || 0),
    dailyTokenBudget,
    percentUsedToday: percentEnabled && dailyTokenBudget > 0 ? Math.round((today / dailyTokenBudget) * 10000) / 100 : null,
  };
}

module.exports = { saveMessage, getRecentMessages, saveFact, getRelevantFacts, listMemories, deleteMemory, forgetMemories, getProfile, getConversationSummary, summarizeOlderConversation, saveUsage, getUsageStats, losAngelesMidnight };
