const { chatWithTools, streamChatWithTools } = require('./geminiService');
const {
  saveMessage, getRecentMessages, saveFact, getRelevantFacts, getConversationSummary,
  summarizeOlderConversation, saveUsage, createConversation, findConversation,
  getConversationTitle, touchConversation,
} = require('./memoryService');
const { extractFacts } = require('./factExtractionService');
const { logger } = require('../utils/logger');

const SYSTEM_PROMPT = "You are Sanjay's personal AI assistant. You are helpful, direct, and remember things about him across conversations. Use the relevant memories provided to personalize your answers, but don't force them in if irrelevant.";
const TOOL_USAGE_PROMPT = 'Use available tools when they help answer the user. Use web_search for current information, get_current_datetime to resolve dates in Asia/Kolkata, and calculator for arithmetic. Save notes or create reminders only when the user asks you to remember something or set a reminder.';

function createChatService(overrides = {}) {
const services = {
  chatWithTools, streamChatWithTools, saveMessage, getRecentMessages, saveFact, getRelevantFacts,
  getConversationSummary, summarizeOlderConversation, saveUsage, createConversation, findConversation,
  getConversationTitle, touchConversation, extractFacts,
  ...overrides,
};

async function prepareChat(message, options) {
  let conversationId = options.conversationId;
  if (!options.privateMode) {
    if (conversationId === undefined) conversationId = await services.createConversation(services.getConversationTitle(message));
    else if (!await services.findConversation(conversationId)) throw Object.assign(new Error('Conversation not found.'), { status: 404 });
  } else if (conversationId !== undefined && !await services.findConversation(conversationId)) {
    throw Object.assign(new Error('Conversation not found.'), { status: 404 });
  }

  const [relevantFacts, recentMessages, conversationSummary] = await Promise.all([
    services.getRelevantFacts(message, 5),
    conversationId === undefined ? Promise.resolve([]) : services.getRecentMessages(8, conversationId),
    services.getConversationSummary(),
  ]);
  let systemInstruction = `${SYSTEM_PROMPT}\n\n${TOOL_USAGE_PROMPT}`;
  if (relevantFacts.length) systemInstruction += `\n\nRelevant things you know about Sanjay:\n- ${relevantFacts.join('\n- ')}`;
  if (conversationSummary) systemInstruction += `\n\nConversation summary:\n${conversationSummary}`;
  const history = recentMessages.map(item => ({ role: item.role === 'assistant' ? 'model' : 'user', text: item.content }));
  const images = options.images || [];
  history.push({
    role: 'user', text: message,
    parts: [...images.map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data } })), { text: message }],
  });
  return { conversationId, history, systemInstruction };
}

async function persistResult(message, result, conversationId, privateMode, images = []) {
  if (!privateMode) {
    const storedMessage = `${message}${images.length ? '\n[image attached]' : ''}`;
    await services.saveMessage('user', storedMessage, conversationId);
    await services.saveMessage('assistant', result.reply, conversationId);
    await services.touchConversation(conversationId);
    await services.summarizeOlderConversation().catch(error => logger.warn({ errorName: error.name }, 'Conversation summarization failed'));
    services.extractFacts(message).then(facts => Promise.all(facts.map(fact => services.saveFact(fact.content, fact.importance))))
      .catch(error => logger.warn({ errorName: error.name }, 'Fact extraction/save failed'));
  }
  await services.saveUsage(result.usage);
}

async function sendChatMessage(message, { conversationId, private: privateMode = false, images = [] } = {}) {
  const context = await prepareChat(message, { conversationId, privateMode, images });
  const result = await services.chatWithTools(context.history, context.systemInstruction, { privateMode });
  await persistResult(message, result, context.conversationId, privateMode, images);
  return { reply: result.reply, toolsUsed: result.toolsUsed, sources: result.sources, usage: result.usage, conversationId: context.conversationId ?? null };
}

async function streamChatMessage(message, onText, { conversationId, private: privateMode = false, images = [] } = {}) {
  const context = await prepareChat(message, { conversationId, privateMode, images });
  const result = await services.streamChatWithTools(context.history, context.systemInstruction, onText, { privateMode });
  await persistResult(message, result, context.conversationId, privateMode, images);
  return { toolsUsed: result.toolsUsed, sources: result.sources, usage: result.usage, conversationId: context.conversationId ?? null };
}

return { sendChatMessage, streamChatMessage };
}

const defaultService = createChatService();
module.exports = { ...defaultService, createChatService };
