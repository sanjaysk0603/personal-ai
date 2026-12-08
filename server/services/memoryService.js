const { db } = require('../db/client');
const { embed } = require('./geminiService');
const { cosineSimilarity } = require('../utils/cosineSimilarity');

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

async function saveFact(content) {
  const vector = await embed(content);
  await db.execute({
    sql: 'INSERT INTO facts (content, embedding) VALUES (?, ?)',
    args: [content, JSON.stringify(vector)],
  });
}

async function getRelevantFacts(query, topK = 5) {
  const queryVector = await embed(query);
  const result = await db.execute('SELECT content, embedding FROM facts');
  const scored = result.rows.map(fact => ({
    content: fact.content,
    score: cosineSimilarity(queryVector, JSON.parse(fact.embedding)),
  }));

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map(fact => fact.content);
}

module.exports = { saveMessage, getRecentMessages, saveFact, getRelevantFacts };
