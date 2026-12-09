const express = require('express');
const { sendChatMessage, streamChatMessage } = require('../services/chatService');
const { GeminiServiceError } = require('../services/geminiService');
const { z } = require('zod');
const { logger } = require('../utils/logger');
const imageInput = z.object({
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  data: z.string().min(4).max(2 * 1024 * 1024).refine(value => {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return false;
    return Buffer.from(value, 'base64').byteLength <= 1.5 * 1024 * 1024;
  }, 'Image must be valid base64 no larger than 1.5 MB.'),
});
const chatBody = z.object({
  message: z.string().min(1).max(20000),
  conversationId: z.number().int().positive().optional(),
  private: z.boolean().optional(),
  images: z.array(imageInput).max(3).optional(),
});
function validateChat(req, res, next) {
  const parsed = chatBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'message must be a non-empty string up to 20000 characters.' } });
  req.chatMessage = parsed.data.message;
  req.chatOptions = { conversationId: parsed.data.conversationId, private: parsed.data.private === true, images: parsed.data.images || [] };
  return next();
}

function safeErrorText(value, message, images = []) {
  let text = String(value || '');
  const secrets = [
    process.env.GEMINI_API_KEY,
    process.env.TAVILY_API_KEY,
    process.env.TURSO_AUTH_TOKEN,
    process.env.API_SECRET,
  ].filter(secret => typeof secret === 'string' && secret.length > 0);
  const imageData = images.map(image => image.data).filter(Boolean);
  for (const sensitive of [...secrets, message, ...imageData].filter(Boolean).sort((a, b) => b.length - a.length)) {
    text = text.split(sensitive).join('[redacted]');
  }
  return text
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/tvly-[0-9A-Za-z_-]+/gi, '[redacted]')
    .slice(0, 4000);
}

function logChatError(error, message, images) {
  logger.error({
    name: safeErrorText(error?.name || 'Error', message, images),
    message: safeErrorText(error?.message || 'Chat request failed.', message, images),
    httpStatus: error?.status ?? error?.statusCode ?? error?.response?.status ?? null,
    stack: safeErrorText(error?.stack || '', message, images),
  }, 'Chat request failed');
}

function createChatRouter(chatService = sendChatMessage, chatStreamService = streamChatMessage, limits = {}) {
  const router = express.Router();

  router.post('/', validateChat, limits.chatLimiter, async (req, res) => {
    const message = req.chatMessage;

    try {
      const result = await chatService(message, req.chatOptions);
      return res.json(result);
    } catch (error) {
      logChatError(error.cause || error, message, req.chatOptions.images);
      if (error.status === 404) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found.' } });
      if (error instanceof GeminiServiceError) {
        return res.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: error.message } });
      }
      return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again shortly.' } });
    }
  });

  router.post('/stream', validateChat, limits.streamLimiter, async (req, res) => {
    const message = req.chatMessage;
    res.status(200);
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const sendEvent = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      const result = await chatStreamService(message, text => sendEvent('text', { text }), req.chatOptions);
      sendEvent('final', result);
      return res.end();
    } catch (error) {
      logChatError(error.cause || error, message, req.chatOptions.images);
      sendEvent('error', { error: 'Something went wrong. Please try again shortly.' });
      return res.end();
    }
  });

  return router;
}

module.exports = { createChatRouter, chatBody };
