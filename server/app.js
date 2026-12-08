const express = require('express');
const { createChatRouter } = require('./routes/chat');
const healthRouter = require('./routes/health');
const { requireSecret } = require('./middleware/requireSecret');
const memoriesRouter = require('./routes/memories');

function createApp(apiSecret, chatService, chatStreamService) {
  const app = express();
  app.use(express.json());
  app.use('/health', healthRouter);
  app.use('/chat', requireSecret(apiSecret), createChatRouter(chatService, chatStreamService));
  app.use(requireSecret(apiSecret), memoriesRouter);
  return app;
}

module.exports = { createApp };
