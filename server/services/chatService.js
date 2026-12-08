const { chatWithTools, streamChatWithTools } = require('./geminiService');
const { saveMessage, getRecentMessages, saveFact, getRelevantFacts, getConversationSummary, summarizeOlderConversation, saveUsage } = require('./memoryService');
const { extractFacts } = require('./factExtractionService');
const { logger } = require('../utils/logger');

const SYSTEM_PROMPT = "You are Sanjay's personal AI assistant. You are helpful, direct, and remember things about him across conversations. Use the relevant memories provided to personalize your answers, but don't force them in if irrelevant.";
const TOOL_USAGE_PROMPT = 'Use available tools when they help answer the user. Use web_search for current information, get_current_datetime to resolve dates in Asia/Kolkata, and calculator for arithmetic. Save notes or create reminders only when the user asks you to remember something or set a reminder.';

async function sendChatMessage(message) {
  const [relevantFacts, recentMessages, conversationSummary] = await Promise.all([
    getRelevantFacts(message, 5),
    getRecentMessages(8),
    getConversationSummary(),
  ]);

  let systemInstruction = `${SYSTEM_PROMPT}\n\n${TOOL_USAGE_PROMPT}`;
  if (relevantFacts.length > 0) {
    systemInstruction += `\n\nRelevant things you know about Sanjay:\n- ${relevantFacts.join('\n- ')}`;
  }
  if (conversationSummary) systemInstruction += `\n\nConversation summary:\n${conversationSummary}`;

  const history = recentMessages.map(item => ({
    role: item.role === 'assistant' ? 'model' : 'user',
    text: item.content,
  }));
  history.push({ role: 'user', text: message });

  const result = await chatWithTools(history, systemInstruction);
  const { reply } = result;
  await saveMessage('user', message);
  await saveMessage('assistant', reply);
  await saveUsage(result.usage);
  await summarizeOlderConversation().catch(error => logger.warn({ errorName: error.name }, 'Conversation summarization failed'));

  extractFacts(message)
    .then(facts => Promise.all(facts.map(fact => saveFact(fact.content, fact.importance))))
    .catch(error => logger.warn({ errorName: error.name }, 'Fact extraction/save failed'));

  return { reply, toolsUsed: result.toolsUsed, sources: result.sources, usage: result.usage };
}

async function streamChatMessage(message, onText) {
  const [relevantFacts, recentMessages, conversationSummary] = await Promise.all([
    getRelevantFacts(message, 5), getRecentMessages(8), getConversationSummary(),
  ]);
  let systemInstruction = `${SYSTEM_PROMPT}\n\n${TOOL_USAGE_PROMPT}`;
  if (relevantFacts.length) systemInstruction += `\n\nRelevant things you know about Sanjay:\n- ${relevantFacts.join('\n- ')}`;
  if (conversationSummary) systemInstruction += `\n\nConversation summary:\n${conversationSummary}`;
  const history = recentMessages.map(item => ({ role: item.role === 'assistant' ? 'model' : 'user', text: item.content }));
  history.push({ role: 'user', text: message });
  const result = await streamChatWithTools(history, systemInstruction, onText);
  await saveMessage('user', message);
  await saveMessage('assistant', result.reply);
  await saveUsage(result.usage);
  await summarizeOlderConversation().catch(error => logger.warn({ errorName: error.name }, 'Conversation summarization failed'));
  extractFacts(message).then(facts => Promise.all(facts.map(fact => saveFact(fact.content, fact.importance))))
    .catch(error => logger.warn({ errorName: error.name }, 'Fact extraction/save failed'));
  return { toolsUsed: result.toolsUsed, sources: result.sources, usage: result.usage };
}

module.exports = { sendChatMessage, streamChatMessage };
