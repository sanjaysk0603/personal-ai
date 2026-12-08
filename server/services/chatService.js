const { chat } = require('./geminiService');
const { saveMessage, getRecentMessages, saveFact, getRelevantFacts } = require('./memoryService');
const { extractFacts } = require('./factExtractionService');

const SYSTEM_PROMPT = "You are Sanjay's personal AI assistant. You are helpful, direct, and remember things about him across conversations. Use the relevant memories provided to personalize your answers, but don't force them in if irrelevant.";

async function sendChatMessage(message) {
  const [relevantFacts, recentMessages] = await Promise.all([
    getRelevantFacts(message, 5),
    getRecentMessages(8),
  ]);

  let systemInstruction = SYSTEM_PROMPT;
  if (relevantFacts.length > 0) {
    systemInstruction += `\n\nRelevant things you know about Sanjay:\n- ${relevantFacts.join('\n- ')}`;
  }

  const history = recentMessages.map(item => ({
    role: item.role === 'assistant' ? 'model' : 'user',
    text: item.content,
  }));
  history.push({ role: 'user', text: message });

  const reply = await chat(history, systemInstruction);
  await saveMessage('user', message);
  await saveMessage('assistant', reply);

  extractFacts(message)
    .then(facts => Promise.all(facts.map(saveFact)))
    .catch(error => console.warn('Fact extraction/save failed:', error.message));

  return reply;
}

module.exports = { sendChatMessage };
