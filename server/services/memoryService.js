const { db } = require('../db/client');
const { embed, chat } = require('./geminiService');
const { cosineSimilarity } = require('../utils/cosineSimilarity');
const DUPLICATE_THRESHOLD = 0.86;

async function saveMessage(role, content, conversationId) {
  await db.execute({
    sql: 'INSERT INTO messages (role, content, conversation_id) VALUES (?, ?, ?)',
    args: [role, content, conversationId],
  });
}

async function getRecentMessages(limit = 8, conversationId) {
  const result = await db.execute({
    sql: 'SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?',
    args: [conversationId, limit],
  });
  return result.rows.reverse();
}

function getConversationTitle(message) {
  return message.trim().slice(0, 40) || 'New conversation';
}

async function createConversation(title = 'New conversation') {
  const result = await db.execute({ sql: 'INSERT INTO conversations (title) VALUES (?)', args: [title.slice(0, 120)] });
  return Number(result.lastInsertRowid);
}

async function findConversation(id) {
  const result = await db.execute({ sql: 'SELECT id, title, created_at, updated_at FROM conversations WHERE id = ?', args: [id] });
  return result.rows[0] || null;
}

async function touchConversation(id) {
  await db.execute({ sql: "UPDATE conversations SET updated_at = datetime('now') WHERE id = ?", args: [id] });
}

async function listConversations() {
  const result = await db.execute(`
    SELECT c.id, c.title, c.updated_at,
      (SELECT content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message_preview
    FROM conversations c ORDER BY c.updated_at DESC, c.id DESC
  `);
  return result.rows.map(row => {
    const normalized = String(row.last_message_preview || '').replace(/\s+/g, ' ').trim();
    const preview = normalized.length > 80 ? `${normalized.slice(0, 79).trimEnd()}…` : normalized;
    return {
      ...row,
      last_message_preview: preview,
      lastMessagePreview: preview,
      updatedAt: row.updated_at,
    };
  });
}

async function renameConversation(id, title) {
  const result = await db.execute({ sql: 'UPDATE conversations SET title = ?, updated_at = datetime(\'now\') WHERE id = ?', args: [title, id] });
  return Number(result.rowsAffected || 0) > 0;
}

async function deleteConversation(id) {
  await db.execute({ sql: 'DELETE FROM messages WHERE conversation_id = ?', args: [id] });
  const result = await db.execute({ sql: 'DELETE FROM conversations WHERE id = ?', args: [id] });
  return Number(result.rowsAffected || 0) > 0;
}

async function getConversationMessages(id, limit = 50, before) {
  const query = before
    ? { sql: 'SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', args: [id, before, limit] }
    : { sql: 'SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', args: [id, limit] };
  const result = await db.execute(query);
  return result.rows.reverse();
}

async function listNotes() {
  const result = await db.execute('SELECT id, content AS text, created_at AS createdAt FROM notes ORDER BY id DESC');
  return result.rows;
}

async function deleteNote(id) {
  const result = await db.execute({ sql: 'DELETE FROM notes WHERE id = ?', args: [id] });
  return Number(result.rowsAffected || 0) > 0;
}

async function listReminders() {
  const result = await db.execute('SELECT id, content AS text, due_at AS dueAt, done FROM reminders ORDER BY due_at ASC');
  return result.rows.map(row => ({ ...row, done: Boolean(row.done) }));
}

async function createReminder(text, dueAt) {
  const result = await db.execute({ sql: 'INSERT INTO reminders (content, due_at, done) VALUES (?, ?, 0)', args: [text, dueAt] });
  return Number(result.lastInsertRowid);
}

async function updateReminder(id, values) {
  const existing = await db.execute({ sql: 'SELECT id, content AS text, due_at AS dueAt, done FROM reminders WHERE id = ?', args: [id] });
  if (!existing.rows.length) return null;
  const current = existing.rows[0];
  const text = values.text ?? current.text;
  const dueAt = values.dueAt ?? current.dueAt;
  const done = values.done ?? Boolean(current.done);
  await db.execute({ sql: 'UPDATE reminders SET content = ?, due_at = ?, done = ? WHERE id = ?', args: [text, dueAt, done ? 1 : 0, id] });
  return { id, text, dueAt, done };
}

async function deleteReminder(id) {
  const result = await db.execute({ sql: 'DELETE FROM reminders WHERE id = ?', args: [id] });
  return Number(result.rowsAffected || 0) > 0;
}

async function exportData(conversationId) {
  const conversations = conversationId === undefined
    ? await db.execute('SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM conversations ORDER BY id')
    : await db.execute({ sql: 'SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM conversations WHERE id = ?', args: [conversationId] });
  const messages = conversationId === undefined
    ? await db.execute('SELECT id, conversation_id AS conversationId, role, content, created_at AS createdAt FROM messages ORDER BY id')
    : await db.execute({ sql: 'SELECT id, conversation_id AS conversationId, role, content, created_at AS createdAt FROM messages WHERE conversation_id = ? ORDER BY id', args: [conversationId] });
  const [facts, notes, reminders] = await Promise.all([
    db.execute('SELECT id, content, importance, created_at AS createdAt FROM facts ORDER BY id'),
    db.execute('SELECT id, content AS text, created_at AS createdAt FROM notes ORDER BY id'),
    db.execute('SELECT id, content AS text, due_at AS dueAt, done, created_at AS createdAt FROM reminders ORDER BY id'),
  ]);
  return {
    conversations: conversations.rows, messages: messages.rows, facts: facts.rows,
    notes: notes.rows, reminders: reminders.rows.map(row => ({ ...row, done: Boolean(row.done) })),
  };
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
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const currentDate = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
  const utcMidnightGuess = Date.UTC(Number(currentDate.year), Number(currentDate.month) - 1, Number(currentDate.day));
  const localAtGuess = Object.fromEntries(formatter.formatToParts(new Date(utcMidnightGuess)).map(part => [part.type, part.value]));
  const representedUtc = Date.UTC(
    Number(localAtGuess.year), Number(localAtGuess.month) - 1, Number(localAtGuess.day),
    Number(localAtGuess.hour), Number(localAtGuess.minute), Number(localAtGuess.second),
  );
  return new Date(utcMidnightGuess - (representedUtc - utcMidnightGuess)).toISOString();
}

async function getUsageStats(dailyTokenBudget, percentEnabled, now = new Date()) {
  const midnight = losAngelesMidnight(now);
  const result = await db.execute({
    sql: `SELECT
      COALESCE(SUM(CASE WHEN datetime(timestamp) >= datetime(?) THEN total_tokens ELSE 0 END), 0) AS today,
      COALESCE(SUM(total_tokens), 0) AS all_time,
      COALESCE(SUM(CASE WHEN datetime(timestamp) >= datetime(?) THEN 1 ELSE 0 END), 0) AS requests_today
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
    percentUsedToday: percentEnabled && Number.isFinite(dailyTokenBudget) && dailyTokenBudget > 0
      ? Math.round((today / dailyTokenBudget) * 1000) / 10
      : null,
  };
}

function dateInKolkata(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const date = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${date.year}-${date.month}-${date.day}`;
}

async function getBriefing(now = new Date()) {
  const today = dateInKolkata(now);
  const reminders = await listReminders();
  const active = reminders.filter(reminder => !reminder.done && !Number.isNaN(Date.parse(reminder.dueAt)));
  const dueToday = active.filter(reminder => dateInKolkata(new Date(reminder.dueAt)) === today);
  const overdue = active.filter(reminder => dateInKolkata(new Date(reminder.dueAt)) < today);
  return { date: today, remindersDueToday: dueToday, overdueReminders: overdue, counts: { dueToday: dueToday.length, overdue: overdue.length } };
}

module.exports = { saveMessage, getRecentMessages, createConversation, findConversation, getConversationTitle, touchConversation, listConversations, renameConversation, deleteConversation, getConversationMessages, listNotes, deleteNote, listReminders, createReminder, updateReminder, deleteReminder, exportData, getBriefing, saveFact, getRelevantFacts, listMemories, deleteMemory, forgetMemories, getProfile, getConversationSummary, summarizeOlderConversation, saveUsage, getUsageStats, losAngelesMidnight };
