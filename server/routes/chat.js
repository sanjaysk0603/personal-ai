const express = require('express');
const { sendChatMessage, streamChatMessage } = require('../services/chatService');
const { GeminiServiceError } = require('../services/geminiService');

function safeErrorText(value, message) {
  let text = String(value || '');
  const secrets = [
    process.env.GEMINI_API_KEY,
    process.env.TAVILY_API_KEY,
    process.env.TURSO_AUTH_TOKEN,
    process.env.API_SECRET,
  ].filter(secret => typeof secret === 'string' && secret.length > 0);
  for (const sensitive of [...secrets, message].filter(Boolean).sort((a, b) => b.length - a.length)) {
    text = text.split(sensitive).join('[redacted]');
  }
  return text
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/tvly-[0-9A-Za-z_-]+/gi, '[redacted]')
    .slice(0, 4000);
}

function logChatError(error, message) {
  console.error('Chat request failed', {
    name: safeErrorText(error?.name || 'Error', message),
    message: safeErrorText(error?.message || 'Chat request failed.', message),
    httpStatus: error?.status ?? error?.statusCode ?? error?.response?.status ?? null,
    stack: safeErrorText(error?.stack || '', message),
  });
}

function createChatRouter(chatService = sendChatMessage, chatStreamService = streamChatMessage) {
  const router = express.Router();

  router.post('/', async (req, res) => {
    const { message } = req.body;
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Missing "message" string in request body.' });
    }

    try {
      const result = await chatService(message);
      return res.json(result);
    } catch (error) {
      logChatError(error.cause || error, message);
      if (error instanceof GeminiServiceError) {
        return res.status(503).json({ error: error.message });
      }
      return res.status(500).json({ error: 'Something went wrong. Please try again shortly.' });
    }
  });

  router.post('/stream', async (req, res) => {
    const { message } = req.body;
    if (!message || typeof message !== 'string') return res.status(400).json({ error: 'Missing "message" string in request body.' });
    res.status(200);
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const sendEvent = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      const result = await chatStreamService(message, text => sendEvent('text', { text }));
      sendEvent('final', result);
      return res.end();
    } catch (error) {
      logChatError(error.cause || error, message);
      sendEvent('error', { error: 'Something went wrong. Please try again shortly.' });
      return res.end();
    }
  });

  return router;
}

module.exports = { createChatRouter };
