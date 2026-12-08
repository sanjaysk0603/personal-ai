const express = require('express');
const chatRouter = require('./routes/chat');
const healthRouter = require('./routes/health');
const { requireSecret } = require('./middleware/requireSecret');

function createApp(apiSecret) {
  const app = express();
  app.use(express.json());
  app.use('/health', healthRouter);
  app.use('/chat', requireSecret(apiSecret), chatRouter);
  return app;
}

module.exports = { createApp };
