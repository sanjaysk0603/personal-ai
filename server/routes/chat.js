const express = require('express');
const { sendChatMessage } = require('../services/chatService');

const router = express.Router();

router.post('/', async (req, res) => {
  const { message } = req.body;
  if (!message || typeof message !== 'string') {
    return res.status(400).json({ error: 'Missing "message" string in request body.' });
  }

  try {
    const result = await sendChatMessage(message);
    return res.json(result);
  } catch (error) {
    console.error('Chat error:', error.message);
    return res.status(500).json({ error: 'Something went wrong.', details: error.message });
  }
});

module.exports = router;
