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

module.exports = { saveMessage, getRecentMessages, saveFact, getRelevantFacts, listMemories, deleteMemory, forgetMemories, getProfile, getConversationSummary, summarizeOlderConversation };
