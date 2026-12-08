const express = require('express');
const { sendChatMessage } = require('../services/chatService');
const { GeminiServiceError } = require('../services/geminiService');

function createChatRouter(chatService = sendChatMessage) {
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
      if (error instanceof GeminiServiceError) {
        return res.status(503).json({ error: error.message });
      }
      console.error('Chat error:', error.message);
      return res.status(500).json({ error: 'Something went wrong.', details: error.message });
    }
  });

  return router;
}

module.exports = { createChatRouter };
