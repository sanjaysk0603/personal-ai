const express = require('express');
const { createChatRouter } = require('./routes/chat');
const healthRouter = require('./routes/health');
const { requireSecret } = require('./middleware/requireSecret');

function createApp(apiSecret, chatService) {
  const app = express();
  app.use(express.json());
  app.use('/health', healthRouter);
  app.use('/chat', requireSecret(apiSecret), createChatRouter(chatService));
  return app;
}

module.exports = { createApp };
