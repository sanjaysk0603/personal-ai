const { chat } = require('./geminiService');

const EXTRACT_PROMPT = `You extract durable, worth-remembering facts about the user from their message.
Rules:
- Only extract facts that would still be true/relevant weeks or months from now (preferences, ongoing projects, personal details, decisions, plans).
- Ignore one-off questions, small talk, or anything purely about right now.
- Return ONLY a JSON array of objects with "content" and integer "importance" (1-5). Example: [{"content":"Learning React Native","importance":4}]
- If there's nothing worth remembering, return an empty array: []`;

async function extractFacts(userMessage) {
  const raw = await chat([{ role: 'user', text: userMessage }], EXTRACT_PROMPT);

  try {
    const cleaned = raw.trim().replace(/^```json\s*/i, '').replace(/```$/, '');
    const facts = JSON.parse(cleaned);
    if (!Array.isArray(facts)) return [];
    return facts.map(fact => typeof fact === 'string'
      ? { content: fact, importance: 3 }
      : { content: String(fact.content || ''), importance: Math.min(5, Math.max(1, Number(fact.importance) || 3)) })
      .filter(fact => fact.content.trim());
  } catch {
    console.warn('Fact extraction: could not parse response, skipping.');
    return [];
  }
}

module.exports = { extractFacts };
