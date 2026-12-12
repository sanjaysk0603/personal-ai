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
const positiveId = z.union([
  z.number().int().positive(),
  z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive()),
]);
const chatBody = z.object({
  message: z.string().min(1).max(20000),
  conversationId: positiveId.optional(),
  private: z.boolean().optional(),
  images: z.array(imageInput).max(3).optional(),
});
function validateChat(req, res, next) {
  const parsed = chatBody.safeParse(req.body);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0] || 'request';
    const message = field === 'conversationId'
      ? 'conversationId must be a positive integer.'
      : field === 'message'
        ? 'message must be a non-empty string up to 20000 characters.'
        : `${field} is invalid.`;
    res.locals.chatFailureLogged = true;
    logger.error({ route: req.path === '/stream' ? '/chat/stream' : '/chat', status: 400, cause: 'validation' }, 'Chat request failed');
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message } });
  }
  req.chatMessage = parsed.data.message;
  req.chatOptions = { conversationId: parsed.data.conversationId, private: parsed.data.private === true, images: parsed.data.images || [] };
  return next();
}

function logChatError(route, status, error) {
  const causeError = error?.cause || error;
  const geminiStatus = causeError?.status ?? causeError?.statusCode ?? causeError?.response?.status;
  const timeout = causeError?.causeType === 'timeout' || causeError?.name === 'AbortError' || causeError?.name === 'TimeoutError' || causeError?.code === 'ETIMEDOUT';
  const cause = timeout ? 'timeout' : error instanceof GeminiServiceError ? 'gemini' : error?.status === 404 ? 'validation' : 'internal';
  logger.error({ route, status, cause, ...(cause === 'gemini' ? { geminiStatus: geminiStatus ?? null, model: causeError?.model ?? null } : {}) }, 'Chat request failed');
}

function createChatRouter(chatService = sendChatMessage, chatStreamService = streamChatMessage, limits = {}) {
  const router = express.Router();

  router.post('/', validateChat, limits.chatLimiter, async (req, res) => {
    const message = req.chatMessage;

    try {
      const result = await chatService(message, req.chatOptions);
      return res.json(result);
    } catch (error) {
      const status = error.status === 404 ? 404 : error instanceof GeminiServiceError ? 503 : 500;
      res.locals.chatFailureLogged = true;
      logChatError('/chat', status, error);
      if (status === 404) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found.' } });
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
      res.locals.chatFailureLogged = true;
      logChatError('/chat/stream', res.statusCode, error);
      sendEvent('error', { error: 'Something went wrong. Please try again shortly.' });
      return res.end();
    }
  });

  return router;
}

module.exports = { createChatRouter, chatBody };
